/**
 * PO-1855: open any [[link]] in place — the server half.
 *
 * `context_get` gains `include_links: true`: the linked nodes the caller may
 * read (title, type, status, text), filtered with the views' check
 * (`filterAccessible`), and `hidden_count` for the rest, worded "1 item you
 * can't open", never naming a hidden node. Each `EX-n` is the ticket's row of
 * the same id, at the layer that proves its data and access rules. The +
 * button, the embed and editing in it are the e2e suite
 * `tests/features/link-embeds/`.
 *
 * Nest Fernhill: Priya Raman owns it, Dana Cole edits, Vic reads (a read-only
 * collaborator, whose agent uses a read key scoped to Fernhill).
 *
 * Over per-nest MCP no caller today can read the plan but not one document
 * of the same nest: a collaborator of any level reads every document, and a
 * folder or document grantee gets "Nest not found" from /nests/:id/mcp. So
 * the row's unreadable "Pricing review" is stood in for here by the link the
 * ticket says must look the same (EX-9): a link to a made-up id. The real
 * unreadable task is proven in the browser (link-embeds EX-9, a folder
 * grantee). "Q1 launch plan" links the tasks "Book the
 * venue for the launch event", "Send Juniper the renewal" and "Draft the
 * press note", and the document "Launch day runbook". "Send Juniper the
 * renewal" is assigned to Dana, due Feb 20, and links "Pricing plan".
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  setupTestEnv,
  createTestApp,
  registerUser,
  jsonRequest,
  resetAuthRateLimit,
  settleSeals,
} from "./helpers.js";

const MCP_HEADERS = {
  "Content-Type": "application/json",
  Accept: "application/json, text/event-stream",
};

type User = { apiKey: string; userId: string; email: string };

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let priya: User, dana: User, vic: User, outsider: User, sully: User;
let rpc = 1;
const SUPER = "sully@fernhill.test";
const enc = encodeURIComponent;

const HIDDEN_TITLE = "Pricing review";
const HIDDEN_BODY = "Raise the seat price by twelve percent in Q2.";
const JUNIPER_BODY = "Send the renewal to Juniper before the end of the month.";
const RUNBOOK_BODY = "Doors open at nine. Back to [[nodes/plans/q1-launch-plan|Q1 launch plan]].";

async function mcp(
  apiKey: string,
  nestId: string,
  name: string,
  args: Record<string, unknown>,
): Promise<{ text: string; data: any; isError: boolean }> {
  const res = await app.request(`/nests/${nestId}/mcp`, {
    method: "POST",
    headers: { ...MCP_HEADERS, Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: rpc++, method: "tools/call", params: { name, arguments: args } }),
  });
  const ct = res.headers.get("content-type") || "";
  const body = ct.includes("application/json")
    ? await res.json()
    : res.status === 200
      ? JSON.parse((await res.text()).split("\n").find((l: string) => l.startsWith("data: "))!.slice(6))
      : { error: { message: `HTTP ${res.status}` } };
  if (body.error) return { text: String(body.error.message ?? ""), data: undefined, isError: true };
  const r = body.result;
  return {
    text: (r.content ?? []).map((c: any) => c.text ?? "").join(""),
    data: r.structuredContent,
    isError: r.isError === true,
  };
}

/** The first object anywhere in `value` whose `id` is `id`. */
function findById(value: unknown, id: string): any {
  if (!value || typeof value !== "object") return undefined;
  if (!Array.isArray(value) && (value as any).id === id) return value;
  for (const v of Object.values(value as Record<string, unknown>)) {
    const hit = findById(v, id);
    if (hit) return hit;
  }
  return undefined;
}

/** Everything a caller got back, as one string, to prove what is absent. */
const everything = (r: { text: string; data: any }) => r.text + JSON.stringify(r.data ?? {});

async function create(u: User, nestId: string, body: Record<string, unknown>) {
  const r = await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, body, u.apiKey);
  expect(r.status, JSON.stringify(r.data)).toBe(201);
  return r.data.node.id as string;
}

