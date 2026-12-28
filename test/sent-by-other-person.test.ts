/**
 * PO-1540: a browser page says whose request it sends (`X-CN-Sent-By`, a user
 * id), because the session cookie can become another person's in another
 * window. The header can only refuse. It signs nobody in, and a request
 * without it is as before.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestApp, jsonRequest, registerUser, setupTestEnv } from "./helpers.js";

type User = Awaited<ReturnType<typeof registerUser>>;
let env: ReturnType<typeof setupTestEnv>;
let app: any;
let olivia: User;
let ed: User;
let nestId: string;
let sessions: typeof import("../src/auth/sessions.js");
const POST = "nodes/channels/general";

beforeAll(async () => {
  env = setupTestEnv();
  process.env.TEAM_CHAT_ENABLED = "true";
  app = await createTestApp("key", { ownerEmail: "olivia@sent.test" });
  olivia = await registerUser(app, "olivia@sent.test", "Olivia");
  ed = await registerUser(app, "ed@sent.test", "Ed");
  nestId = (await jsonRequest(app, "POST", "/nests", { name: "Fernhill" }, olivia.apiKey)).data.nest.id;
  await jsonRequest(app, "POST", `/nests/${nestId}/channels`, { name: "general" }, olivia.apiKey);
  await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: "ed@sent.test", permission: "write" }, olivia.apiKey);
  sessions = await import("../src/auth/sessions.js");
});
afterAll(() => {
  delete process.env.TEAM_CHAT_ENABLED;
  env.cleanup();
});

const idOf = async (cookie: string) => (await (await app.request("/auth/admin-status", { headers: { Cookie: cookie } })).json()).me.id as string;
/** A session as every way of signing in makes it: password, PromptOwl, SSO. */
const session = async (userId: string) => `cnst_session=${await sessions.createSession(userId)}`;
const post = (headers: Record<string, string>, to = app) =>
  to.request(`/nests/${nestId}/nodes/${encodeURIComponent(POST)}/annotations`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify({ body: "Lunch?" }),
  });

describe("PO-1540 whose message it is", () => {
  it("a session that is the writer's posts, with the header and without", async () => {
    const cookie = await session(olivia.userId);
    expect(await idOf(cookie), "the page learns its own id").toBe(olivia.userId);
    expect((await post({ Cookie: cookie, "X-CN-Sent-By": olivia.userId })).status).toBe(201);
    expect((await post({ Cookie: cookie })).status).toBe(201);
  });

  it.each([["the first writer's id", () => olivia.userId], ["nobody's id", () => "no-such-user"], ["an empty value", () => ""], ["an email", () => "ed@sent.test"]])(
    "Ed's session with %s is refused, nothing is written, and the answer names nobody",
    async (_what, value) => {
      const count = async () => (await jsonRequest(app, "GET", `/nests/${nestId}/channels/general`, undefined, olivia.apiKey)).data.pagination.total;
      const before = await count();
      const res = await post({ Cookie: await session(ed.userId), "X-CN-Sent-By": value() });
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({ error: "Somebody else is signed in now.", code: "other_person" });
      expect(await count()).toBe(before);
    },
  );

  it("the header signs nobody in: without a credential it is 401", async () => {
    expect((await post({ "X-CN-Sent-By": olivia.userId })).status).toBe(401);
  });

  it("an API key is not checked: a program picks its key for each request, no other window changes it", async () => {
    expect((await post({ Authorization: `Bearer ${ed.apiKey}`, "X-CN-Sent-By": olivia.userId })).status).toBe(201);
    // With both, the cookie counts, as always.
    expect((await post({ Authorization: `Bearer ${olivia.apiKey}`, Cookie: await session(ed.userId), "X-CN-Sent-By": olivia.userId })).status).toBe(409);
  });

  it("a person who was removed has no session: 401, not somebody else", async () => {
    const gone = await registerUser(app, "gone@sent.test", "Gone");
    const cookie = await session(gone.userId);
    expect((await jsonRequest(app, "DELETE", `/auth/users/${gone.userId}`, undefined, olivia.apiKey)).status).toBe(200);
    expect((await post({ Cookie: cookie, "X-CN-Sent-By": gone.userId })).status).toBe(401);
  });
});

describe("PO-1540 open mode, without accounts", () => {
  it("posts without the header; a message that has a writer is not posted without a name", async () => {
    const openEnv = setupTestEnv();
    process.env.TEAM_CHAT_ENABLED = "true";
    const open = await createTestApp("open");
    const nest = (await jsonRequest(open, "POST", "/nests", { name: "Open" })).data.nest.id;
    const list = (headers = {}) => open.request(`/nests/${nest}`, { headers });
    expect((await list()).status).toBe(200);
    expect((await list({ "X-CN-Sent-By": "u-olivia" })).status).toBe(409);
    openEnv.cleanup();
  });
});
