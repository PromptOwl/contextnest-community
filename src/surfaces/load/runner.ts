/**
 * Slack load test inside the server (scaling approach §7; dev only).
 *
 * Gate: SLACK_LOAD_TEST_ALLOWED=true (deploy env, dev only) AND the one-shot server setting
 * SLACK_LOAD_TEST_NEST. The run clears the setting as it starts, so a restart never repeats it.
 * It sends signed Slack message events to this server's own public URL (through the real
 * front door) for every active channel binding into that nest, authored by each channel's
 * human members, then logs one `[load] report {...}` line: counts and times only, never text.
 */
import { createHmac } from "node:crypto";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { config } from "../../config.js";
import { getDb } from "../../db/client.js";
import { applySettings } from "../../db/settings.js";
import { getInstall } from "../services/install-store.js";
import { getSecret } from "../services/secret-store.js";

type Report = Record<string, string | number>;
let running = false;
let last: { at: string; nest: string; report: Report } | null = null;
export const lastLoadReport = () => last;
export const loadTestRunning = () => running;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const pct = (xs: number[], p: number) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor((p / 100) * xs.length))] : 0);
const log = (msg: string) => console.log(`[load] ${msg}`);

/** Start one run if allowed and requested. Safe to call at boot and after every settings save. */
export function startSlackLoadTest(): void {
  const nest = config.SLACK_LOAD_TEST_NEST;
  if (running || !config.SLACK_LOAD_TEST_ALLOWED || !nest) return;
  running = true;
  const opts = { perMin: config.SLACK_LOAD_TEST_PER_MIN, minutes: config.SLACK_LOAD_TEST_MINUTES };
  // One-shot: all three cleared, so the next run never reuses this run's rate or length.
  void applySettings([
    { name: "SLACK_LOAD_TEST_NEST", value: null },
    { name: "SLACK_LOAD_TEST_PER_MIN", value: null },
    { name: "SLACK_LOAD_TEST_MINUTES", value: null },
  ])
    .then(() => runSlackLoadTest(nest, opts))
    .catch((err) => {
      last = { at: new Date().toISOString(), nest, report: { error: err instanceof Error ? err.message : "error" } };
      log(`report ${JSON.stringify(last)}`);
    })
    .finally(() => {
      running = false;
    });
}

interface Target {
  channel: string;
  users: string[];
  url: string;
  secret: string;
  team: string;
}

async function targets(nestId: string, base: string): Promise<Target[]> {
  const bindings = (await getDb().all(
    "SELECT id, install_id, conversation_id FROM surface_bindings WHERE nest_id = ? AND status = 'active' AND conversation_kind <> 'dm'",
    [nestId],
  )) as Array<{ id: string; install_id: string; conversation_id: string }>;
  const out: Target[] = [];
  for (const b of bindings) {
    const install = await getInstall(b.install_id);
    if (!install || install.surface !== "slack" || install.status !== "active" || !install.team_id) continue;
    const hosted = install.mode === "hosted";
    const secret = hosted ? config.SURFACES_SLACK_HOSTED_SIGNING_SECRET : await getSecret(install.id, "signing_secret");
    if (!secret) continue;
    const users = (
      (await getDb().all(
        "SELECT surface_user_id FROM surface_members_cache WHERE binding_id = ? AND is_bot = 0 AND is_guest = 0 AND is_external = 0",
        [b.id],
      )) as Array<{ surface_user_id: string }>
    ).map((r) => r.surface_user_id);
    if (!users.length) continue;
    out.push({ channel: b.conversation_id, users, url: `${base}/surfaces/slack/${hosted ? "hosted" : install.id}/events`, secret, team: install.team_id });
  }
  return out;
}

