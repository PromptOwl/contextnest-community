/**
 * PO-1050: the Teams adapter passes the Surfaces connector contract (AC-CON-01),
 * against the in-process fake Teams (test/teams-fake.ts). No real Microsoft call.
 *
 * Interface the implementation must export (kept minimal):
 *
 *   // src/surfaces/adapters/teams/connector.ts
 *   export function createTeamsConnector(): SurfaceConnector;   // surface === "teams"
 *
 *   - verify(request): a request to `/surfaces/teams/<installId>/messages` carrying a Bot
 *     Framework JWT (Authorization: Bearer) that checks out against the JWKS → {ok, install_id};
 *     anything else → {ok:false, status >= 400}.
 *   - normalize(activity): a Teams channel `message` activity → SurfaceMessage[] (surface "teams",
 *     workspace = tenant id, conversation = channel id without ";messageid=…").
 *   - members(install, channelId): the team roster for a standard channel, kind "teams_standard".
 *   - postProposal/updateProposal: Bot Connector activities with an Adaptive Card attachment.
 *
 * Setup goes through the REST routes the listen suite also uses:
 *   POST /surfaces/teams/installs {home_nest_id}                         → 201 {install_id}
 *   PUT  /surfaces/teams/installs/:id/credentials {app_id, app_password, tenant_id}
 *   POST /surfaces/teams/installs/:id/claim                              → 201 {code}
 *   the admin sends the code to the bot in a 1:1 → the install is active for the tenant.
 */
import { beforeAll, afterAll, describe, it, expect, vi } from "vitest";
import { randomBytes } from "crypto";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";
import { describeConnectorConformance, type ConformanceFixture } from "./surfaces-conformance.js";
import {
  APP_ID,
  APP_PASSWORD,
  TENANT,
  SERVICE_URL,
  createTeamsFake,
  channelMessage,
  installationUpdate,
  personalMessage,
  postActivity,
  messagesPath,
  type TeamsTeam,
} from "./teams-fake.js";

const BASE = "https://nest.surf.test";
const fake = createTeamsFake();
const realFetch = globalThis.fetch;
let env: ReturnType<typeof setupTestEnv>;
let app: any;
let installId = "";
let nestId = "";
const PRICING = "19:pricing-conf@thread.tacv2";
const team: TeamsTeam = {
  id: "19:ops-conf@thread.tacv2",
  aadGroupId: "g-ops-conf",
  name: "Operations",
  roster: ["aad-root", "aad-priya", "aad-alex"],
  channels: [
    { id: "19:ops-conf@thread.tacv2", name: "General", membershipType: "standard" },
    { id: PRICING, name: "Pricing", membershipType: "standard" },
  ],
};

beforeAll(async () => {
  process.env.FEATURE_WORKFLOW_PLANE = "true";
  process.env.FEATURE_METACOGNITION = "true";
  process.env.FEATURE_SURFACES = "true";
  process.env.FEATURE_SURFACES_TEAMS = "true";
  process.env.SURFACES_BUFFER_KEY = randomBytes(32).toString("base64");
  process.env.PUBLIC_BASE_URL = BASE;
  vi.stubGlobal("fetch", fake.fetch);
  for (const [aad, name, email] of [
    ["aad-root", "Root", "root@surf.test"],
    ["aad-priya", "Priya", "priya@surf.test"],
    ["aad-alex", "Alex", "alex@surf.test"],
  ]) fake.people.set(aad, { id: `29:${aad}`, aadObjectId: aad, name, email });
  fake.teams.set(team.id, team);

  env = setupTestEnv();
  app = await createTestApp("key", { superAdmins: ["root@surf.test"] });
  const root = await registerUser(app, "root@surf.test", "Root");
  await resetAuthRateLimit();
  const priya = await registerUser(app, "priya@surf.test", "Priya");
  nestId = (await jsonRequest(app, "POST", "/nests", { name: "Atlas" }, priya.apiKey)).data.nest.id;

  const created = await jsonRequest(app, "POST", "/surfaces/teams/installs", { home_nest_id: nestId }, root.apiKey);
  expect(created.status, JSON.stringify(created.data)).toBe(201);
  installId = created.data.install_id;
  const cred = await jsonRequest(app, "PUT", `/surfaces/teams/installs/${installId}/credentials`, { app_id: APP_ID, app_password: APP_PASSWORD, tenant_id: TENANT }, root.apiKey);
  expect(cred.status).toBe(200);
  const claim = await jsonRequest(app, "POST", `/surfaces/teams/installs/${installId}/claim`, {}, root.apiKey);
  expect(claim.status).toBe(201);
  expect((await postActivity(app, fake, installId, personalMessage(fake.person("aad-root"), String(claim.data.code)))).status).toBe(200);
  expect((await postActivity(app, fake, installId, installationUpdate(team, "add", fake.person("aad-root")))).status).toBe(200);
});

