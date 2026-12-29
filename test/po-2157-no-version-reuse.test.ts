/**
 * po-2157: a discarded draft's version number is never used again, so a client
 * that still holds it gets a 409 on save, discard and restore, and the
 * colleague's newer draft stays.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdirSync, writeFileSync } from "fs";
import { join } from "path";
import { createTestApp, jsonRequest, registerUser, setupTestEnv } from "./helpers.js";

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let lead: { apiKey: string };
let ana: { apiKey: string };
let ben: { apiKey: string };
let nestId: string;

beforeAll(async () => {
  env = setupTestEnv();
  app = await createTestApp("key", { superAdmins: ["lead@acme.com"] });
  lead = await registerUser(app, "lead@acme.com", "Lead");
  ana = await registerUser(app, "ana@acme.com", "Ana");
  ben = await registerUser(app, "ben@acme.com", "Ben");
  nestId = (await jsonRequest(app, "POST", "/nests", { name: "V2157" }, lead.apiKey)).data.nest.id;
  for (const email of ["ana@acme.com", "ben@acme.com"]) {
    await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email, permission: "write" }, lead.apiKey);
  }
  // Stewardship on: Ana and Ben draft. Self-approve on: Lead's own edits publish.
  const nestPath = join(env.dataDir, "nests", nestId);
  mkdirSync(nestPath, { recursive: true });
  writeFileSync(
    join(nestPath, "stewards.yaml"),
    `nest:
  - email: ana@acme.com, role: editor, can_approve: false
  - email: ben@acme.com, role: editor, can_approve: false
  - email: lead@acme.com, role: reviewer, can_approve: true
`,
  );
  await jsonRequest(app, "POST", `/nests/${nestId}/stewards/sync`, {}, lead.apiKey);
  await jsonRequest(app, "PATCH", `/nests/${nestId}/settings`, { allow_self_approve: true }, lead.apiKey);
});
afterAll(() => env.cleanup());

/** One call on a document, with the X-Base-Version the caller read (or none). */
async function call(who: { apiKey: string }, method: string, path: string, body?: unknown, base?: number | string) {
  const res = await app.request(`/nests/${nestId}/nodes${path && `/${path}`}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${who.apiKey}`,
      ...(base === undefined ? {} : { "X-Base-Version": String(base) }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, data: (await res.json()) as any };
}

const save = async (who: { apiKey: string }, id: string, content: string): Promise<number> => {
  const res = await call(who, "PATCH", id, { content });
  expect(res.status).toBe(200);
  return res.data.version;
};

const contentOf = async (id: string): Promise<string> => (await call(ben, "GET", id)).data.node.content;

/** A published document with Ana's draft on top. */
async function draftOnPublished(title: string) {
  const id: string = (await call(ana, "POST", "", { title, content: "# Policy\n\nfirst" })).data.node.id;
  expect((await call(ana, "POST", `${id}/submit-review`, {})).status).toBe(201);
  expect((await call(lead, "POST", `${id}/approve`, {})).status).toBe(200);
  return { id, read: await save(ana, id, "# Policy\n\nana draft") };
}

/** Ana's draft is discarded: she still holds `read`, a number nothing has now. */
async function discarded(title: string) {
  const { id, read } = await draftOnPublished(title);
  const res = await call(ana, "POST", `${id}/discard`);
  expect(res.status).toBe(200);
  expect(res.data.version).toBeLessThan(read);
  return { id, read, sealed: res.data.version as number };
}

describe("po-2157 a version number is never used twice", () => {
  it("EX-1 a stale save, discard and restore each get 409, and Ben's draft stays", async () => {
    const { id, read, sealed } = await discarded("Stale Checks");
    const benVersion = await save(ben, id, "# Policy\n\nben draft");
    expect(benVersion).toBe(read + 1);

    expect((await call(ana, "PATCH", id, { content: "ana again" }, read)).status).toBe(409);
    expect((await call(ana, "POST", `${id}/discard`, undefined, read)).status).toBe(409);
    expect((await call(ana, "POST", `${id}/revert`, { targetVersion: sealed }, read)).status).toBe(409);
    expect(await contentOf(id)).toContain("ben draft");
  });

  it("EX-1 the number stays used after two discards in a row", async () => {
    const { id, read } = await discarded("Twice Discarded");
    expect(await save(ben, id, "# Policy\n\nben one")).toBe(read + 1);
    expect((await call(ben, "POST", `${id}/discard`)).status).toBe(200);
    expect(await save(ben, id, "# Policy\n\nben two")).toBe(read + 2);
  });

  it("EX-1 the number stays used after the document index is rebuilt", async () => {
    const { id, read } = await discarded("Index Rebuilt");
    expect((await jsonRequest(app, "POST", `/nests/${nestId}/reindex`, {}, lead.apiKey)).status).toBe(200);
    expect(await save(ben, id, "# Policy\n\nben draft")).toBeGreaterThan(read);
  });

  it("EX-1 the number stays used after the document moves", async () => {
    const { id, read } = await discarded("Moved Away");
    const moved = await call(lead, "POST", `${id}/move`, { folder: "archive" });
    expect(moved.status).toBe(200);
    expect(await save(ben, moved.data.node.id, "# Policy\n\nben draft")).toBeGreaterThan(read);
  });

  it("EX-1 an edit that publishes directly takes a new number too", async () => {
    const { id, read } = await discarded("Published Directly");
    const res = await call(lead, "PATCH", id, { content: "# Policy\n\nlead edit" });
    expect(res.status).toBe(200);
    expect(res.data.node.status).toBe("published");
    expect(res.data.version).toBeGreaterThan(read);
    expect((await call(ana, "PATCH", id, { content: "ana again" }, read)).status).toBe(409);
    expect(await contentOf(id)).toContain("lead edit");
  });

  // EX-2: the version matches. EX-3: none is sent.
  it.each([
    ["EX-2", true],
    ["EX-3", false],
  ])("%s save, discard and restore are accepted as before (version sent: %s)", async (ex, sent) => {
    const { id, read } = await draftOnPublished(`Accepted ${ex}`);
    const base = (v: number) => (sent ? v : undefined);

    const saved = await call(ana, "PATCH", id, { content: "# Policy\n\nana more" }, base(read));
    expect(saved.status).toBe(200);
    const dropped = await call(ana, "POST", `${id}/discard`, undefined, base(saved.data.version));
    expect(dropped.status).toBe(200);
    const sealed = dropped.data.version;
    const restored = await call(ana, "POST", `${id}/revert`, { targetVersion: sealed }, base(sealed));
    expect(restored.status).toBe(200);
  });

  it("a malformed X-Base-Version is refused on discard and restore, and changes nothing", async () => {
    const { id } = await draftOnPublished("Malformed Header");
    expect((await call(ana, "POST", `${id}/discard`, undefined, "abc")).status).toBe(400);
    expect((await call(ana, "POST", `${id}/revert`, { targetVersion: 1 }, "abc")).status).toBe(400);
    expect(await contentOf(id)).toContain("ana draft");
  });
});