type MetricsJson = Array<{ name: string; values: Array<{ value: number; labels: Record<string, string | number>; metricName?: string }> }>;
/** Quantile (seconds) of a histogram's growth between two snapshots, linear inside the bucket. */
function quantile(before: MetricsJson, after: MetricsJson, name: string, q: number): number | null {
  const buckets = (j: MetricsJson) => {
    const m = new Map<number, number>();
    for (const v of j.find((x) => x.name === name)?.values ?? []) {
      if (v.metricName !== `${name}_bucket`) continue;
      const le = v.labels.le === "+Inf" ? Infinity : Number(v.labels.le);
      m.set(le, (m.get(le) ?? 0) + v.value);
    }
    return m;
  };
  const a = buckets(after);
  const b = buckets(before);
  const sorted = [...a].map(([le, n]) => [le, n - (b.get(le) ?? 0)] as const).sort((x, y) => x[0] - y[0]);
  const total = sorted.at(-1)?.[1] ?? 0;
  if (!total) return null;
  let prevLe = 0;
  let prevN = 0;
  for (const [le, n] of sorted) {
    if (n >= q * total) return le === Infinity ? prevLe : prevLe + ((q * total - prevN) / Math.max(1, n - prevN)) * (le - prevLe);
    prevLe = le;
    prevN = n;
  }
  return prevLe;
}
/** Growth of a counter with one label, per label value (e.g. Slack 429s per Slack method). */
function counterBy(before: MetricsJson, after: MetricsJson, name: string): string {
  const sum = (j: MetricsJson) => {
    const m = new Map<string, number>();
    for (const v of j.find((x) => x.name === name)?.values ?? []) {
      const key = String(Object.values(v.labels)[0] ?? "");
      m.set(key, (m.get(key) ?? 0) + v.value);
    }
    return m;
  };
  const b = sum(before);
  const parts = [...sum(after)].map(([k, n]) => [k, n - (b.get(k) ?? 0)] as const).filter(([, n]) => n > 0);
  return parts.map(([k, n]) => `${k}=${n}`).join(", ") || "none";
}
function countOf(before: MetricsJson, after: MetricsJson, name: string, labels: Record<string, string> = {}): number {
  const sum = (j: MetricsJson) =>
    (j.find((x) => x.name === name)?.values ?? [])
      .filter((v) => v.metricName === `${name}_count` && Object.entries(labels).every(([k, val]) => String(v.labels[k]) === val))
      .reduce((s, v) => s + v.value, 0);
  return sum(after) - sum(before);
}