afterAll(async () => {
  vi.unstubAllGlobals();
  globalThis.fetch = realFetch;
  for (const k of ["FEATURE_WORKFLOW_PLANE", "FEATURE_METACOGNITION", "FEATURE_SURFACES", "FEATURE_SURFACES_TEAMS", "SURFACES_BUFFER_KEY", "PUBLIC_BASE_URL"]) delete process.env[k];
  await env?.cleanup();
});

async function teamsFixture(): Promise<ConformanceFixture> {
  const { createTeamsConnector } = await import("../src/surfaces/adapters/teams/connector.js");
  const { getDb } = await import("../src/db/client.js");
  const row = (await getDb().get("SELECT * FROM surface_installs WHERE id = ?", [installId])) as any;
  const msg = channelMessage({ team, channelId: PRICING }, fake.person("aad-priya"), "We move to annual billing on 1 March");
  const request = (token: string | null) =>
    new Request(`${BASE}${messagesPath(installId)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(msg),
    });
  return {
    connector: createTeamsConnector(),
    install: {
      id: installId,
      surface: "teams",
      tenant_key: row?.tenant_key ?? TENANT,
      team_id: row?.team_id ?? null,
      enterprise_id: null,
      bot_user_id: row?.bot_user_id ?? null,
    },
    goodRequest: () => request(fake.jwt({ serviceurl: SERVICE_URL })),
    badRequest: () => request(fake.jwt({ aud: "someone-else" })),
    messageEvent: msg,
    conversationId: PRICING,
    binding: { id: "binding-conformance", install_id: installId, conversation_id: PRICING, nest_id: nestId },
    view: {
      proposal_id: "proposal-conformance-1",
      kind: "single",
      title: "Annual billing from 1 March",
      summary: "The team moves to annual billing on 1 March.",
      folder: "inbox/",
      nest_name: "Atlas",
      draft_url: `${BASE}/surfaces/drafts/x`,
      thread_ref: null,
    },
    surfaceUserId: "aad-alex",
  };
}

describeConnectorConformance("teams", teamsFixture);

describe("teams connector specifics", () => {
  it("AC-CON-01 (teams): normalize maps a channel message to the channel and tenant; members are a teams_standard roster", async () => {
    const f = await teamsFixture();
    const out = f.connector.normalize(f.messageEvent) as any[];
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ surface: "teams", workspace: TENANT, conversation: PRICING, kind: "message", text: "We move to annual billing on 1 March" });
    expect(out[0].author.id).toBe("aad-priya");
    const m = await f.connector.members(f.install, PRICING);
    expect(m.known).toBe(true);
    if (m.known) {
      expect(m.conversation.kind).toBe("teams_standard");
      expect(m.members.map((x) => x.surface_user_id).sort()).toEqual(["aad-alex", "aad-priya", "aad-root"]);
    }
  });

  it("AC-CON-01 (teams): postProposal posts an Adaptive Card through the Bot Connector, never to another host", async () => {
    const f = await teamsFixture();
    const before = fake.posted.length;
    await f.connector.postProposal(f.binding, { ...f.view, proposal_id: "proposal-conformance-2" });
    const post = fake.posted.slice(before);
    expect(post).toHaveLength(1);
    expect(post[0].conversation.split(";")[0]).toBe(PRICING);
    expect(JSON.stringify(post[0].activity.attachments ?? [])).toContain("application/vnd.microsoft.card.adaptive");
    expect(fake.netCalls).toEqual([]);
  });
});
