/**
 * PO-2058 shared fixture: a governed nest whose list reads go through
 * node_versions (display status, last editor, authorship). Used by the SQLite
 * and the Postgres file, so both dialects check the same literal rows.
 *
 * Doc A: v1 alice, v2 bob (approved), carol's edit submitted for review, and
 *        a system: auto-publish bump row.
 * Doc B: alice only, approved.
 * Doc C: draft, alice then bob, plus a document grant to dave.
 */
import { expect } from "vitest";
import { registerUser, jsonRequest, authed, resetAuthRateLimit, settleSeals } from "./helpers.js";

export type User = Awaited<ReturnType<typeof registerUser>>;
export const DOC_A = "nodes/doc-a";
export const DOC_B = "nodes/doc-b";
export const DOC_C = "nodes/doc-c";
export const MAIL = {
  owner: "owner@nvri.test",
  alice: "alice@nvri.test",
  bob: "bob@nvri.test",
  carol: "carol@nvri.test",
  dave: "dave@nvri.test",
};

export interface Fixture {
  nestId: string;
  owner: User;
}

const MCP_HEADERS = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };

export async function buildFixture(app: any): Promise<Fixture> {
  const owner = await registerUser(app, MAIL.owner, "Owner");
  const people: Record<string, User> = {};
  for (const who of ["alice", "bob", "carol"] as const) {
    await resetAuthRateLimit();
    people[who] = await registerUser(app, MAIL[who], who);
  }
  const ok = (r: { status: number; data: any }, what: string) =>
    expect(r.status, `${what}: ${JSON.stringify(r.data)}`).toBeLessThan(300);

  const nestId = (await jsonRequest(app, "POST", "/nests", { name: "Read index" }, owner.apiKey)).data.nest.id;
  for (const who of ["alice", "bob", "carol"] as const) {
    ok(await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: MAIL[who], permission: "write" }, owner.apiKey), `add ${who}`);
  }
  ok(await jsonRequest(app, "PATCH", `/nests/${nestId}/settings`, { stewardship_enabled: true }, owner.apiKey), "stewardship on");

  const create = async (who: User, title: string, content: string) =>
    ok(await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, { title, content }, who.apiKey), `create ${title}`);
  const edit = async (who: User, id: string, content: string) =>
    ok(await jsonRequest(app, "PATCH", `/nests/${nestId}/nodes/${id}`, { content }, who.apiKey), `edit ${id}`);
  // The writer submits; the owner (a different person) approves.
  const approve = async (writer: User, id: string) => {
    ok(await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${id}/submit-review`, { note: "ready" }, writer.apiKey), `submit ${id}`);
    ok(await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${id}/approve`, { note: "ok" }, owner.apiKey), `approve ${id}`);
  };

  // Doc A
  await create(people.alice, "Doc A", "# A v1");
  await approve(people.alice, DOC_A);
  await edit(people.bob, DOC_A, "# A v2");
  await approve(people.bob, DOC_A);
  await edit(people.carol, DOC_A, "# A v3");
  ok(await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${DOC_A}/submit-review`, { note: "carol's change" }, people.carol.apiKey), "carol submits");
  // A legacy auto-publish bump row on top (the engine numbers real versions,
  // so it goes last): not an edit, not a person.
  const { getDb } = await import("../src/db/client.js");
  const db = getDb();
  const max = Number(((await db.get("SELECT MAX(version) AS v FROM node_versions WHERE nest_id = ? AND node_id = ?", [nestId, DOC_A])) as any).v);
  await db.run(
    "INSERT INTO node_versions (nest_id, node_id, version, content_hash, author, status) VALUES (?, ?, ?, ?, ?, ?)",
    [nestId, DOC_A, max + 1, "bump", `system:auto-publish:${MAIL.owner}`, "published"],
  );

  // Doc B
  await create(people.alice, "Doc B", "# B");
  await approve(people.alice, DOC_B);

  // Doc C
  await create(people.alice, "Doc C", "# C v1");
  ok(await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${DOC_C}/submit-review`, { note: "first draft" }, people.alice.apiKey), "alice submits C");
  ok(await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${DOC_C}/reject`, { note: "more", kind: "changes" }, owner.apiKey), "send C back");
  await edit(people.bob, DOC_C, "# C v2");
  ok(
    await jsonRequest(app, "POST", `/nests/${nestId}/grants`, { target_type: "document", target: DOC_C, email: MAIL.dave, role: "read" }, owner.apiKey),
    "grant dave",
  );

  await settleSeals();
  return { nestId, owner };
}

export async function listRows(app: any, fx: Fixture): Promise<Record<string, any>> {
  const res = await jsonRequest(app, "GET", `/nests/${fx.nestId}/nodes`, undefined, fx.owner.apiKey);
  expect(res.status).toBe(200);
  return Object.fromEntries((res.data.nodes as any[]).map((n) => [n.id, n]));
}

/** context_list's text, as an agent with the owner's key reads it. */
export async function contextList(app: any, fx: Fixture): Promise<string> {
  const res = await app.request(`/nests/${fx.nestId}/mcp`, {
    method: "POST",
    headers: { ...MCP_HEADERS, ...authed(fx.owner.apiKey) },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "context_list", arguments: {} } }),
  });
  expect(res.status).toBe(200);
  const ct = res.headers.get("content-type") || "";
  const body = ct.includes("application/json")
    ? await res.json()
    : JSON.parse((await res.text()).split("\n").find((l: string) => l.startsWith("data: "))!.slice("data: ".length));
  expect(body.result?.isError, JSON.stringify(body)).toBeFalsy();
  return (body.result.content as Array<{ text?: string }>).map((c) => c.text ?? "").join("\n");
}

/** The prose row context_list gives one document. */
export function listLine(text: string, title: string): string {
  const line = text.split("\n").find((l) => l.includes(title));
  expect(line, `context_list has a row for ${title}:\n${text}`).toBeTruthy();
  return line!;
}
