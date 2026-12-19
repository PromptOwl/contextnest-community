/**
 * po-1813: a rename can't give a document a title another live document in
 * its folder already uses. Archived documents don't count; restoring one whose
 * title was taken meanwhile says so (REST and MCP).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest } from "./helpers.js";

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let owner: { apiKey: string; email: string };
let nestId: string;

const create = async (title: string, folder?: string) =>
  (await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, { title, content: `# ${title}\n\nbody`, folder }, owner.apiKey)).data.node
    .id as string;
const rename = (id: string, title: string) => jsonRequest(app, "PATCH", `/nests/${nestId}/nodes/${id}`, { title }, owner.apiKey);

beforeAll(async () => {
  env = setupTestEnv();
  app = await createTestApp("key");
  owner = await registerUser(app, "owner@acme.com", "Owner");
  nestId = (await jsonRequest(app, "POST", "/nests", { name: "Titles" }, owner.apiKey)).data.nest.id;
});

afterAll(() => env.cleanup());

describe("po-1813: rename to a title already in the folder", () => {
  it("is refused with 409, case ignored", async () => {
    const alpha = await create("Alpha");
    await create("Version doc");
    for (const t of ["Version doc", "version DOC "]) {
      const r = await rename(alpha, t);
      expect(r.status, JSON.stringify(r.data)).toBe(409);
      expect(r.data.error).toMatch(/Another document in this folder is already called/);
    }
  });

  it("is allowed in another folder, and for the document's own title", async () => {
    const beta = await create("Beta", "other");
    await create("Shared name");
    expect((await rename(beta, "Shared name")).status).toBe(200);
    expect((await rename(beta, "Shared name")).status).toBe(200);
  });

  it("an archived document's title is free; restoring it reports the clash", async () => {
    const old = await create("Gamma");
    expect((await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${old}/archive`, {}, owner.apiKey)).status).toBe(200);
    const fresh = await create("Delta");
    expect((await rename(fresh, "Gamma")).status).toBe(200);

    const r = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${old}/unarchive`, {}, owner.apiKey);
    expect(r.status).toBe(200);
    // Title only: the other document's id is never sent, since the caller may not be able to read it.
    expect(r.data.title_clash).toEqual({ title: "Gamma" });
    expect(JSON.stringify(r.data)).not.toContain(fresh);
  });

  it("a restore with no clash reports none", async () => {
    const lone = await create("Epsilon");
    await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${lone}/archive`, {}, owner.apiKey);
    const r = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${lone}/unarchive`, {}, owner.apiKey);
    expect(r.status).toBe(200);
    expect(r.data.title_clash).toBeUndefined();
  });
});

describe("po-1814: create with an archived document's title", () => {
  it("names the archived document and gives its id for Restore", async () => {
    const old = await create("Test doc");
    await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${old}/archive`, {}, owner.apiKey);
    const r = await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, { title: "Test doc", content: "# New\n\nbody" }, owner.apiKey);
    expect(r.status).toBe(409);
    expect(r.data).toMatchObject({ code: "archived_title", node_id: old });
    expect(r.data.error).toBe('An archived document already uses the title "Test doc". Restore it, or pick another title.');
  });

  it("a live document's title still gets the plain message", async () => {
    await create("Live doc");
    const r = await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, { title: "Live doc", content: "# x\n\ny" }, owner.apiKey);
    expect(r.status).toBe(409);
    expect(r.data.code).toBeUndefined();
    expect(r.data.error).toMatch(/A document already exists at/);
  });
});