export async function runSlackLoadTest(nestId: string, opts: { perMin: number; minutes: number }): Promise<Report> {
  const base = config.PUBLIC_BASE_URL.replace(/\/+$/, "");
  if (!base) throw new Error("PUBLIC_BASE_URL is not set");
  const list = await targets(nestId, base);
  if (!list.length) throw new Error(`no active Slack channel with human members is bound to nest ${nestId}`);
  const total = Math.round(opts.perMin * opts.minutes);
  log(`start: ${total} events, ${opts.perMin}/min for ${opts.minutes} min, ${list.length} channels, ${new Set(list.flatMap((t) => t.users)).size} people`);

  // The surfaces metrics record only while METRICS_ENABLED; on for this run, as it was after.
  const hadMetrics = process.env.METRICS_ENABLED;
  process.env.METRICS_ENABLED = "true";
  const metrics = await import("../../ops/metrics.js");
  const before = (await metrics.registry.getMetricsAsJSON()) as unknown as MetricsJson;
  const bindingIds = (await getDb().all("SELECT id FROM surface_bindings WHERE nest_id = ? AND status = 'active'", [nestId])) as Array<{ id: string }>;
  const ph = bindingIds.map(() => "?").join(",") || "''";
  const waitingNow = async () =>
    Number(
      (
        (await getDb().get(`SELECT COUNT(*) AS n FROM surface_windows WHERE status IN ('closing', 'judging') AND binding_id IN (${ph})`, bindingIds.map((b) => b.id))) as {
          n: number | string;
        }
      ).n,
    );
  const loop = monitorEventLoopDelay({ resolution: 20 });
  loop.enable();
  const rss: number[] = [process.memoryUsage().rss];
  const waiting: number[] = [];
  const sampler = setInterval(() => {
    rss.push(process.memoryUsage().rss);
    void waitingNow().then((n) => waiting.push(n)).catch(() => {});
  }, 15_000);

  const acks: number[] = [];
  let notOk = 0;
  const pending: Promise<void>[] = [];
  const long = "the team walked through the rollout plan and agreed who owns each step ".repeat(55).slice(0, 3500);
  const gap = 60_000 / opts.perMin;
  const t0 = Date.now();
  let seq = 0;
  let thread = "";
  const ts = () => `${Math.floor(Date.now() / 1000)}.${String(++seq % 1_000_000).padStart(6, "0")}`;
  try {
    for (let i = 0; i < total; i++) {
      await sleep(Math.max(0, t0 + i * gap - Date.now()));
      // Every 20 events: 4 long messages in one new thread (closes a window by size), 16 short ones.
      const k = i % 20;
      if (k === 0) thread = ts();
      const t = k < 4 ? list[Math.floor(i / 20) % list.length] : list[i % list.length];
      const event =
        k < 4
          ? { type: "message", channel: t.channel, user: t.users[i % t.users.length], text: `${long} ${i}`, ts: ts(), thread_ts: thread, channel_type: "channel" }
          : { type: "message", channel: t.channel, user: t.users[i % t.users.length], text: `status update ${i}: the project timeline still holds for this week`, ts: ts(), channel_type: "channel" };
      const raw = JSON.stringify({ type: "event_callback", team_id: t.team, api_app_id: "load", event_id: `EvLoad${t0}${i}`, event_time: Math.floor(Date.now() / 1000), event });
      const sec = Math.floor(Date.now() / 1000);
      const sig = `v0=${createHmac("sha256", t.secret).update(`v0:${sec}:${raw}`).digest("hex")}`;
      const start = Date.now();
      pending.push(
        fetch(t.url, {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Slack-Request-Timestamp": String(sec), "X-Slack-Signature": sig },
          body: raw,
          signal: AbortSignal.timeout(10_000),
        })
          .then(async (res) => {
            await res.arrayBuffer();
            acks.push(Date.now() - start);
            if (res.status !== 200) notOk++;
          })
          .catch(() => {
            acks.push(Date.now() - start);
            notOk++;
          }),
      );
      if (i > 0 && i % opts.perMin === 0) log(`minute ${i / opts.perMin}: ${i} of ${total} sent`);
    }
    await Promise.all(pending);
    const sentMs = Date.now() - t0;

    // Drain: the server's own window tick judges what is left (at most 10 min).
    const d0 = Date.now();
    for (let i = 0; i < 60 && (await waitingNow()) > 0; i++) await sleep(10_000);
    const drainMs = Date.now() - d0;

    const after = (await metrics.registry.getMetricsAsJSON()) as unknown as MetricsJson;
    const msOf = (s: number | null) => (s === null ? "n/a" : String(Math.round(s * 1000)));
    const q = (name: string, p: number) => msOf(quantile(before, after, name, p));
    const report: Report = {
      "events sent": total,
      "events per minute (target / actual)": `${opts.perMin} / ${Math.round((total / sentMs) * 60_000)}`,
      channels: list.length,
      "ack ms p50 / p95 / p99 / max": `${pct(acks, 50)} / ${pct(acks, 95)} / ${pct(acks, 99)} / ${Math.max(0, ...acks)}`,
      "acks over 3 s (Slack retries these)": acks.filter((a) => a > 3000).length,
      "non-200 replies (incl. network errors)": notOk,
      "windows judged / failed": `${countOf(before, after, "contextnest_surfaces_judge_duration_seconds", { result: "judged" })} / ${countOf(before, after, "contextnest_surfaces_judge_duration_seconds", { result: "failed" })}`,
      "judge wait (close → start) ms p50 / p95": `${q("contextnest_surfaces_judge_wait_seconds", 0.5)} / ${q("contextnest_surfaces_judge_wait_seconds", 0.95)}`,
      "judge duration ms p50 / p95": `${q("contextnest_surfaces_judge_duration_seconds", 0.5)} / ${q("contextnest_surfaces_judge_duration_seconds", 0.95)}`,
      "guard round ms p95 (rounds)": `${q("contextnest_surfaces_guard_round_seconds", 0.95)} (${countOf(before, after, "contextnest_surfaces_guard_round_seconds")})`,
      "Slack 429s by method": counterBy(before, after, "contextnest_slack_ratelimited_total"),
      "windows waiting for a judge, max sampled": Math.max(0, ...waiting),
      "drain after the last event ms": drainMs,
      "event-loop delay ms p50 / p99 / max": `${Math.round(loop.percentile(50) / 1e6)} / ${Math.round(loop.percentile(99) / 1e6)} / ${Math.round(loop.max / 1e6)}`,
      "memory RSS MB start / max / end": `${Math.round(rss[0] / 1e6)} / ${Math.round(Math.max(...rss) / 1e6)} / ${Math.round(process.memoryUsage().rss / 1e6)}`,
    };
    last = { at: new Date().toISOString(), nest: nestId, report };
    log(`report ${JSON.stringify(last)}`);
    return report;
  } finally {
    clearInterval(sampler);
    loop.disable();
    if (hadMetrics === undefined) delete process.env.METRICS_ENABLED;
    else process.env.METRICS_ENABLED = hadMetrics;
  }
}
