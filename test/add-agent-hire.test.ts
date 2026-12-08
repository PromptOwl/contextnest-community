/**
 * PO-1557 follow-up: add an agent where people meet agents, through hire
 * (POST /nests/:id/hire). One test per example row the screen relies on.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let priya: { apiKey: string; email: string };
let dana: { apiKey: string; email: string };
let vic: { apiKey: string; email: string };
let nestId: string;
let grokKey: string;

const hire = (key: string, body: Record<string, unknown>) => jsonRequest(app, "POST", `/nests/${nestId}/hire`, body, key);
const hired = async (key: string) => (await jsonRequest(app, "GET", `/nests/${nestId}/hire`, undefined, key)).data.hired as any[];

beforeAll(async () => {
  process.env.EXPERIMENTAL_AGENT_STREAM = "true";
  env = setupTestEnv();
  app = await createTestApp("key");
  priya = await registerUser(app, "priya@fernhill.test", "Priya");
  dana = await registerUser(app, "dana@fernhill.test", "Dana");
  await resetAuthRateLimit();
  vic = await registerUser(app, "vic@fernhill.test", "Vic");
  nestId = (await jsonRequest(app, "POST", "/nests", { name: "Fernhill" }, priya.apiKey)).data.nest.id;
  for (const [email, permission] of [[dana.email, "write"], [vic.email, "read"]]) {
    const r = await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email, permission }, priya.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
  }
});

afterAll(async () => {
  delete process.env.EXPERIMENTAL_AGENT_STREAM;
  await env.cleanup();
});

describe("po-1557 add an agent (hire)", () => {
  it("EX-1: Priya adds Grok: a key shown once, then waiting for first contact", async () => {
    const r = await hire(priya.apiKey, { kind: "key", handle: "grok", name: "Grok" });
    expect(r.status, JSON.stringify(r.data)).toBe(201);
    expect(r.data.api_key).toMatch(/^cnst_/);
    grokKey = r.data.api_key;
    const row = (await hired(priya.apiKey)).find((h) => h.handle === "grok");
    expect(row).toMatchObject({ kind: "key", hired_by: priya.email, last_used_at: null });
  });

  it("EX-2: Grok's first call: connected, with the time", async () => {
    expect((await jsonRequest(app, "GET", `/nests/${nestId}`, undefined, grokKey)).status).toBe(200);
    const row = (await hired(priya.apiKey)).find((h) => h.handle === "grok");
    expect(row.last_used_at).toEqual(expect.any(String));
  });

  it("EX-3 (denied): Vic, a viewer, is refused, and told who can", async () => {
    const r = await hire(vic.apiKey, { kind: "key", handle: "vicbot" });
    expect(r.status).toBe(403);
    expect(r.data.error).toMatch(/write access/);
  });

  it("EX-4: the name is taken: told who has it; no second agent", async () => {
    const r = await hire(dana.apiKey, { kind: "key", handle: "grok" });
    expect(r.status).toBe(200);
    expect(r.data).toMatchObject({ created: false, hired: { hired_by: priya.email } });
    expect(r.data.api_key).toBeUndefined();
    expect((await hired(priya.apiKey)).filter((h) => h.handle === "grok")).toHaveLength(1);
  });

  it("EX-5: one of ours with no model key is shown unavailable, with the reason", async () => {
    const r = await jsonRequest(app, "GET", `/nests/${nestId}/hire/catalog`, undefined, priya.apiKey);
    const hootie = r.data.catalog.find((c: any) => c.kind === "hootie");
    expect(hootie).toMatchObject({ available: false, reason: expect.stringMatching(/Hootie/) });
  });

  it("EX-8 (hidden): Dana's list has the agents in her nest, never a key", async () => {
    const list = await hired(dana.apiKey);
    expect(list.map((h) => h.handle)).toContain("grok");
    expect(JSON.stringify(list)).not.toMatch(/cnst_/);
  });

  it("EX-9 (denied): an agent's own key may not add another agent", async () => {
    const r = await hire(grokKey, { kind: "key", handle: "grok2" });
    expect(r.status).toBe(403);
  });

  it("access: a writer adds her own agent and may not let go of the owner's", async () => {
    expect((await hire(dana.apiKey, { kind: "key", handle: "muse" })).status).toBe(201);
    expect((await jsonRequest(app, "DELETE", `/nests/${nestId}/hire/key/grok`, undefined, dana.apiKey)).status).toBe(403);
    expect((await jsonRequest(app, "DELETE", `/nests/${nestId}/hire/key/muse`, undefined, dana.apiKey)).status).toBe(200);
  });

  it("EX-7: Priya lets Grok go: its access ends at once", async () => {
    expect((await jsonRequest(app, "DELETE", `/nests/${nestId}/hire/key/grok`, undefined, priya.apiKey)).status).toBe(200);
    expect((await jsonRequest(app, "GET", `/nests/${nestId}`, undefined, grokKey)).status).toBe(401);
    expect((await hired(priya.apiKey)).map((h) => h.handle)).not.toContain("grok");
  });
});
