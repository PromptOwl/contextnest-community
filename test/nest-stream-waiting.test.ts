/**
 * Red team 2026-12-07 on the nest's Stream (PO-1629):
 *
 *   - the count and the list of what waits were cut at 50, with no paging;
 *   - filters ran in memory after a 30-row cut, so "Apps and tables" could say
 *     nothing when there were matches, and there was no way past 30 rows;
 *   - "Needs your decision" also returned ordinary activity;
 *   - deletion and access requests waited on Home but not in the Stream count,
 *     so the same person saw three different numbers.
 *
 * One answer now (`waitingOn`, src/governance/decision-service.ts): the Stream
 * badge, the Needs your decision filter and MCP context_nest_stream read it.
 *
 * Fernhill: Priya owns and reviews it, Dana edits, Vic reads.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest } from "./helpers.js";

const MCP_HEADERS = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };
type User = { apiKey: string; userId: string; email: string };

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let priya: User;
let dana: User;
let vic: User;
let nestId: string;
const DRAFTS = 54;
const DOCS = 31;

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
  return { text: String(body?.result?.content?.[0]?.text ?? ""), data: body?.result?.structuredContent };
}

beforeAll(async () => {
  env = setupTestEnv();
  app = await createTestApp("key", { ownerEmail: "priya@fernhill.test" });
  priya = await registerUser(app, "priya@fernhill.test", "Priya");
  dana = await registerUser(app, "dana@fernhill.test", "Dana");
  vic = await registerUser(app, "vic@fernhill.test", "Vic");
  nestId = (await jsonRequest(app, "POST", "/nests", { name: "Fernhill" }, priya.apiKey)).data.nest.id;
  for (const [u, permission] of [
    [dana, "write"],
    [vic, "read"],
  ] as const) {
    const r = await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: u.email, permission }, priya.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
  }
  // The oldest change in the nest is an app. Two notes follow it, then Dana's
  // 54 drafts, then 31 more notes: the app is past the newest 30 changes.
  const note = async (i: number) => {
    const r = await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, { title: `Note ${i}`, folder: "notes", content: `# Note ${i}\n\nBody ${i}.\n` }, priya.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
  };
  const appNode = await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, { title: "Pipeline", type: "artifact", content: "<h1>Pipeline</h1>" }, priya.apiKey);
  expect(appNode.status, JSON.stringify(appNode.data)).toBeLessThan(300);
  await note(1);
  await note(2);
  const set = await jsonRequest(app, "PATCH", `/nests/${nestId}/settings`, { stewardship_enabled: true, allow_self_approve: true }, priya.apiKey);
  expect(set.status, JSON.stringify(set.data)).toBe(200);
  for (let i = 1; i <= DRAFTS; i++) {
    const d = await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, { title: `Draft ${i}`, folder: "drafts", content: `# Draft ${i}\n\ndraft body ${i}\n` }, dana.apiKey);
    const id = d.data?.node?.id ?? d.data?.id;
    const s = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${id}/submit-review`, {}, dana.apiKey);
    expect(s.status, JSON.stringify(s.data)).toBeLessThan(300);
  }
  for (let i = 3; i <= DOCS + 2; i++) await note(i);
}, 900_000);

afterAll(async () => {
  await env.cleanup();
});

describe("Finding 5: the count and the list of what waits are not cut at 50", () => {
  it("54 drafts wait on the owner: the count says 54, on the list read and on the count-only read", async () => {
    expect((await stream(priya, "?filter=needs")).data.needs_decision).toBe(DRAFTS);
    expect((await stream(priya, "?count=1")).data).toEqual({ needs_decision: DRAFTS });
  });

  it("the list pages: 50 first, the other 4 at pending_offset=50, none twice", async () => {
    const first = await stream(priya, "?filter=needs");
    expect(first.data.pending).toHaveLength(50);
    expect(first.data.pending_total).toBe(DRAFTS);
    const rest = await stream(priya, "?filter=needs&pending_offset=50");
    expect(rest.data.pending).toHaveLength(DRAFTS - 50);
    const ids = new Set([...first.data.pending, ...rest.data.pending].map((p: any) => p.id));
    expect(ids.size).toBe(DRAFTS);
  });

  it("MCP context_nest_stream pages the same way (parity)", async () => {
    const r = await rpc(priya.apiKey, "context_nest_stream", { filter: "needs", pending_offset: 50 });
    expect(r.data.needs_decision).toBe(DRAFTS);
    expect(r.data.pending).toHaveLength(DRAFTS - 50);
  });
});

// Recording 07 (2026-12-07): the Stream and the Home rail listed Dana's batch
// as Office note 45, 46, 47 … first: newest second first, but oldest first
// inside a second (requests are stamped to the second). One order, defined in
// decision-service (newestWaitingFirst) and read by both: newest first; inside
// one second by title, descending, numbers as numbers; then the id.
describe("Recording 07: what waits is in one order, newest first, on the Stream and on Home", () => {
  const expected = Array.from({ length: DRAFTS }, (_, k) => `Draft ${DRAFTS - k}`);

  it("the Stream lists the 54 drafts 54, 53 … 1", async () => {
    const r = await stream(priya, "?filter=needs&pending_limit=100");
    expect(r.data.pending.map((p: any) => p.title)).toEqual(expected);
  });

  it("the Home rail's list (My Work decisions) is in the same order, the same ids", async () => {
    const listed = (await stream(priya, "?filter=needs&pending_limit=100")).data.pending.map((p: any) => p.id);
    const work = await jsonRequest(app, "GET", "/me/work?sections=decisions", undefined, priya.apiKey);
    expect(work.status, JSON.stringify(work.data)).toBe(200);
    expect(work.data.decisions.filter((d: any) => d.nest_id === nestId).map((d: any) => d.id)).toEqual(listed);
  });

  it("Home's count is the total that waits, nest by nest, not the rows returned", async () => {
    const work = await jsonRequest(app, "GET", "/me/work?sections=decisions&limit=10", undefined, priya.apiKey);
    expect(work.status, JSON.stringify(work.data)).toBe(200);
    expect(work.data.decisions).toHaveLength(10);
    expect(work.data.decisions_total).toBe(DRAFTS);
    expect(work.data.decisions_by_nest).toEqual({ [nestId]: DRAFTS });
    // MCP context_my_work says the same number (parity).
    const r = await rpc(priya.apiKey, "context_my_work", { sections: ["decisions"], limit: 10 });
    expect(r.text).toContain(`## Needs your decision (${DRAFTS})`);
  });

  it("newestWaitingFirst: instants, not strings; then title, numbers as numbers; then id", async () => {
    const { newestWaitingFirst } = await import("../src/governance/decision-service.js");
    const item = (id: string, title: string, at: string) => ({ id, title, at });
    const rows = [
      item("a", "Office note 09", "2026-12-07 10:00:00"),
      item("b", "Office note 10", "2026-12-07 10:00:00"),
      item("c", "Outside edit", "2026-12-07T09:59:59.900Z"),
      item("d", "Office note 10", "2026-12-07 10:00:00"),
      item("e", "Newer", "2026-12-07T10:00:00.500Z"),
    ];
    expect([...rows].sort(newestWaitingFirst).map((r) => r.id)).toEqual(["e", "b", "d", "a", "c"]);
    expect([...rows].reverse().sort(newestWaitingFirst).map((r) => r.id)).toEqual(["e", "b", "d", "a", "c"]);
  });
});

describe("Finding 6: a filter is applied before the page is cut, and the activity pages", () => {
  it("Apps and tables finds the app that is older than the newest 30 changes", async () => {
    const r = await stream(priya, "?filter=apps");
    expect(r.data.activity.map((a: any) => a.title)).toContain("Pipeline");
    expect(r.data.activity.every((a: any) => a.type === "artifact")).toBe(true);
  });

  it("Documents leaves the app out and says where the next page starts; offset reads the next rows", async () => {
    const first = await stream(priya, "?filter=documents&limit=10");
    expect(first.data.activity).toHaveLength(10);
    expect(first.data.activity_next_offset).toBeGreaterThanOrEqual(10);
    const next = await stream(priya, `?filter=documents&limit=10&offset=${first.data.activity_next_offset}`);
    expect(next.data.activity).toHaveLength(10);
    const ids = new Set([...first.data.activity, ...next.data.activity].map((a: any) => a.id));
    expect(ids.size).toBe(20);
    // Read to the end: the app never shows, and the last page says so.
    let offset: number | null = 0;
    const titles: string[] = [];
    for (let guard = 0; offset !== null && guard < 20; guard++) {
      const page: any = await stream(priya, `?filter=documents&limit=100&offset=${offset}`);
      titles.push(...page.data.activity.map((a: any) => a.title));
      offset = page.data.activity_next_offset;
    }
    expect(offset).toBeNull();
    expect(titles).not.toContain("Pipeline");
    expect(titles).toContain("Note 1");
  });

  it("refuses a limit or offset that is not a number", async () => {
    expect((await stream(priya, "?limit=abc")).status).toBe(400);
    expect((await stream(priya, "?offset=-1")).status).toBe(400);
  });
});

describe("Finding 10: Needs your decision returns no ordinary activity", () => {
  it("the needs filter carries what waits, and no activity rows", async () => {
    const r = await stream(priya, "?filter=needs");
    expect(r.data.activity).toEqual([]);
    expect(r.data.pending.every((p: any) => p.can_decide)).toBe(true);
  });
});

describe("Finding 7: one answer for what waits on me in this nest", () => {
  let deletionId: string;
  let accessId: string;

  it("a deletion request and an access request wait on the owner like a draft does", async () => {
    const del = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/nodes/notes/note-1/request-deletion`, { reason: "Out of date" }, dana.apiKey);
    expect(del.status, JSON.stringify(del.data)).toBeLessThan(300);
    deletionId = del.data.request.id;
    const ask = await jsonRequest(app, "POST", `/nests/${nestId}/access-requests`, { target_type: "node", target_id: "nodes/notes/note-2", level: "write", note: "fixing typos" }, vic.apiKey);
    expect(ask.status, JSON.stringify(ask.data)).toBe(201);
    accessId = ask.data.request.id;

    const r = await stream(priya, "?filter=needs&pending_limit=100");
    expect(r.data.needs_decision).toBe(DRAFTS + 2);
    expect((await stream(priya, "?count=1")).data).toEqual({ needs_decision: DRAFTS + 2 });
    expect(r.data.pending).toHaveLength(DRAFTS + 2);
    expect(r.data.pending.find((p: any) => p.id === `deletion:${deletionId}`)).toMatchObject({
      kind: "deletion",
      document_id: "nodes/notes/note-1",
      title: "Note 1",
      by: dana.email,
      note: "Out of date",
      request_id: deletionId,
      target_type: "document",
      can_decide: true,
    });
    expect(r.data.pending.find((p: any) => p.id === `access:${accessId}`)).toMatchObject({
      kind: "access",
      document_id: "nodes/notes/note-2",
      title: "Note 2",
      by: vic.email,
      note: "fixing typos",
      request_id: accessId,
      target_type: "node",
      level: "write",
      can_decide: true,
    });
  });

  it("the service's waitingOn is that same list: same ids, same count", async () => {
    const { waitingOn } = await import("../src/governance/decision-service.js");
    const mine = await waitingOn({ nestId, userId: priya.userId, userEmail: priya.email });
    const listed = (await stream(priya, "?filter=needs&pending_limit=100")).data.pending.map((p: any) => p.id).sort();
    expect(mine.map((w) => w.id).sort()).toEqual(listed);
  });

  it("MCP context_nest_stream says the same number and names the requests (parity)", async () => {
    const r = await rpc(priya.apiKey, "context_nest_stream", { filter: "needs", pending_limit: 100 });
    expect(r.data.needs_decision).toBe(DRAFTS + 2);
    expect(r.text).toContain(`${DRAFTS + 2} waiting on your decision`);
    expect(r.text).toContain("Deletion request: Note 1");
    expect(r.text).toContain("Access request: Note 2");
  });

  it("(denied) an editor who decides neither sees no request and no count of them", async () => {
    const r = await stream(dana, "?filter=everything&pending_limit=100");
    expect(r.data.needs_decision).toBe(0);
    expect(r.data.pending.filter((p: any) => p.kind === "deletion" || p.kind === "access")).toEqual([]);
    expect(JSON.stringify(r.data)).not.toContain("fixing typos");
  });

  it("(denied) the viewer who asked for access is not told it waits on him, and sees no deletion request", async () => {
    const r = await stream(vic, "?filter=everything&pending_limit=100");
    expect(r.data.needs_decision).toBe(0);
    expect(r.data.pending.filter((p: any) => p.kind === "deletion" || p.kind === "access")).toEqual([]);
    expect(JSON.stringify(r.data)).not.toContain("Out of date");
  });
});
