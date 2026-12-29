/**
 * PO-1998 step 5: GET /nests/:id/nodes?summary=1, the short document list.
 * Six fields per row, from the same access filter as the full list: for every
 * role the short list is the full list with the other fields left out.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit, settleSeals } from "./helpers.js";

type User = { apiKey: string; userId: string; email: string };
const FIELDS = ["completed_at", "id", "status", "tags", "title", "type"];
const OPEN = "nodes/open-doc";
const EDITED = "nodes/edited-doc";
const NEVER = "nodes/never-approved";
const DONE = "nodes/work/done-task";
const DRIFTED = "nodes/drifted-doc";

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let nest: string;
let secret: string;
let dm: string;
const u = {} as Record<"owner" | "editor" | "reviewer" | "viewer" | "guest" | "outsider", User>;

async function must(p: Promise<{ status: number; data: any }>) {
  const r = await p;
  expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
  return r.data;
}
const call = (who: User, method: string, path: string, body?: object) => jsonRequest(app, method, path, body, who.apiKey);
const list = async (who: User, qs = "") => (await must(call(who, "GET", `/nests/${nest}/nodes?${qs}`))).nodes as any[];
const cut = (rows: any[]) =>
  rows.map((r) => ({ id: r.id, title: r.title, type: r.type, tags: r.tags, status: r.status, ...(r.completed_at ? { completed_at: r.completed_at } : {}) }));

/** The short list for this caller, checked row by row against the full one. */
async function short(who: User, qs = "") {
  const rows = await list(who, `summary=1&${qs}`);
  for (const r of rows) expect(Object.keys(r).filter((k) => !FIELDS.includes(k)), r.id).toEqual([]);
  expect(rows).toEqual(cut(await list(who, qs)));
  return rows;
}
const ids = (rows: any[]) => rows.map((r) => r.id);
const statusOf = (rows: any[], id: string) => rows.find((r) => r.id === id)?.status;

beforeAll(async () => {
  env = setupTestEnv();
  process.env.TEAM_CHAT_ENABLED = "true";
  app = await createTestApp("key");
  for (const name of ["owner", "editor", "reviewer", "viewer", "guest", "outsider"] as const) {
    await resetAuthRateLimit();
    u[name] = await registerUser(app, `${name}@short.test`, name);
  }
  nest = (await must(call(u.owner, "POST", "/nests", { name: "Short" }))).nest.id;
  const add = (body: object) => must(call(u.owner, "POST", `/nests/${nest}/nodes`, body));
  await add({ title: "Open Doc", content: "Open.", tags: ["#open"] });
  await add({ title: "Edited Doc", content: "First.", tags: ["#open"] });
  await add({ title: "Drifted Doc", content: "As the app wrote it." });
  await add({ title: "Old Doc", content: "Old." });
  await add({ title: "Done Task", content: "Task.", type: "task", folder: "work", tags: ["#todo"] });
  await must(call(u.owner, "PATCH", `/nests/${nest}/nodes/${DONE}`, { tags: ["#done"] }));
  await must(call(u.owner, "POST", `/nests/${nest}/nodes/nodes/old-doc/archive`, {}));
  await settleSeals();
  const file = join(process.env.DATA_ROOT!, "nests", nest, "nodes", "drifted-doc.md");
  writeFileSync(file, readFileSync(file, "utf-8").replace("As the app wrote it.", "Changed on disk."));
  expect((await must(call(u.owner, "POST", `/nests/${nest}/external-edits/scan`, {}))).staged).toBe(1);

  await must(call(u.owner, "PATCH", `/nests/${nest}/settings`, { stewardship_enabled: true }));
  await must(call(u.owner, "PATCH", `/nests/${nest}/nodes/${EDITED}`, { content: "Second, a draft." }));
  await add({ title: "Never Approved", content: "Draft only." });
  for (const [who, permission] of [["editor", "write"], ["viewer", "read"]] as const)
    await must(call(u.owner, "POST", `/nests/${nest}/collaborators`, { email: u[who].email, permission }));
  await must(call(u.owner, "POST", `/nests/${nest}/stewards`, { scope: "nest", users: [{ email: u.reviewer.email, role: "reviewer" }] }));
  await must(call(u.owner, "POST", `/nests/${nest}/grants`, { target_type: "document", target: OPEN, email: u.guest.email, role: "read" }));
  await must(call(u.owner, "POST", `/nests/${nest}/channels`, { name: "general", purpose: "All" }));
  await must(call(u.owner, "POST", `/nests/${nest}/channels`, { name: "secret", private: true, purpose: "Few" }));
  secret = "nodes/channels/secret";
  dm = (await must(call(u.owner, "POST", `/nests/${nest}/conversations`, { members: [u.editor.email] }))).conversation.id;
  await settleSeals();
}, 180_000);

