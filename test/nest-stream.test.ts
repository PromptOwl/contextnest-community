/**
 * The nest's Stream (PO-1629, One nest shape story 2): Activity, the Review
 * queue and External edits in one list; "Needs your decision" a filter with
 * a count of what the viewer may decide. REST (GET /nests/:id/stream) and MCP
 * (context_nest_stream, context_external_edit_decide) answer from one service.
 *
 * Fernhill: Priya owns it and reviews it, Dana edits, Vic reads, Gina
 * reviews one document and reads nothing else, Sal has no access. Dana proposes "Juniper Health account notes"
 * (a draft in review) and Customer Onboarding is edited on disk (an edit made
 * outside the app). EX ids are the epic's examples.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";

const MCP_HEADERS = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };
type User = { apiKey: string; userId: string; email: string };

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let priya: User; // owner
let dana: User; // editor
let vic: User; // viewer
let gina: User; // reviews one document, reads nothing else
let sal: User; // no access
let nestId: string;
let suggestionId: string;

const JUNIPER = "nodes/deals/juniper-health-account-notes";
const ONBOARDING = "nodes/sops/customer-onboarding";
const PRIORITIES = "nodes/strategy/strategic-priorities";

const stream = (u: User, qs = "") => jsonRequest(app, "GET", `/nests/${nestId}/stream${qs}`, undefined, u.apiKey);

async function rpc(apiKey: string, name: string, args: Record<string, unknown>) {
  const res = await app.request(`/nests/${nestId}/mcp`, {
    method: "POST",
    headers: { ...MCP_HEADERS, Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const ct = res.headers.get("content-type") || "";
  let body: any;
  if (ct.includes("application/json")) body = await res.json();
  else {
    const line = (await res.text()).split("\n").find((l: string) => l.startsWith("data: "));
    body = line ? JSON.parse(line.slice("data: ".length)) : {};
  }
  return {
    text: String(body?.result?.content?.[0]?.text ?? body?.error?.message ?? ""),
    data: body?.result?.structuredContent,
    isError: body?.result?.isError === true || !!body?.error,
  };
}

beforeAll(async () => {
  env = setupTestEnv();
  app = await createTestApp("key", { ownerEmail: "priya@fernhill.test" });
  priya = await registerUser(app, "priya@fernhill.test", "Priya");
  dana = await registerUser(app, "dana@fernhill.test", "Dana");
  vic = await registerUser(app, "vic@fernhill.test", "Vic");
  await resetAuthRateLimit();
  gina = await registerUser(app, "gina@fernhill.test", "Gina");
  sal = await registerUser(app, "sal@else.test", "Sal");
  nestId = (await jsonRequest(app, "POST", "/nests", { name: "Fernhill" }, priya.apiKey)).data.nest.id;
  for (const [u, permission] of [
    [dana, "write"],
    [vic, "read"],
  ] as const) {
    const r = await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: u.email, permission }, priya.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
  }
  for (const [title, folder, content] of [
    ["Strategic Priorities", "strategy", "# Strategic Priorities\n\n1. Win Juniper Health.\n"],
    ["Customer Onboarding", "sops", "# Customer Onboarding\n\nStandard onboarding takes 45 days.\n"],
  ]) {
    const r = await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, { title, folder, content }, priya.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
  }
  // Governed, and the owner approves directly (self-approve on).
  const set = await jsonRequest(app, "PATCH", `/nests/${nestId}/settings`, { stewardship_enabled: true, allow_self_approve: true }, priya.apiKey);
  expect(set.status, JSON.stringify(set.data)).toBe(200);
  // Gina reviews one document and reads nothing else.
  const st = await jsonRequest(
    app,
    "POST",
    `/nests/${nestId}/stewards`,
    { scope: "document", nodePattern: PRIORITIES, email: gina.email, role: "reviewer" },
    priya.apiKey,
  );
  expect(st.status, JSON.stringify(st.data)).toBeLessThan(300);

  // A draft proposed by Dana.
  const d = await jsonRequest(
    app,
    "POST",
    `/nests/${nestId}/nodes`,
    {
      title: "Juniper Health account notes",
      folder: "deals",
      content: "# Juniper Health account notes\n\nCFO needs pricing by Thursday.\nWill only sign if onboarding is under 30 days.\n",
    },
    dana.apiKey,
  );
  expect(d.data?.node?.id ?? d.data?.id, JSON.stringify(d.data)).toBe(JUNIPER);
  const s = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${JUNIPER}/submit-review`, { note: "From #deals" }, dana.apiKey);
  expect(s.status, JSON.stringify(s.data)).toBeLessThan(300);

  // An edit made outside the app.
  const path = join(process.env.DATA_ROOT!, "nests", nestId, `${ONBOARDING}.md`);
  writeFileSync(path, readFileSync(path, "utf-8").replace("Standard onboarding takes 45 days.", "Standard onboarding takes 30 days; enterprise 45."));
  const scan = await jsonRequest(app, "POST", `/nests/${nestId}/external-edits/scan`, {}, priya.apiKey);
  expect(scan.data.staged, JSON.stringify(scan.data)).toBe(1);
});

afterAll(async () => {
  await env.cleanup();
});

describe("EX-7: a draft in review waits under Needs your decision, with its diff", () => {
  it("the owner sees it with the changed lines and may decide it", async () => {
    const r = await stream(priya, "?filter=needs");
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    const item = r.data.pending.find((p: any) => p.document_id === JUNIPER);
    expect(item).toMatchObject({ kind: "review", title: "Juniper Health account notes", by: dana.email, note: "From #deals", can_decide: true });
    expect(item.changes).toEqual(expect.arrayContaining([{ op: "+", text: "CFO needs pricing by Thursday." }]));
  });
});

describe("EX-8: an edit made outside the app is labelled as one, with Accept / Reject", () => {
  it("it carries its source, its changed lines and the decision", async () => {
    const r = await stream(priya);
    const item = r.data.pending.find((p: any) => p.document_id === ONBOARDING);
    expect(item).toMatchObject({ kind: "external_edit", source: "out-of-band-edit", can_decide: true });
    suggestionId = item.suggestion_id;
    expect(suggestionId).toBeTruthy();
    expect(item.changes).toEqual(
      expect.arrayContaining([
        { op: "-", text: "Standard onboarding takes 45 days." },
        { op: "+", text: "Standard onboarding takes 30 days; enterprise 45." },
      ]),
    );
  });
});

describe("EX-9: two items wait, so Stream shows 2", () => {
  it("needs_decision is 2, on the list and on the count-only read", async () => {
    expect((await stream(priya)).data.needs_decision).toBe(2);
    expect((await stream(priya, "?count=1")).data).toEqual({ needs_decision: 2 });
  });

  it("MCP context_nest_stream says the same (parity)", async () => {
    const r = await rpc(priya.apiKey, "context_nest_stream", { filter: "needs" });
    expect(r.isError, r.text).toBe(false);
    expect(r.data.needs_decision).toBe(2);
    expect(r.data.pending.map((p: any) => p.document_id).sort()).toEqual([JUNIPER, ONBOARDING].sort());
  });
});

describe("EX-11 (denied): a member without review rights sees the items, no decide, no count", () => {
  for (const who of ["vic", "dana"] as const) {
    it(`${who} reads both items with can_decide false and a count of 0`, async () => {
      const u = who === "vic" ? vic : dana;
      const r = await stream(u);
      expect(r.status).toBe(200);
      expect(r.data.needs_decision).toBe(0);
      const docs = r.data.pending.map((p: any) => p.document_id);
      // PO-1568: the viewer does not see Juniper, a never-approved draft; the writer does.
      expect(docs).toEqual(expect.arrayContaining(who === "vic" ? [ONBOARDING] : [JUNIPER, ONBOARDING]));
      if (who === "vic") expect(docs).not.toContain(JUNIPER);
      expect(r.data.pending.every((p: any) => p.can_decide === false)).toBe(true);
      expect((await stream(u, "?filter=needs")).data.pending).toEqual([]);
      expect((await stream(u, "?count=1")).data).toEqual({ needs_decision: 0 });
    });
  }

  it("a viewer cannot accept or reject the outside edit over MCP or REST", async () => {
    const mcp = await rpc(vic.apiKey, "context_external_edit_decide", { id: ONBOARDING, suggestion_id: suggestionId, decision: "accept" });
    expect(mcp.isError).toBe(true);
    const rest = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${ONBOARDING}/external-edits/${suggestionId}/approve`, {}, vic.apiKey);
    expect(rest.status).toBe(403);
    expect((await stream(priya)).data.needs_decision).toBe(2);
  });
});

describe("EX-12 (denied): nothing about a document the viewer cannot read", () => {
  it("a reviewer of one document is not let into the nest's Stream: 404 on REST and MCP, nothing named", async () => {
    const rest = await stream(gina);
    expect(rest.status).toBe(404);
    expect(JSON.stringify(rest.data)).not.toMatch(/juniper|onboarding/i);
    const mcp = await rpc(gina.apiKey, "context_nest_stream", {});
    expect(mcp.isError).toBe(true);
    expect(mcp.text).not.toMatch(/juniper|onboarding/i);
  });

  it("the service itself keeps only documents the viewer reads: no item, decision or count about the others", async () => {
    // Defence in depth under the route gate: every item is filtered by the
    // document read rule (filterAccessible), whoever reaches the service.
    const { nestDecisions } = await import("../src/governance/decision-service.js");
    const out = await nestDecisions({ nestId, userId: gina.userId, userEmail: gina.email, filter: "everything" });
    expect(out.needs_decision).toBe(0);
    expect(out.pending).toEqual([]);
    expect(out.decided).toEqual([]);
    // Strategic Priorities itself mentions Juniper; the other documents never appear.
    expect(JSON.stringify(out)).not.toMatch(/juniper-health-account-notes|customer-onboarding|account notes|Customer Onboarding/);
    expect(out.activity.every((a) => a.document_id === PRIORITIES)).toBe(true);
  });

  it("someone with no access gets 404", async () => {
    expect((await stream(sal)).status).toBe(404);
    expect((await stream(sal, "?count=1")).status).toBe(404);
  });
});

describe("EX-10: a decided item moves under Earlier, already decided, with who decided", () => {
  it("the owner publishes the draft with the existing endpoint", async () => {
    const r = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${JUNIPER}/approve`, {}, priya.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
    const s = (await stream(priya)).data;
    expect(s.pending.some((p: any) => p.document_id === JUNIPER)).toBe(false);
    const done = s.decided.find((d: any) => d.document_id === JUNIPER);
    expect(done.decided).toMatchObject({ status: "approved", by: priya.email, by_name: "Priya" });
    expect(s.needs_decision).toBe(1);
  });

  it("the owner accepts the outside edit over MCP, and it is decided too", async () => {
    const r = await rpc(priya.apiKey, "context_external_edit_decide", { id: ONBOARDING, suggestion_id: suggestionId, decision: "accept" });
    expect(r.isError, r.text).toBe(false);
    const s = (await stream(priya)).data;
    expect(s.needs_decision).toBe(0);
    const done = s.decided.find((d: any) => d.kind === "external_edit");
    expect(done).toMatchObject({ document_id: ONBOARDING, decided: { status: "approved", by: priya.email } });
    // The versions the two verdicts wrote are the decided items, not repeated as activity.
    const repeated = s.activity.filter(
      (a: any) => [JUNIPER, ONBOARDING].includes(a.document_id) && (a.kind === "published" || a.kind === "approved"),
    );
    expect(repeated).toEqual([]);
  });
});

describe("EX-13: the Made outside the app filter shows only outside edits, decided or not", () => {
  it("only external_edit items, and no activity", async () => {
    const s = (await stream(priya, "?filter=outside")).data;
    const all = [...s.pending, ...s.decided];
    expect(all.length).toBeGreaterThan(0);
    expect(all.every((i: any) => i.kind === "external_edit")).toBe(true);
    expect(s.activity).toEqual([]);
  });

  it("an unknown filter is refused on both surfaces", async () => {
    expect((await stream(priya, "?filter=bogus")).status).toBe(400);
    expect((await rpc(priya.apiKey, "context_nest_stream", { filter: "bogus" })).isError).toBe(true);
  });
});

describe("PO-1648: a reassigned task reads as reassigned in the nest's Stream", () => {
  it("the activity row is kind fields, names Dana, and MCP says reassigned/assigned too", async () => {
    const created = await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, { title: "Update the incident escalation SOP", type: "task", content: "# SOP\n\nSteps." }, priya.apiKey);
    expect(created.status, JSON.stringify(created.data)).toBeLessThan(300);
    const id = created.data.node.id;
    const r = await jsonRequest(app, "PATCH", `/nests/${nestId}/nodes/${id}`, { assignee: dana.email }, priya.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    const row = (await stream(priya, "?filter=everything")).data.activity.find((a: any) => a.document_id === id && a.version === 2);
    expect(row).toMatchObject({ kind: "fields", fields: [{ field: "assignee", from: null, to: "Dana" }] });
    const m = await rpc(priya.apiKey, "context_nest_stream", { filter: "everything" });
    expect(m.text).toContain("assigned Update the incident escalation SOP to Dana");
    // Someone with no access learns nothing about it.
    const forSal = await stream(sal, "?filter=everything");
    expect(JSON.stringify(forSal.data ?? {})).not.toContain("incident escalation");
  });
});
