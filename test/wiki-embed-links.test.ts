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
let priya: User, dana: User, vic: User, outsider: User;
let rpc = 1;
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
let vicKeys = 0;
async function vicReadKey(nestId: string): Promise<string> {
  // Key labels are unique per user: one label per key.
  const k = await jsonRequest(app, "POST", "/auth/keys", { label: `vic agent ${++vicKeys}`, nest_id: nestId, capability: "read" }, vic.apiKey);
  expect(k.status, JSON.stringify(k.data)).toBe(201);
  return k.data.api_key;
}

beforeAll(async () => {
  env = setupTestEnv();
  app = await createTestApp("key");
  priya = await registerUser(app, "priya@fernhill.test", "Priya Raman");
  dana = await registerUser(app, "dana@fernhill.test", "Dana Cole");
  vic = await registerUser(app, "vic@fernhill.test", "Vic");
  await resetAuthRateLimit();
  outsider = await registerUser(app, "otto@elsewhere.test", "Otto Outsider");
  await resetAuthRateLimit();
}, 60_000);

afterAll(() => env.cleanup());

describe("PO-1855 context_get include_links", () => {
  it("EX-18 a read key gets the plan, each readable linked node's title, type, status and text, hidden_count: 1 and \"1 item you can't open\" for the link it can't open, never naming it", async () => {
    // Stand-in (agreed 2026-12-16): no per-nest MCP caller can read the plan
    // but not one document of the nest today, so the link this reader can't
    // open is a made-up id, which EX-9 says must look the same as a node the
    // reader may not open. The real unreadable task is proven in the browser
    // (tests/features/link-embeds, CN-EMBED-009, a folder grantee).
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

  it("EX-11 (MCP) while Dana's draft of a linked document is in review, the plan's linked document is the published version for Priya", async () => {
    // Tasks publish on every save (board work skips review), so the node holding a waiting draft is a linked document.
    const f = await fernhill("Fernhill EX-11", { review: true });
    const edit = await jsonRequest(
      app,
      "PATCH",
      `/nests/${f.nestId}/nodes/${enc(f.runbook)}`,
      { content: `${RUNBOOK_BODY}\n\nDraft: open the doors at eight.` },
      dana.apiKey,
    );
    expect(edit.status, JSON.stringify(edit.data)).toBe(200);

    const r = await mcp(priya.apiKey, f.nestId, "context_get", { id: f.planId, include_links: true });
    expect(r.isError, r.text).toBe(false);
    const linked = findById(r.data, f.runbook);
    expect(linked, "the linked document").toBeDefined();
    expect(JSON.stringify(linked)).toContain("Doors open at nine.");
    expect(JSON.stringify(linked)).not.toContain("Draft: open the doors at eight.");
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
});

/** A headless access key for Fernhill: the nest published headless, a key that reads approved content only. */
async function headlessKey(nestId: string): Promise<string> {
  const on = await jsonRequest(app, "PUT", `/nests/${nestId}/headless`, { enabled: true }, priya.apiKey);
  expect(on.status, JSON.stringify(on.data)).toBeLessThan(300);
  const k = await jsonRequest(app, "POST", `/nests/${nestId}/headless/keys`, { label: "Fernhill site" }, priya.apiKey);
  expect(k.status, JSON.stringify(k.data)).toBeLessThan(300);
  return k.data.api_key;
}

/** A key agent Priya hires into Fernhill: its own principal, an editor of this nest only. */
async function hiredAgentKey(nestId: string, handle: string): Promise<string> {
  // Hiring is part of the agent harness, off unless the server turns it on.
  const was = process.env.EXPERIMENTAL_AGENT_STREAM;
  process.env.EXPERIMENTAL_AGENT_STREAM = "true";
  try {
    const r = await jsonRequest(app, "POST", `/nests/${nestId}/hire`, { kind: "key", handle }, priya.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBe(201);
    return r.data.api_key;
  } finally {
    if (was === undefined) delete process.env.EXPERIMENTAL_AGENT_STREAM;
    else process.env.EXPERIMENTAL_AGENT_STREAM = was;
  }
}

describe("PO-1855 review findings", () => {
  it("PO-1855 review B1: an archived linked node is not there for a reader who may not archive it: /embed is 404 and include_links neither includes nor names it (read collaborator and headless key)", async () => {
    const f = await fernhill("Fernhill review B1");
    const headless = await headlessKey(f.nestId);
    const arch = await mcp(priya.apiKey, f.nestId, "context_archive", { id: f.runbook });
    expect(arch.isError, arch.text).toBe(false);
    // Control: to Vic the archived runbook itself is not there.
    expect((await jsonRequest(app, "GET", `/nests/${f.nestId}/nodes/${enc(f.runbook)}`, undefined, vic.apiKey)).status).toBe(404);

    const embed = await jsonRequest(app, "GET", `/nests/${f.nestId}/nodes/${enc(f.runbook)}/embed`, undefined, vic.apiKey);
    expect.soft(embed.status, JSON.stringify(embed.data)).toBe(404);
    expect.soft(JSON.stringify(embed.data ?? {})).not.toContain("Doors open at nine.");

    for (const [who, key] of [
      ["Vic, a read collaborator", vic.apiKey],
      ["a headless key", headless],
    ] as const) {
      const r = await mcp(key, f.nestId, "context_get", { id: f.planId, include_links: true });
      expect(r.isError, `${who}: ${r.text}`).toBe(false);
      expect.soft(findById(r.data?.links, f.runbook), `${who}: the archived runbook in links`).toBeUndefined();
      expect.soft(everything(r), who).not.toContain("Doors open at nine.");
      expect.soft(everything(r), who).not.toContain(`### Launch day runbook (${f.runbook})`);
    }
  });

  it("PO-1855 review B2: a headless key or a hired agent gets no never-approved draft of a linked node through include_links, only what context_get on that node gives it", async () => {
    const DRAFT_ID = "nodes/plans/draft-terms";
    const DRAFT_TEXT = "Offer Juniper two seats free.";
    const f = await fernhill("Fernhill review B2", { review: true, hiddenLink: `[[${DRAFT_ID}|Draft terms]]` });
    const headless = await headlessKey(f.nestId);
    const agent = await hiredAgentKey(f.nestId, "planner");
    // Dana's new document waits for review: it has never been approved.
    expect(await create(dana, f.nestId, { title: "Draft terms", content: DRAFT_TEXT, folder: "plans" })).toBe(DRAFT_ID);
    const approved = await jsonRequest(app, "GET", `/nests/${f.nestId}/nodes/${enc(DRAFT_ID)}?approved_only=1`, undefined, priya.apiKey);
    expect(JSON.stringify(approved.data ?? {}), "never approved").not.toContain(DRAFT_TEXT);

    for (const [who, key] of [
      ["a headless key", headless],
      ["a hired agent", agent],
    ] as const) {
      // Control: context_get on the node itself never gives this caller the draft.
      const direct = await mcp(key, f.nestId, "context_get", { id: DRAFT_ID });
      expect(everything(direct), `${who}: context_get on the node`).not.toContain(DRAFT_TEXT);

      const r = await mcp(key, f.nestId, "context_get", { id: f.planId, include_links: true });
      expect(r.isError, `${who}: ${r.text}`).toBe(false);
      expect.soft(everything(r), `${who}: include_links`).not.toContain(DRAFT_TEXT);
    }
  });

  it("PO-1855 review P3: a checklist line linking a heading of a node the reader can't open ([[id#h|t]]) is masked in include_links", async () => {
    // The same stand-in as EX-18: a made-up id is a node this reader can't open.
    const f = await fernhill("Fernhill review P3", { hiddenLink: `[[nodes/finance/no-such-item#costs|${HIDDEN_TITLE}]]` });
    const key = await vicReadKey(f.nestId);

    const r = await mcp(key, f.nestId, "context_get", { id: f.planId, include_links: true });

    expect(r.isError, r.text).toBe(false);
    expect(r.data?.hidden_count).toBe(1);
    expect.soft(r.text).toContain("- [ ] 1 item you can't open");
    expect.soft(everything(r)).not.toContain(HIDDEN_TITLE);
    expect.soft(everything(r)).not.toContain("no-such-item");
  });

  it("PO-1855 review R2-B1: a body that starts with a horizontal rule is served whole by /embed and include_links, and a front-matter-like body is never cut", async () => {
    const nestId = (await jsonRequest(app, "POST", "/nests", { name: "Fernhill review R2-B1" }, priya.apiKey)).data.nest.id as string;
    const HR = "---\n\nIntro line\n\n---\n\nRest of the notes";
    const FM = "---\ntitle: x\n---\nReal body";
    const hr = await create(priya, nestId, { title: "Launch notes", content: HR, folder: "plans" });
    const fm = await create(priya, nestId, { title: "Odd notes", content: FM, folder: "plans" });
    const planId = await create(priya, nestId, { title: "Notes plan", content: `# Notes plan\n\n[[${hr}|Launch notes]]\n`, folder: "plans" });
    await settleSeals();
    const stored = async (id: string) => {
      const g = await jsonRequest(app, "GET", `/nests/${nestId}/nodes/${enc(id)}`, undefined, priya.apiKey);
      expect(g.status).toBe(200);
      return String(g.data.node.content);
    };

    const e = await jsonRequest(app, "GET", `/nests/${nestId}/nodes/${enc(hr)}/embed`, undefined, priya.apiKey);
    expect.soft(e.status, JSON.stringify(e.data)).toBe(200);
    for (const part of ["Intro line", "Rest of the notes"]) expect.soft(String(e.data?.embed?.body ?? ""), "embed").toContain(part);
    expect.soft(e.data?.embed?.body, "embed body is the stored body").toBe(await stored(hr));

    const r = await mcp(priya.apiKey, nestId, "context_get", { id: planId, include_links: true });
    expect.soft(r.isError, r.text).toBe(false);
    const linked = findById(r.data?.links, hr);
    expect.soft(linked, "the linked notes").toBeDefined();
    for (const part of ["Intro line", "Rest of the notes"]) expect.soft(String(linked?.body ?? ""), "include_links").toContain(part);

    const e2 = await jsonRequest(app, "GET", `/nests/${nestId}/nodes/${enc(fm)}/embed`, undefined, priya.apiKey);
    expect.soft(e2.status, JSON.stringify(e2.data)).toBe(200);
    expect.soft(String(e2.data?.embed?.body ?? ""), "front-matter-like body").toContain("Real body");
    expect.soft(e2.data?.embed?.body, "embed body is the stored body").toBe(await stored(fm));
  });

  it("PR 806 review B5: include_links masks a link in prose too, not only a task line", async () => {
    const f = await fernhill("Fernhill prose link", { hiddenLink: `Ask about [[nodes/finance/no-such-item|${HIDDEN_TITLE}]] first` });
    const r = await mcp(await vicReadKey(f.nestId), f.nestId, "context_get", { id: f.planId, include_links: true });
    expect(r.isError, r.text).toBe(false);
    expect(r.text).toContain("Ask about 1 item you can't open first");
    expect(everything(r)).not.toContain(HIDDEN_TITLE);
  });

  it("PR 806 review B4: with Dana's draft on top, Priya's embed says a newer draft is waiting; a reader's doesn't", async () => {
    const f = await fernhill("Fernhill newer draft", { review: true });
    const embedOf = async (u: User) =>
      (await jsonRequest(app, "GET", `/nests/${f.nestId}/nodes/${enc(f.runbook)}/embed`, undefined, u.apiKey)).data.embed;
    expect((await embedOf(priya)).newer_draft).toBeUndefined();
    const edit = await jsonRequest(app, "PATCH", `/nests/${f.nestId}/nodes/${enc(f.runbook)}`, { content: "Doors at eight." }, dana.apiKey);
    expect(edit.status, JSON.stringify(edit.data)).toBe(200);
    expect((await embedOf(priya)).newer_draft).toBe(true);
    expect((await embedOf(vic)).newer_draft).toBeUndefined();
    expect((await embedOf(dana)).draft).toBe("own");
  });
});