/** A fresh Fernhill. `hiddenLink` is the plan line that links what the reader can't open. */
async function fernhill(name: string, { review = false, hiddenLink = "[[nodes/finance/no-such-item]]" } = {}) {
  const nestId = (await jsonRequest(app, "POST", "/nests", { name }, priya.apiKey)).data.nest.id as string;
  for (const [u, permission] of [
    [dana, "write"],
    [vic, "read"],
  ] as const) {
    const c = await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: u.email, permission }, priya.apiKey);
    expect(c.status, JSON.stringify(c.data)).toBeLessThan(300);
  }

  const pricingPlan = await create(priya, nestId, { title: "Pricing plan", content: "Seat prices. See [[nodes/plans/seat-price-history|Seat price history]].", folder: "plans" });
  await create(priya, nestId, { title: "Seat price history", content: "2025: 40. 2026: 45.", folder: "plans" });
  const venue = await create(priya, nestId, { title: "Book the venue for the launch event", content: "Two rooms.", type: "task", folder: "plans" });
  const juniper = await create(priya, nestId, {
    title: "Send Juniper the renewal",
    content: `${JUNIPER_BODY}\n\nPricing: [[${pricingPlan}|Pricing plan]]`,
    type: "task",
    folder: "plans",
    assignee: dana.email,
    due: "2027-02-20",
  });
  const press = await create(priya, nestId, { title: "Draft the press note", content: "Three paragraphs.", type: "task", folder: "plans" });
  const runbook = await create(priya, nestId, { title: "Launch day runbook", content: RUNBOOK_BODY, folder: "plans" });
  const hidden = await create(priya, nestId, { title: HIDDEN_TITLE, content: HIDDEN_BODY, type: "task", folder: "finance", assignee: dana.email });
  expect(hidden).toBe("nodes/finance/pricing-review");
  const planBody = [
    "# Q1 launch plan",
    "",
    `- [ ] [[${venue}|Book the venue for the launch event]]`,
    `- [ ] [[${juniper}|Send Juniper the renewal]]`,
    `- [ ] [[${press}|Draft the press note]]`,
    `- [ ] ${hiddenLink}`,
    "",
    `[[${runbook}|Launch day runbook]]`,
    "",
  ].join("\n");
  const planId = await create(priya, nestId, { title: "Q1 launch plan", content: planBody, folder: "plans" });
  expect(planId).toBe("nodes/plans/q1-launch-plan");

  if (review) {
    const nestPath = join(env.dataDir, "nests", nestId);
    mkdirSync(nestPath, { recursive: true });
    writeFileSync(join(nestPath, "stewards.yaml"), `nest:\n  - email: ${priya.email}, role: reviewer, can_approve: true\n`);
    const s = await jsonRequest(app, "POST", `/nests/${nestId}/stewards/sync`, {}, priya.apiKey);
    expect(s.status, JSON.stringify(s.data)).toBeLessThan(300);
  }
  await settleSeals();
  return { nestId, planId, venue, juniper, press, runbook, hidden, pricingPlan };
}

/** Vic's read key for Fernhill: the kind an agent that only reads connects with. */
async function vicReadKey(nestId: string): Promise<string> {
  const k = await jsonRequest(app, "POST", "/auth/keys", { label: "vic agent", nest_id: nestId, capability: "read" }, vic.apiKey);
  expect(k.status, JSON.stringify(k.data)).toBe(201);
  return k.data.api_key;
}

beforeAll(async () => {
  env = setupTestEnv();
  app = await createTestApp("key", { superAdmins: [SUPER] });
  priya = await registerUser(app, "priya@fernhill.test", "Priya Raman");
  dana = await registerUser(app, "dana@fernhill.test", "Dana Cole");
  vic = await registerUser(app, "vic@fernhill.test", "Vic");
  await resetAuthRateLimit();
  outsider = await registerUser(app, "otto@elsewhere.test", "Otto Outsider");
  sully = await registerUser(app, SUPER, "Sully Super");
  await resetAuthRateLimit();
}, 60_000);

afterAll(() => env.cleanup());

