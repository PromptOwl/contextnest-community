/**
 * PO-1699: GET /me/agent-changes — the documents agents changed in my name,
 * across my nests: what I wrote through an agent, and what the agents I hired
 * wrote. Only documents I can still read.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers";

let env: ReturnType<typeof setupTestEnv>;
let app: any;
type U = { apiKey: string; email: string; userId: string };
let owner: U, ed: U, ann: U;
let nestA: string, nestB: string;

const write = (u: U, nest: string, title: string, agent: string) =>
  jsonRequest(app, "POST", `/nests/${nest}/nodes`, { title, content: "x", client: { agent } }, u.apiKey);
const changes = async (u: U, q = "") => {
  const r = await jsonRequest(app, "GET", `/me/agent-changes${q}`, undefined, u.apiKey);
  expect(r.status, JSON.stringify(r.data)).toBe(200);
  return r.data.items as Array<{ nestId: string; nodeId: string; title: string; author: string; client: { agent?: string } | null; at: string }>;
};

beforeAll(async () => {
  env = setupTestEnv();
  process.env.TEAM_CHAT_ENABLED = "true";
  app = await createTestApp("key", { ownerEmail: "owner@ma.test" });
  owner = await registerUser(app, "owner@ma.test");
  ed = await registerUser(app, "ed@ma.test");
  await resetAuthRateLimit();
  ann = await registerUser(app, "ann@ma.test");
  nestA = (await jsonRequest(app, "POST", "/nests", { name: "A" }, owner.apiKey)).data.nest.id;
  nestB = (await jsonRequest(app, "POST", "/nests", { name: "B" }, owner.apiKey)).data.nest.id;
  for (const n of [nestA, nestB]) {
    for (const u of [ed, ann]) {
      await jsonRequest(app, "POST", `/nests/${n}/collaborators`, { email: u.email, permission: "write" }, owner.apiKey);
    }
  }
  expect((await write(ed, nestA, "Grok in A", "grok")).status).toBeLessThan(300);
  expect((await write(ed, nestB, "Grok in B", "grok")).status).toBeLessThan(300);
  expect((await write(ed, nestA, "Claude in A", "claude")).status).toBeLessThan(300);
  expect((await write(ann, nestA, "Ann's agent", "grok")).status).toBeLessThan(300);
});

afterAll(async () => {
  delete process.env.TEAM_CHAT_ENABLED;
  await env.cleanup();
});

describe("PO-1699: My agents — documents agents changed in my name", () => {
  it("AC-1: an agent wrote with my key in nests A and B: both show, newest first, with nest and agent", async () => {
    const items = await changes(ed);
    const titles = items.map((i) => i.title);
    expect(titles).toEqual(expect.arrayContaining(["Grok in A", "Grok in B", "Claude in A"]));
    expect(items.map((i) => i.at)).toEqual([...items.map((i) => i.at)].sort().reverse());
    const b = items.find((i) => i.title === "Grok in B")!;
    expect(b.nestId).toBe(nestB);
    expect(b.client?.agent).toBe("grok");
  });

  it("AC-2: another person's agent's change is not listed", async () => {
    expect((await changes(ed)).map((i) => i.title)).not.toContain("Ann's agent");
  });

  it("AC-4: picking an agent shows only its changes", async () => {
    expect((await changes(ed, "?agent=claude")).map((i) => i.title)).toEqual(["Claude in A"]);
    // Any letter case, the same on SQLite and Postgres.
    expect((await changes(ed, "?agent=Claude")).map((i) => i.title)).toEqual(["Claude in A"]);
  });

  it("a nest filter shows only that nest", async () => {
    expect((await changes(ed, `?nest=${nestB}`)).map((i) => i.title)).toEqual(["Grok in B"]);
  });

  it("an agent I hired is listed too, even though it writes as itself", async () => {
    const h = await jsonRequest(app, "POST", `/nests/${nestA}/hire`, { kind: "key", handle: "scout" }, ed.apiKey);
    expect(h.status, JSON.stringify(h.data)).toBe(201);
    const w = await jsonRequest(app, "POST", `/nests/${nestA}/nodes`, { title: "Scout found", content: "y" }, h.data.api_key);
    expect(w.status).toBeLessThan(300);
    const items = await changes(ed);
    expect(items.map((i) => i.title)).toContain("Scout found");
    expect((await changes(ed, `?agent=${encodeURIComponent(h.data.hired.principal.email)}`)).map((i) => i.title)).toEqual(["Scout found"]);
    expect((await changes(ann)).map((i) => i.title)).not.toContain("Scout found");
  });

  it("AC-3: when I lose access to nest B, its changes are hidden", async () => {
    const list = await jsonRequest(app, "GET", `/nests/${nestB}/collaborators`, undefined, owner.apiKey);
    const row = (list.data.collaborators ?? list.data).find((c: any) => c.email === ed.email);
    expect((await jsonRequest(app, "DELETE", `/nests/${nestB}/collaborators/${row.id}`, undefined, owner.apiKey)).status).toBeLessThan(300);
    expect((await changes(ed)).map((i) => i.title)).not.toContain("Grok in B");
  });

  it("?nest= for a nest I cannot read lists nothing", async () => {
    const own = (await jsonRequest(app, "POST", "/nests", { name: "Owner only" }, owner.apiKey)).data.nest.id;
    await write(owner, own, "Owner secret", "grok");
    expect(await changes(ed, `?nest=${own}`)).toEqual([]);
  });

  it("an agent key sees only changes in its own name, never the person's who hired it", async () => {
    const h = await jsonRequest(app, "POST", `/nests/${nestA}/hire`, { kind: "key", handle: "peeker" }, ed.apiKey);
    expect(h.status, JSON.stringify(h.data)).toBe(201);
    const r = await jsonRequest(app, "GET", "/me/agent-changes", undefined, h.data.api_key);
    expect(JSON.stringify(r.data)).not.toContain("Grok in A");
    expect(JSON.stringify(r.data)).not.toContain("Scout found");
  });

  it("a bad limit or offset falls back to the default page", async () => {
    expect((await changes(ed, "?offset=-5&limit=abc")).length).toBeGreaterThan(0);
  });

  it("the changes of an agent I hired in a nest I have left are hidden", async () => {
    const list = await jsonRequest(app, "GET", `/nests/${nestA}/collaborators`, undefined, owner.apiKey);
    const row = (list.data.collaborators ?? list.data).find((c: any) => c.email === ed.email);
    expect((await jsonRequest(app, "DELETE", `/nests/${nestA}/collaborators/${row.id}`, undefined, owner.apiKey)).status).toBeLessThan(300);
    expect((await changes(ed)).map((i) => i.title)).not.toContain("Scout found");
  });
});
