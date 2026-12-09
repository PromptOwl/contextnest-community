/**
 * PO-1762 layer 3 — the Slack app declares Sign in with Slack's user scopes
 * (PRD F1), and no install ever asks for them (F2, EX-27). The by-hand guide
 * lists them (F2; ui SlackAppCard.test.tsx), and a Slack app that isn't updated yet gets a clear
 * message on Connect Slack (F4).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";
import { randomBytes } from "crypto";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";
import { BOT_SCOPES, USER_SCOPES, buildManifest } from "../src/surfaces/adapters/slack/manifest.js";
import { CONNECT_SCOPES, connectErrorMessage } from "../src/surfaces/adapters/slack/connect.js";
import { SLACK_USER_SCOPES } from "../ui/src/lib/control-room-setup.js";

const BASE = "https://nest.manifest.test";
const HOSTED = {
  SURFACES_SLACK_HOSTED_CLIENT_ID: "hosted-cid",
  SURFACES_SLACK_HOSTED_CLIENT_SECRET: "hosted-cs",
  SURFACES_SLACK_HOSTED_SIGNING_SECRET: "hosted-sig",
};
const realFetch = globalThis.fetch;
let env: ReturnType<typeof setupTestEnv>;
let app: any;
let root: { apiKey: string; userId: string; email: string };
let N: string;

async function login(email: string): Promise<string> {
  await resetAuthRateLimit();
  const r = await app.request("/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password: "testpass" }) });
  return (r.headers.get("set-cookie") || "").split(";")[0];
}

beforeAll(async () => {
  process.env.FEATURE_WORKFLOW_PLANE = "true";
  process.env.FEATURE_METACOGNITION = "true";
  process.env.FEATURE_SURFACES = "true";
  process.env.SURFACES_BUFFER_KEY = randomBytes(32).toString("base64");
  process.env.PUBLIC_BASE_URL = BASE;
  Object.assign(process.env, HOSTED);
  // Saving keys checks them with oauth.v2.access; a dummy code answers invalid_code (the keys are good).
  vi.stubGlobal("fetch", async (url: any) => {
    if (String(url) === "https://slack.com/api/oauth.v2.access") return new Response(JSON.stringify({ ok: false, error: "invalid_code" }), { headers: { "content-type": "application/json" } });
    throw new Error(`network guard: ${String(url)}`);
  });
  env = setupTestEnv();
  app = await createTestApp("key", { superAdmins: ["root@manifest.test"] });
  root = await registerUser(app, "root@manifest.test", "Root");
  N = (await jsonRequest(app, "POST", "/nests", { name: "Atlas" }, root.apiKey)).data.nest.id;
});

afterAll(async () => {
  vi.unstubAllGlobals();
  globalThis.fetch = realFetch;
  for (const k of ["FEATURE_WORKFLOW_PLANE", "FEATURE_METACOGNITION", "FEATURE_SURFACES", "SURFACES_BUFFER_KEY", "PUBLIC_BASE_URL", ...Object.keys(HOSTED)]) delete process.env[k];
  await env?.cleanup();
});

describe("F1: the manifest declares Sign in with Slack's user scopes", () => {
  it("user scopes are exactly openid, email and profile; the bot scopes do not change", () => {
    const m = buildManifest({ baseUrl: BASE, installId: "hosted" }) as any;
    expect(m.oauth_config.scopes.user).toEqual(["openid", "email", "profile"]);
    expect(m.oauth_config.scopes.bot).toEqual([...BOT_SCOPES]);
    expect(USER_SCOPES).toEqual(["openid", "email", "profile"]);
  });

  it("Connect Slack asks for exactly the declared user scopes", () => {
    expect(CONNECT_SCOPES.split(" ")).toEqual([...USER_SCOPES]);
  });

  it("the customer-owned app's manifest in docs has the same scopes", () => {
    const doc = JSON.parse(readFileSync(join(__dirname, "..", "docs", "surfaces", "slack-app-manifest.json"), "utf8"));
    expect([...doc.oauth_config.scopes.bot].sort()).toEqual([...BOT_SCOPES].sort());
    expect(doc.oauth_config.scopes.user).toEqual([...USER_SCOPES]);
  });

  it("the hosted guide in Server settings lists the same user scopes", () => {
    expect(SLACK_USER_SCOPES).toEqual(USER_SCOPES);
  });
});

describe("EX-27: an install never asks for the user scopes", () => {
  it("Open Slack to approve (manifest install) names the bot scopes only, with no user_scope", async () => {
    const created = await jsonRequest(app, "POST", "/surfaces/slack/installs", { home_nest_id: N }, root.apiKey);
    const id = created.data.install_id;
    expect((await jsonRequest(app, "PUT", `/surfaces/slack/installs/${id}/credentials`, { client_id: "cid.1", client_secret: "cs", signing_secret: "sig" }, root.apiKey)).status).toBe(200);
    const r = await app.request(`/surfaces/slack/installs/${id}/oauth/start`, { headers: { Cookie: await login(root.email) } });
    expect(r.status).toBe(302);
    const u = new URL(r.headers.get("location")!);
    expect(`${u.origin}${u.pathname}`).toBe("https://slack.com/oauth/v2/authorize");
    expect(u.searchParams.get("scope")!.split(",")).toEqual([...BOT_SCOPES]);
    expect(u.searchParams.has("user_scope")).toBe(false);
    for (const s of USER_SCOPES) expect(u.searchParams.get("scope")!.split(",")).not.toContain(s);
  });

  it("Open Slack to approve (the server's own app) names the bot scopes only, with no user_scope", async () => {
    const r = await app.request(`/surfaces/slack/hosted/oauth/start?home_nest_id=${N}`, { headers: { Cookie: await login(root.email) } });
    expect(r.status).toBe(302);
    const u = new URL(r.headers.get("location")!);
    expect(u.searchParams.get("scope")!.split(",")).toEqual([...BOT_SCOPES]);
    expect(u.searchParams.has("user_scope")).toBe(false);
  });
});

describe("F4: a Slack app that isn't updated yet", () => {
  it("a scope error on Connect Slack tells the person to ask the administrator to update the app", async () => {
    expect(connectErrorMessage("invalid_scope")).toMatch(/Ask your administrator to update the Slack app \(Control room → Setup\)/);
    const r = await app.request("/surfaces/slack/oauth/callback/connect?error=invalid_scope&state=x", { headers: { Cookie: await login(root.email), Accept: "application/json" } });
    expect(r.status).toBe(400);
    expect((await r.json()).message).toMatch(/Ask your administrator to update the Slack app/);
  });

  it("a non-distributed app used in another workspace says to sign in to the connected workspace", async () => {
    expect(connectErrorMessage("invalid_team_for_non_distributed_app")).toMatch(/workspace your team connected/);
    // Any other code: the generic message names it and says how to try again.
    expect(connectErrorMessage("server_error")).toMatch(/^Slack returned an error: server_error\..*click Connect Slack on your Account page\.$/);
    const r = await app.request("/surfaces/slack/oauth/callback/connect?error=invalid_team_for_non_distributed_app&state=x", { headers: { Cookie: await login(root.email), Accept: "application/json" } });
    expect(r.status).toBe(400);
    expect((await r.json()).message).toMatch(/workspace your team connected/);
  });
});
