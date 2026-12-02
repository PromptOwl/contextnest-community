/**
 * npm run load:cloudrun -- --go
 *
 * Slack scaling load against a DEPLOYED server (scaling approach §7): sends signed Slack message
 * events at a steady rate to /surfaces/slack/:installId/events and reads the server's own
 * /metrics (METRICS_ENABLED=true) before, during and after. Real Slack and real model calls
 * happen on the server: use a test workspace, a test nest, and a dev deployment. Without --go
 * it prints the plan and exits.
 *
 * Env (required): LOAD_BASE_URL, LOAD_INSTALL_ID, LOAD_SIGNING_SECRET (the install's Slack
 * signing secret), LOAD_TEAM_ID, LOAD_CHANNELS (bound channel ids, comma-separated),
 * LOAD_USERS (human members of every channel, comma-separated; or members per channel in LOAD_CHANNELS as C1:U1|U2).
 * Env (optional): METRICS_TOKEN, LOAD_PER_MIN (100), LOAD_MINUTES (10), LOAD_OUT (cloudrun-load-report.json).
 */
import { createHmac } from "node:crypto";
import { writeFileSync } from "node:fs";

const env = (k: string, d?: string) => {
  const v = process.env[k] ?? d;
  if (v === undefined || v === "") throw new Error(`${k} is required`);
  return v;
};
const BASE = env("LOAD_BASE_URL").replace(/\/+$/, "");
const INSTALL = env("LOAD_INSTALL_ID");
const SECRET = env("LOAD_SIGNING_SECRET");
const TEAM = env("LOAD_TEAM_ID");
// LOAD_CHANNELS: "C1,C2" (any LOAD_USERS user posts anywhere) or "C1:U1|U2,C2:U3" (each channel's own members).
const CHANNEL_SPECS = env("LOAD_CHANNELS").split(",").map((s) => s.trim()).filter(Boolean).map((spec) => {
  const [id, members = ""] = spec.split(":");
  return { id, users: members.split("|").map((u) => u.trim()).filter(Boolean) };
});
const CHANNELS = CHANNEL_SPECS.map((c) => c.id);
const SHARED_USERS = (process.env.LOAD_USERS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
for (const c of CHANNEL_SPECS) {
  if (!c.users.length) c.users = SHARED_USERS;
  if (!c.users.length) throw new Error(`no users for channel ${c.id}: give LOAD_USERS, or members per channel as ${c.id}:U1|U2`);
}
const USERS = [...new Set(CHANNEL_SPECS.flatMap((c) => c.users))];
/** An author who is a member of this channel. */
const authorIn = (channel: string, i: number) => {
  const members = CHANNEL_SPECS.find((c) => c.id === channel)!.users;
  return members[i % members.length];
};
const PER_MIN = Number(env("LOAD_PER_MIN", "100"));
const MINUTES = Number(env("LOAD_MINUTES", "10"));
const OUT = env("LOAD_OUT", "cloudrun-load-report.json");
const METRICS_TOKEN = process.env.METRICS_TOKEN ?? "";
const EVENTS_ROUTE = "/surfaces/slack/:installId/events";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ─── /metrics (Prometheus text) ──────────────────────────────────────────────
type Scrape = Map<string, number>; // "name{labels}" → value
async function scrape(): Promise<Scrape> {
  const res = await fetch(`${BASE}/metrics`, { headers: METRICS_TOKEN ? { Authorization: `Bearer ${METRICS_TOKEN}` } : {}, signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`/metrics answered ${res.status}: set METRICS_ENABLED=true (and METRICS_TOKEN) on the service`);
  const m: Scrape = new Map();
  for (const line of (await res.text()).split("\n")) {
    if (!line || line.startsWith("#")) continue;
    const i = line.lastIndexOf(" ");
    m.set(line.slice(0, i), Number(line.slice(i + 1)));
  }
  return m;
}
/** Sum of every series of `name` whose labels contain all of `match` (e.g. 'route="/x"'). */
const sum = (s: Scrape, name: string, match: string[] = []) =>
  [...s].filter(([k]) => (k === name || k.startsWith(`${name}{`)) && match.every((x) => k.includes(x))).reduce((a, [, v]) => a + v, 0);
/** Quantile of a histogram over the interval before → after, linear inside the bucket. */
function quantile(before: Scrape, after: Scrape, name: string, q: number, match: string[] = []): number | null {
  const buckets = new Map<number, number>();
  for (const [k, v] of after) {
    if (!k.startsWith(`${name}_bucket{`) || !match.every((x) => k.includes(x))) continue;
    const le = k.match(/le="([^"]+)"/)?.[1];
    if (!le) continue;
    const bound = le === "+Inf" ? Infinity : Number(le);
    buckets.set(bound, (buckets.get(bound) ?? 0) + v - (before.get(k) ?? 0));
  }
  const sorted = [...buckets].sort((a, b) => a[0] - b[0]);
  const total = sorted.at(-1)?.[1] ?? 0;
  if (!total) return null;
  let prevBound = 0;
  let prevCount = 0;
  for (const [bound, count] of sorted) {
    if (count >= q * total) {
      if (bound === Infinity) return prevBound;
      return prevBound + ((q * total - prevCount) / Math.max(1, count - prevCount)) * (bound - prevBound);
    }
    prevBound = bound;
    prevCount = count;
  }
  return prevBound;
}
const ms = (s: number | null) => (s === null ? "n/a" : String(Math.round(s * 1000)));

// ─── events ──────────────────────────────────────────────────────────────────
let seq = 0;
const ts = () => `${Math.floor(Date.now() / 1000)}.${String(++seq % 1_000_000).padStart(6, "0")}`;
async function send(event: Record<string, unknown>): Promise<{ status: number; ms: number }> {
  const raw = JSON.stringify({ type: "event_callback", team_id: TEAM, api_app_id: "load", event_id: `EvLoad${Date.now()}${++seq}`, event_time: Math.floor(Date.now() / 1000), event });
  const t = Math.floor(Date.now() / 1000);
  const sig = `v0=${createHmac("sha256", SECRET).update(`v0:${t}:${raw}`).digest("hex")}`;
  const start = Date.now();
  try {
    const res = await fetch(`${BASE}/surfaces/slack/${INSTALL}/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Slack-Request-Timestamp": String(t), "X-Slack-Signature": sig },
      body: raw,
      signal: AbortSignal.timeout(10_000),
    });
    await res.arrayBuffer();
    return { status: res.status, ms: Date.now() - start };
  } catch {
    return { status: 0, ms: Date.now() - start };
  }
}

async function main() {
  const total = PER_MIN * MINUTES;
  console.log(`Plan: ${total} signed Slack events to ${BASE} (${PER_MIN}/min for ${MINUTES} min) across ${CHANNELS.length} channels from ${USERS.length} users.`);
  console.log("About 1 in 20 events closes a window, so the server will call the model and post cards in Slack.");
  if (!process.argv.includes("--go")) {
    console.log("Dry run. Add --go to send.");
    return;
  }
  const before = await scrape();
  const samples: Array<{ at: number; closing: number; judging: number; rssMb: number; lagP99Ms: number }> = [];
  const sample = async () => {
    const s = await scrape().catch(() => null);
    if (!s) return;
    samples.push({
      at: Date.now(),
      closing: sum(s, "contextnest_surfaces_windows", ['status="closing"']),
      judging: sum(s, "contextnest_surfaces_windows", ['status="judging"']),
      rssMb: Math.round(sum(s, "contextnest_process_resident_memory_bytes") / 1e6),
      lagP99Ms: Math.round(sum(s, "contextnest_nodejs_eventloop_lag_p99_seconds") * 1000),
    });
  };
  const sampler = setInterval(() => void sample(), 15_000);

  const acks: number[] = [];
  let notOk = 0;
  const pending: Promise<void>[] = [];
  const long = "the team walked through the rollout plan and agreed who owns each step ".repeat(55).slice(0, 3500);
  const gap = 60_000 / PER_MIN;
  const t0 = Date.now();
  let thread = "";
  for (let i = 0; i < total; i++) {
    await sleep(Math.max(0, t0 + i * gap - Date.now()));
    const k = i % 20;
    if (k === 0) thread = ts();
    // Every 20 events: 4 long messages in one new thread (closes a window by size), 16 short ones.
    const channel = k < 4 ? CHANNELS[Math.floor(i / 20) % CHANNELS.length] : CHANNELS[i % CHANNELS.length];
    const user = authorIn(channel, i);
    const event =
      k < 4
        ? { type: "message", channel, user, text: `${long} ${i}`, ts: ts(), thread_ts: thread, channel_type: "channel" }
        : { type: "message", channel, user, text: `status update ${i}: the project timeline still holds for this week`, ts: ts(), channel_type: "channel" };
    pending.push(
      send(event).then((r) => {
        acks.push(r.ms);
        if (r.status !== 200) notOk++;
      }),
    );
    if (i % PER_MIN === 0) console.log(`minute ${Math.round(i / PER_MIN)}: ${i} sent`);
  }
  await Promise.all(pending);
  const sentMs = Date.now() - t0;

  // Drain: wait until no window is waiting for or in a judge (at most 10 min).
  const d0 = Date.now();
  for (let i = 0; i < 60; i++) {
    const s = await scrape();
    if (!sum(s, "contextnest_surfaces_windows", ['status="closing"']) && !sum(s, "contextnest_surfaces_windows", ['status="judging"'])) break;
    await sleep(10_000);
  }
  const drainMs = Date.now() - d0;
  clearInterval(sampler);
  const after = await scrape();

  const pct = (xs: number[], p: number) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor((p / 100) * xs.length))] : 0);
  const route = [`route="${EVENTS_ROUTE}"`];
  const seen = sum(after, "contextnest_http_request_duration_seconds_count", route) - sum(before, "contextnest_http_request_duration_seconds_count", route);
  const diff = (name: string, match: string[] = []) => sum(after, name, match) - sum(before, name, match);
  const limited = [...after]
    .filter(([k]) => k.startsWith("contextnest_slack_ratelimited_total{"))
    .map(([k, v]) => `${k.match(/method="([^"]+)"/)?.[1]}=${v - (before.get(k) ?? 0)}`)
    .filter((x) => !x.endsWith("=0"));
  const report: Record<string, string | number> = {
    "events sent": total,
    "events per minute (target / actual)": `${PER_MIN} / ${Math.round((total / sentMs) * 60_000)}`,
    "client: ack ms p50 / p95 / p99 / max": `${pct(acks, 50)} / ${pct(acks, 95)} / ${pct(acks, 99)} / ${Math.max(...acks)}`,
    "client: acks over 3 s (Slack retries these)": acks.filter((a) => a > 3000).length,
    "client: non-200 replies (0 = network error)": notOk,
    "server: events seen by the scraped instance": seen,
    "server: one instance answered everything": seen === total ? "yes" : `NO (${seen} of ${total}: more than one instance)`,
    "server: events route ms p50 / p95 / p99": `${ms(quantile(before, after, "contextnest_http_request_duration_seconds", 0.5, route))} / ${ms(quantile(before, after, "contextnest_http_request_duration_seconds", 0.95, route))} / ${ms(quantile(before, after, "contextnest_http_request_duration_seconds", 0.99, route))}`,
    "server: windows judged / failed": `${diff("contextnest_surfaces_judge_duration_seconds_count", ['result="judged"'])} / ${diff("contextnest_surfaces_judge_duration_seconds_count", ['result="failed"'])}`,
    "server: judge wait (close → start) ms p50 / p95": `${ms(quantile(before, after, "contextnest_surfaces_judge_wait_seconds", 0.5))} / ${ms(quantile(before, after, "contextnest_surfaces_judge_wait_seconds", 0.95))}`,
    "server: judge duration ms p50 / p95": `${ms(quantile(before, after, "contextnest_surfaces_judge_duration_seconds", 0.5))} / ${ms(quantile(before, after, "contextnest_surfaces_judge_duration_seconds", 0.95))}`,
    "server: guard round ms p95 (rounds)": `${ms(quantile(before, after, "contextnest_surfaces_guard_round_seconds", 0.95))} (${diff("contextnest_surfaces_guard_round_seconds_count")})`,
    "server: Slack 429s by method": limited.join(", ") || "none",
    "server: windows waiting for a judge, max": Math.max(0, ...samples.map((s) => s.closing)),
    "server: event-loop lag p99 ms, max sampled": Math.max(0, ...samples.map((s) => s.lagP99Ms)),
    "server: memory RSS MB start / max / end": `${samples[0]?.rssMb ?? "?"} / ${Math.max(0, ...samples.map((s) => s.rssMb))} / ${Math.round(sum(after, "contextnest_process_resident_memory_bytes") / 1e6)}`,
    "drain after the last event: ms": drainMs,
  };
  console.log(`\n── Cloud Run Slack load report (${BASE}) ──`);
  for (const [k, v] of Object.entries(report)) console.log(`${k.padEnd(48)} ${v}`);
  writeFileSync(OUT, JSON.stringify({ at: new Date().toISOString(), base: BASE, perMin: PER_MIN, minutes: MINUTES, channels: CHANNELS.length, report, samples }, null, 2));
  console.log(`\nWritten: ${OUT}`);
}

main().catch((err) => {
  console.error(`[load:cloudrun] ${err instanceof Error ? err.message : err}`);
  process.exitCode = 1;
});