afterAll(async () => {
  delete process.env.TEAM_CHAT_ENABLED;
  await env.cleanup();
});

describe("po-1998: the short document list", () => {
  it("EX-10 owner, editor and reviewer get the documents and statuses of the full list, drafts included", async () => {
    for (const who of [u.owner, u.editor, u.reviewer]) {
      const rows = await short(who);
      expect(ids(rows), who.email).toEqual(expect.arrayContaining([OPEN, EDITED, NEVER, DONE, DRIFTED]));
      expect(statusOf(rows, EDITED), who.email).not.toBe("published");
    }
  });
  it("EX-11 a viewer gets approved documents as published, and not the one never approved", async () => {
    const rows = await short(u.viewer);
    expect(statusOf(rows, EDITED)).toBe("published");
    expect(ids(rows)).toContain(OPEN);
    expect(ids(rows)).not.toContain(NEVER);
  });
  it("EX-13 a person with one shared document gets that document only", async () => {
    expect(ids(await short(u.guest))).toEqual([OPEN]);
  });
  it("EX-14 a private channel or direct message is left out for a member who is not in it; a public channel is not", async () => {
    expect(ids(await short(u.owner))).toEqual(expect.arrayContaining([secret, dm]));
    const reviewer = ids(await short(u.reviewer));
    expect(reviewer).not.toContain(secret);
    expect(reviewer).not.toContain(dm);
    expect(ids(await short(u.editor))).toContain("nodes/channels/general");
  });
  it("EX-15 a person with no access is refused", async () => {
    const r = await call(u.outsider, "GET", `/nests/${nest}/nodes?summary=1`);
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(r.data)).not.toContain("open-doc");
  });
  it("EX-16 a completed task keeps its completion time", async () => {
    expect((await short(u.owner)).find((r) => r.id === DONE)).toMatchObject({ title: "Done Task", type: "task", tags: expect.arrayContaining(["#done"]), completed_at: expect.any(String) });
  });
  it("EX-17 every other filter works the same", async () => {
    expect(ids(await short(u.owner, "folder=work"))).toEqual([DONE]);
    expect(ids(await short(u.owner, "type=task"))).toEqual([DONE]);
    expect(ids(await short(u.owner, "tag=open")).sort()).toEqual([EDITED, OPEN]);
    expect(ids(await short(u.owner, "archived=1"))).toEqual(["nodes/old-doc"]);
    expect(await short(u.owner, "limit=2")).toHaveLength(2);
    expect((await short(u.owner, "status=draft")).length).toBeGreaterThan(0);
    expect(ids(await short(u.owner, "approved_only=1"))).not.toContain(NEVER);
    await short(u.owner, "content=1");
  });
  it("EX-18 a document with an external edit waiting says so", async () => {
    expect(statusOf(await short(u.owner), DRIFTED)).toBe("external_edit_pending");
  });
  it("EX-19 without summary, or with summary=0, rows keep every field", async () => {
    for (const qs of ["", "summary=0"]) {
      const row = (await list(u.owner, qs)).find((r) => r.id === OPEN);
      expect(row).toMatchObject({ version: 1, author: expect.any(String), last_edit: expect.any(Object), collaborators: expect.any(Array) });
    }
  });
  // Last: it makes the nest public.
  it("EX-12 a public reader gets approved documents only", async () => {
    await must(call(u.owner, "PATCH", `/nests/${nest}/visibility`, { visibility: "public", acknowledge_public: true }));
    const rows = await short(u.outsider);
    expect(ids(rows)).toEqual(expect.arrayContaining([OPEN, EDITED]));
    expect(ids(rows)).not.toContain(NEVER);
    expect(new Set(rows.map((r) => r.status))).toEqual(new Set(["published"]));
  });
});