describe("PO-1855 context_get include_links", () => {
  it("EX-18 a read key gets the plan, each readable linked node's title, type, status and text, hidden_count: 1 and \"1 item you can't open\" for the link it can't open, never naming it", async () => {
    const f = await fernhill("Fernhill EX-18");
    const key = await vicReadKey(f.nestId);
    // Control: the plan itself reads today.
    expect((await mcp(key, f.nestId, "context_get", { id: f.planId })).isError).toBe(false);

    const r = await mcp(key, f.nestId, "context_get", { id: f.planId, include_links: true });

    expect(r.isError, r.text).toBe(false);
    expect(r.text).toContain("Q1 launch plan");
    expect(r.data?.hidden_count).toBe(1);
    expect(r.text).toContain("1 item you can't open");
    for (const [id, title, type] of [
      [f.venue, "Book the venue for the launch event", "task"],
      [f.juniper, "Send Juniper the renewal", "task"],
      [f.press, "Draft the press note", "task"],
      [f.runbook, "Launch day runbook", "document"],
    ] as const) {
      const linked = findById(r.data, id);
      expect(linked, `${id} in the result`).toBeDefined();
      expect(linked.title).toBe(title);
      expect(linked.type ?? "document").toBe(type);
      expect(linked.status).toBeDefined();
      expect(JSON.stringify(linked)).toMatch(/Two rooms|Send the renewal to Juniper|Three paragraphs|Doors open at nine/);
    }
    const all = everything(r);
    expect(all).not.toContain("no-such-item");
    expect(all).not.toContain(HIDDEN_TITLE);
    expect(all).not.toContain(HIDDEN_BODY);
  });

  it("EX-11 (MCP) while Dana's draft of a linked task is in review, the plan's linked task is the published version for Priya", async () => {
    const f = await fernhill("Fernhill EX-11", { review: true });
    const edit = await jsonRequest(
      app,
      "PATCH",
      `/nests/${f.nestId}/nodes/${enc(f.juniper)}`,
      { content: `${JUNIPER_BODY}\n\nAsk for a signed copy by Feb 25` },
      dana.apiKey,
    );
    expect(edit.status, JSON.stringify(edit.data)).toBe(200);

    const r = await mcp(priya.apiKey, f.nestId, "context_get", { id: f.planId, include_links: true });
    expect(r.isError, r.text).toBe(false);
    const linked = findById(r.data, f.juniper);
    expect(linked, "the linked task").toBeDefined();
    expect(JSON.stringify(linked)).toContain("Send the renewal to Juniper");
    expect(JSON.stringify(linked)).not.toContain("Ask for a signed copy by Feb 25");
  });
});

describe("PO-1855 include_links: access", () => {
  it("access: an outsider gets the same not-found as a made-up nest and none of the plan or its links (owner control gets them)", async () => {
    const f = await fernhill("Fernhill outsider");
    const own = await mcp(priya.apiKey, f.nestId, "context_get", { id: f.planId, include_links: true });
    expect(own.isError, own.text).toBe(false);
    expect(findById(own.data, f.juniper)).toBeDefined();

    const r = await mcp(outsider.apiKey, f.nestId, "context_get", { id: f.planId, include_links: true });
    expect(r.isError).toBe(true);
    for (const s of ["Q1 launch plan", "Send Juniper the renewal", JUNIPER_BODY, HIDDEN_TITLE]) {
      expect(everything(r)).not.toContain(s);
    }
  });

  it("access: a server admin who was never added to Fernhill gets no linked content", async () => {
    const f = await fernhill("Fernhill super");
    const own = await mcp(priya.apiKey, f.nestId, "context_get", { id: f.planId, include_links: true });
    expect(findById(own.data, f.juniper), "owner control").toBeDefined();

    const r = await mcp(sully.apiKey, f.nestId, "context_get", { id: f.planId, include_links: true });
    for (const s of ["Send Juniper the renewal", JUNIPER_BODY, HIDDEN_TITLE, HIDDEN_BODY, "Doors open at nine"]) {
      expect(everything(r)).not.toContain(s);
    }
  });
});
