/**
 * The scripted model (src/hootie/scripted-model.ts): the test-only stand-in
 * the e2e server answers Hootie with. Nothing is mocked here: the server runs
 * with HOOTIE_SCRIPTED_MODEL=true, and its tool calls go through the real
 * loop, access checks and Confirm.
 *
 *   SM-1  off unless the flag is set; a production server refuses to boot with it
 *   SM-2  POST /hootie/script: 404 while off, 403 for a non-admin, 400 for a bad body
 *   SM-3  a scripted turn plays its rounds through the real tools; a write waits for Confirm
 *   SM-4  (denied) a scripted read of a nest the person can't open is refused, and
 *         {{tool_results}} shows nothing of it
 *   SM-5  a message with no script gets one plain answer
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";
import { assertScriptedModelAllowed, scriptedCredential, scriptedModelOn, UNSCRIPTED_ANSWER } from "../src/hootie/scripted-model.js";

type User = { apiKey: string; email: string; userId: string; cookie: string };

function events(text: string): Array<{ event: string; data: any }> {
  return text
    .split("\n\n")
    .map((c) => c.trim())
    .filter(Boolean)
    .map((chunk) => {
      let event = "message";
      const data: string[] = [];
      for (const line of chunk.split("\n")) {
        if (line.startsWith("event:")) event = line.slice(6).trim();
        else if (line.startsWith("data:")) data.push(line.slice(5).trim());
      }
      try {
        return { event, data: JSON.parse(data.join("\n")) };
      } catch {
        return { event, data: data.join("\n") };
      }
    });
}

describe("SM-1: the switch", () => {
  it("is off without the flag, and refused on a production server", () => {
    const saved = { flag: process.env.HOOTIE_SCRIPTED_MODEL, env: process.env.NODE_ENV };
    try {
      delete process.env.HOOTIE_SCRIPTED_MODEL;
      expect(scriptedModelOn()).toBe(false);
      expect(scriptedCredential()).toBeNull();
      process.env.HOOTIE_SCRIPTED_MODEL = "true";
      process.env.NODE_ENV = "production";
      expect(scriptedModelOn()).toBe(false);
      expect(scriptedCredential()).toBeNull();
      expect(() => assertScriptedModelAllowed()).toThrow(/test-only/);
      process.env.NODE_ENV = "test";
      expect(scriptedModelOn()).toBe(true);
      expect(() => assertScriptedModelAllowed()).not.toThrow();
    } finally {
      if (saved.flag === undefined) delete process.env.HOOTIE_SCRIPTED_MODEL;
      else process.env.HOOTIE_SCRIPTED_MODEL = saved.flag;
      process.env.NODE_ENV = saved.env;
    }
  });
});

describe("the scripted model behind the real Hootie routes", () => {
  let env: ReturnType<typeof setupTestEnv>;
  let app: any;
  let admin: User;
  let dana: User;
  let fernhill: string;
  let juniper: string;
  let secretId: string;
  let noticeId: string;

  const post = async (path: string, user: User, body: unknown) => {
    const res = await app.request(path, { method: "POST", headers: { "Content-Type": "application/json", Cookie: user.cookie }, body: JSON.stringify(body) });
    const text = await res.text();
    let data: any = text;
    try {
      data = JSON.parse(text);
    } catch {}
    return { status: res.status, text, data };
  };
  const ask = async (user: User, message: string) => events((await post("/hootie/chat", user, { message })).text);
  const answer = (ev: Array<{ event: string; data: any }>) => ev.filter((e) => e.event === "text" || e.event === "delta").map((e) => (typeof e.data === "string" ? e.data : e.data.text ?? "")).join("");

  beforeAll(async () => {
    env = setupTestEnv();
    process.env.HOOTIE_ENABLED = "true";
    process.env.HOOTIE_SCRIPTED_MODEL = "true";
    app = await createTestApp("key", { features: ["byok"], ownerEmail: "priya@fernhill.test" });
    admin = (await registerUser(app, "priya@fernhill.test", "Priya")) as User;
    await resetAuthRateLimit();
    dana = (await registerUser(app, "dana@fernhill.test", "Dana")) as User;
    await resetAuthRateLimit();
    fernhill = (await jsonRequest(app, "POST", "/nests", { name: "Fernhill" }, admin.apiKey)).data.nest.id;
    juniper = (await jsonRequest(app, "POST", "/nests", { name: "Juniper rollout" }, admin.apiKey)).data.nest.id;
    secretId = (await jsonRequest(app, "POST", `/nests/${fernhill}/nodes`, { title: "Fernhill Pricing", content: "FERNSECRET floor is 12%." }, admin.apiKey)).data.node.id;
    noticeId = (await jsonRequest(app, "POST", `/nests/${juniper}/nodes`, { title: "Renewal notice", content: "Notice is due 60 days before the term ends." }, admin.apiKey)).data.node.id;
    expect((await jsonRequest(app, "POST", `/nests/${juniper}/collaborators`, { email: dana.email, permission: "read" }, admin.apiKey)).status).toBe(201);
  }, 120_000);

  afterAll(async () => {
    delete process.env.HOOTIE_ENABLED;
    delete process.env.HOOTIE_SCRIPTED_MODEL;
    await env.cleanup();
  });

  it("SM-2: storing a script is a server admin's, and only while the switch is on", async () => {
    expect((await post("/hootie/script", dana, { message: "x", rounds: [] })).status).toBe(403);
    expect((await post("/hootie/script", admin, { message: "x" })).status).toBe(400);
    expect((await post("/hootie/script", admin, { message: "x", rounds: [{ text: 3 }] })).status).toBe(400);
    process.env.HOOTIE_SCRIPTED_MODEL = "false";
    try {
      expect((await post("/hootie/script", admin, { message: "x", rounds: [] })).status).toBe(404);
    } finally {
      process.env.HOOTIE_SCRIPTED_MODEL = "true";
    }
  });

  it("SM-3: a scripted edit runs the real tool loop and waits for Confirm", async () => {
    const message = "SM-3 add a line to the renewal notice";
    expect((await post("/hootie/script", admin, { message, rounds: [{ calls: [{ name: "context_update", input: { nest: juniper, id: noticeId, append: "Send it by email." } }] }, { text: "Proposed." }] })).status).toBe(200);
    const ev = await ask(admin, message);
    const card = ev.find((e) => e.event === "card" && e.data.kind === "confirm")?.data;
    expect(card?.actions?.[0]).toMatchObject({ tool: "context_update", nest_id: juniper });
    const before = (await jsonRequest(app, "GET", `/nests/${juniper}/nodes/${encodeURIComponent(noticeId)}`, undefined, admin.apiKey)).data;
    expect(JSON.stringify(before)).not.toContain("Send it by email.");
  });

  it("SM-4 (denied): Dana's scripted read of Fernhill is refused and shows nothing of it", async () => {
    const message = "SM-4 what does Fernhill charge";
    await post("/hootie/script", admin, {
      message,
      rounds: [
        { calls: [{ name: "call_tool", input: { tool: "context_get", arguments: { nest: fernhill, id: secretId } } }, { name: "context_search", input: { query: "FERNSECRET" } }] },
        { text: "I was shown: {{tool_results}}" },
      ],
    });
    const ev = await ask(dana, message);
    const all = JSON.stringify(ev);
    expect(answer(ev)).toContain("I was shown:");
    expect(all).not.toContain("FERNSECRET");
    expect(all).not.toContain("Fernhill Pricing");
    expect(all).not.toContain(secretId);
  });

  it("SM-5: a message with no script gets one plain answer", async () => {
    expect(answer(await ask(dana, "SM-5 nobody scripted this"))).toContain(UNSCRIPTED_ANSWER);
  });
});
