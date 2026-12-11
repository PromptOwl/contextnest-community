/**
 * PO-1624 — Slack linking gives nest access only as the owner chooses
 * (decided by Misha 2026-12-04).
 *
 * A Slack account link from a card used to make the person a reader of the
 * card's nest with no owner action (PO-1576). Now the nest setting
 * `slack_link_access` decides: ask_owner (default for new nests) files an
 * access request; automatic is the old behaviour; off grants nothing. A
 * sealed personal nest or a channel's own nest never grants, in any mode.
 *
 * Seed (ticket): nest Fernhill. Priya owner, Ada admin, Alex editor (+
 * reviewer), Dana editor, Vic viewer, Sal no access.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomUUID } from "crypto";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";
import { createFakeConnector, profile, type FakeConnector } from "./surfaces-fake-connector.js";

type User = { apiKey: string; userId: string; email: string };
let env: ReturnType<typeof setupTestEnv>;
let app: any;
let priya: User;
let ada: User;
let alex: User;
let dana: User;
let vic: User;
let root: User;
let fake: FakeConnector;
let installId: string;
let fernhill: string;
let I: typeof import("../src/surfaces/services/identity-service.js");
let DB: typeof import("../src/db/client.js");

const MCP_HEADERS = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };
async function mcp(nestId: string, name: string, args: Record<string, unknown>, key: string) {
  const res = await app.request(`/nests/${nestId}/mcp`, {
    method: "POST",
    headers: { ...MCP_HEADERS, Authorization: `Bearer ${key}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const ct = res.headers.get("content-type") || "";
  if (ct.includes("application/json")) return res.json();
  const text = await res.text();
  const line = text.split("\n").find((l: string) => l.startsWith("data: "));
  return line ? JSON.parse(line.slice("data: ".length)) : { raw: text };
}

/** A verified Community person with a unique email, linkable from Slack. */
async function person(name: string): Promise<{ userId: string; email: string }> {
  const userId = randomUUID();
  const email = `${name.toLowerCase().replace(/[^a-z]/g, "")}-${userId.slice(0, 8)}@fernhill.test`;
  await DB.getDb().run("INSERT INTO users (id, email, name, password_hash, email_verified_at) VALUES (?, ?, ?, 'x', ?)", [
    userId, email, name, new Date().toISOString(),
  ]);
  return { userId, email };
}

/** Link a Slack user from a card in `nestId`; returns the redeem result. */
async function linkFrom(nestId: string, who: { userId: string; email: string }) {
  const surfaceUserId = `U_${randomUUID().slice(0, 8)}`;
  fake.profiles.set(surfaceUserId, profile(surfaceUserId, { email: who.email, email_confirmed: true }));
  const tok = await I.issueLinkToken({ installId, surfaceUserId, nestId });
  return I.redeemLinkToken({ token: tok, userId: who.userId });
}

async function collabRow(nestId: string, userId: string) {
  return (await DB.getDb().get("SELECT permission FROM nest_collaborators WHERE nest_id = ? AND user_id = ?", [nestId, userId])) as
    | { permission: string }
    | undefined;
}
async function requests(nestId: string, userId: string) {
  return (await DB.getDb().all("SELECT * FROM access_requests WHERE nest_id = ? AND requester_id = ?", [nestId, userId])) as any[];
}
async function setMode(nestId: string, mode: string, key = priya.apiKey) {
  return jsonRequest(app, "PATCH", `/nests/${nestId}/settings`, { slack_link_access: mode }, key);
}
async function newNest(name: string) {
  return (await jsonRequest(app, "POST", "/nests", { name }, priya.apiKey)).data.nest.id as string;
}

beforeAll(async () => {
  process.env.FEATURE_WORKFLOW_PLANE = "true";
  process.env.FEATURE_METACOGNITION = "true";
  process.env.FEATURE_SURFACES = "true";
  env = setupTestEnv();
  app = await createTestApp("key", { superAdmins: ["root@fernhill.test"] });
  priya = await registerUser(app, "priya@fernhill.test", "Priya");
  ada = await registerUser(app, "ada@fernhill.test", "Ada");
  alex = await registerUser(app, "alex@fernhill.test", "Alex");
  await resetAuthRateLimit();
  dana = await registerUser(app, "dana@fernhill.test", "Dana");
  vic = await registerUser(app, "vic@fernhill.test", "Vic");
  root = await registerUser(app, "root@fernhill.test", "Root");
  await resetAuthRateLimit();
  I = await import("../src/surfaces/services/identity-service.js");
  DB = await import("../src/db/client.js");
  const registry = await import("../src/surfaces/registry.js");
  const installs = await import("../src/surfaces/services/install-store.js");
  fake = createFakeConnector("slack");
  registry.registerConnector(fake);
  fernhill = await newNest("Fernhill");
  for (const [u, permission] of [[ada, "admin"], [alex, "write"], [dana, "write"], [vic, "read"]] as const) {
    const r = await jsonRequest(app, "POST", `/nests/${fernhill}/collaborators`, { email: u.email, permission }, priya.apiKey);
    expect(r.status, `${u.email} ${JSON.stringify(r.data)}`).toBeLessThan(300);
  }
  installId = (
    await installs.createInstall({
      surface: "slack",
      mode: "manifest",
      tenantKey: "T1",
      teamId: "T1",
      botUserId: "B_OURS",
      homeNestId: fernhill,
      installedByUserId: priya.userId,
      status: "active",
    })
  ).id;
});

afterAll(async () => {
  delete process.env.FEATURE_WORKFLOW_PLANE;
  delete process.env.FEATURE_METACOGNITION;
  delete process.env.FEATURE_SURFACES;
  await env.cleanup();
});

describe("PO-1624 slack_link_access: what a Slack link does to nest access", () => {
  it("EX-11 (new nest): a new nest defaults to ask_owner and every member can read the value", async () => {
    const r = await jsonRequest(app, "GET", `/nests/${fernhill}/settings`, undefined, vic.apiKey);
    expect(r.status).toBe(200);
    expect(r.data.slack_link_access).toBe("ask_owner");
  });

  it("EX-1: ask_owner — Sal links from a Fernhill card: no access, one pending nest/read request, Priya is told, the page says the owners were asked", async () => {
    const sal = await person("Sal");
    const r = await linkFrom(fernhill, sal);
    expect(r.ok).toBe(true);
    expect(r.ok && r.message).toMatch(/asked the owners/i);
    expect(await collabRow(fernhill, sal.userId)).toBeUndefined();
    const reqs = await requests(fernhill, sal.userId);
    expect(reqs).toHaveLength(1);
    expect(reqs[0]).toMatchObject({ target_type: "nest", target_id: fernhill, level: "read", status: "pending" });
    const inbox = (await DB.getDb().all(
      "SELECT user_email FROM notifications WHERE kind = 'access_requested' AND subject_id = ?",
      [reqs[0].id],
    )) as Array<{ user_email: string }>;
    const to = inbox.map((n) => n.user_email.toLowerCase());
    expect(to).toContain(priya.email);
    expect(to).toContain(ada.email);
    expect(to).not.toContain(alex.email);
    // Sal still cannot open the nest.
    const nest = await DB.getDb().get("SELECT 1 AS x FROM nest_collaborators WHERE nest_id = ? AND user_id = ?", [fernhill, sal.userId]);
    expect(nest).toBeUndefined();
  });

  it("EX-2: Priya approves the request → Sal is a read collaborator", async () => {
    const sal = await person("Sal Two");
    await linkFrom(fernhill, sal);
    const [req] = await requests(fernhill, sal.userId);
    const ok = await jsonRequest(app, "POST", `/nests/${fernhill}/access-requests/${req.id}/approve`, {}, priya.apiKey);
    expect(ok.status).toBe(200);
    expect((await collabRow(fernhill, sal.userId))?.permission).toBe("read");
  });

  it("EX-5: a second link with a request already pending files no second request and no second inbox row", async () => {
    const sal = await person("Sal Three");
    await linkFrom(fernhill, sal);
    const before = (await DB.getDb().get("SELECT COUNT(*) AS n FROM notifications WHERE kind = 'access_requested'")) as { n: number };
    // A second Slack account (another workspace user) for the same person.
    await DB.getDb().run("UPDATE surface_identity_links SET status = 'revoked' WHERE community_user_id = ?", [sal.userId]);
    const again = await linkFrom(fernhill, sal);
    expect(again.ok).toBe(true);
    expect(await requests(fernhill, sal.userId)).toHaveLength(1);
    const after = (await DB.getDb().get("SELECT COUNT(*) AS n FROM notifications WHERE kind = 'access_requested'")) as { n: number };
    expect(Number(after.n)).toBe(Number(before.n));
  });

  it("EX-3: automatic — Sal is a read collaborator at once, no request", async () => {
    const nest = await newNest("Fernhill Auto");
    expect((await setMode(nest, "automatic")).data.slack_link_access).toBe("automatic");
    const sal = await person("Sal Auto");
    const r = await linkFrom(nest, sal);
    expect(r.ok).toBe(true);
    expect((await collabRow(nest, sal.userId))?.permission).toBe("read");
    expect(await requests(nest, sal.userId)).toHaveLength(0);
  });

  it("EX-4: off — the account links, Sal gets no access and no request, and is told to ask an owner", async () => {
    const nest = await newNest("Fernhill Off");
    await setMode(nest, "off");
    const sal = await person("Sal Off");
    const r = await linkFrom(nest, sal);
    expect(r.ok).toBe(true);
    expect(r.ok && r.message).toMatch(/ask an owner/i);
    expect(await collabRow(nest, sal.userId)).toBeUndefined();
    expect(await requests(nest, sal.userId)).toHaveLength(0);
  });

  it("EX-6: a sealed personal nest set to automatic never grants and never asks", async () => {
    const nest = await newNest("Priya private");
    await setMode(nest, "automatic");
    await DB.getDb().run(
      "INSERT INTO surface_personal_nests (install_id, community_user_id, nest_id, sealed, created_at) VALUES (?, ?, ?, 1, ?)",
      [installId, priya.userId, nest, new Date().toISOString()],
    );
    const sal = await person("Sal Sealed");
    const r = await linkFrom(nest, sal);
    // Review of #692: no "ask an owner" for a sealed DM nest; the plain pre-PO-1624 message.
    expect(r.ok && r.message).toBe(I.CLICK_AGAIN);
    expect(await collabRow(nest, sal.userId)).toBeUndefined();
    expect(await requests(nest, sal.userId)).toHaveLength(0);
  });

  it("EX-6: a channel's own nest (container nest, PO-1555) set to automatic never grants and never asks", async () => {
    const nest = await newNest("Leads channel nest");
    await setMode(nest, "automatic");
    // Same shape as PO-1555's migration 107; a no-op once that table exists.
    await DB.getDb().exec(`CREATE TABLE IF NOT EXISTS container_nests (
      nest_id TEXT PRIMARY KEY, parent_nest_id TEXT NOT NULL, container_id TEXT NOT NULL, kind TEXT NOT NULL,
      created_by TEXT NOT NULL, created_at TEXT NOT NULL, sync_pending INTEGER NOT NULL DEFAULT 0, sync_error TEXT, synced_at TEXT,
      UNIQUE (parent_nest_id, container_id))`);
    await DB.getDb().run(
      "INSERT INTO container_nests (nest_id, parent_nest_id, container_id, kind, created_by, created_at) VALUES (?, ?, ?, 'channel', ?, ?)",
      [nest, fernhill, "nodes/channels/leads", priya.userId, new Date().toISOString()],
    );
    const sal = await person("Sal Container");
    await linkFrom(nest, sal);
    expect(await collabRow(nest, sal.userId)).toBeUndefined();
    expect(await requests(nest, sal.userId)).toHaveLength(0);
  });

  // Rollup 4 (PO-1779), review findings 3 and 5 on #692.
  it("after a denial, a re-link files nothing new, says to ask an owner, and the link still stands", async () => {
    const sal = await person("Sal Denied");
    await linkFrom(fernhill, sal);
    const [req] = await requests(fernhill, sal.userId);
    const no = await jsonRequest(app, "POST", `/nests/${fernhill}/access-requests/${req.id}/deny`, {}, priya.apiKey);
    expect(no.status, JSON.stringify(no.data)).toBe(200);
    await DB.getDb().run("UPDATE surface_identity_links SET status = 'revoked' WHERE community_user_id = ?", [sal.userId]);
    const again = await linkFrom(fernhill, sal);
    expect(again.ok).toBe(true);
    expect(again.ok && again.message).toMatch(/ask an owner/i);
    expect((await requests(fernhill, sal.userId)).filter((r: any) => r.status === "pending")).toHaveLength(0);
    expect(await collabRow(fernhill, sal.userId)).toBeUndefined();
  });

  it("the access-request route ignores a viaSurfaceLink key in the body: a nest the caller cannot see stays a 404", async () => {
    const hidden = await newNest("Fernhill Hidden");
    await resetAuthRateLimit();
    const outsider = await registerUser(app, `outsider-${randomUUID().slice(0, 6)}@else.test`, "Out");
    const r = await jsonRequest(app, "POST", `/nests/${hidden}/access-requests`, { target_type: "nest", level: "read", viaSurfaceLink: true, via_surface_link: true }, outsider.apiKey);
    const control = await jsonRequest(app, "POST", `/nests/${randomUUID()}/access-requests`, { target_type: "nest", level: "read" }, outsider.apiKey);
    expect(r.status).toBe(404);
    expect(r.status).toBe(control.status);
    expect(await requests(hidden, outsider.userId)).toHaveLength(0);
  });

  it("EX-10: Vic, already a viewer, links in any mode → nothing changes, no request", async () => {
    const vicP = await person("Vic Linked");
    await jsonRequest(app, "POST", `/nests/${fernhill}/collaborators`, { email: vicP.email, permission: "read" }, priya.apiKey);
    await linkFrom(fernhill, vicP);
    expect((await collabRow(fernhill, vicP.userId))?.permission).toBe("read");
    expect(await requests(fernhill, vicP.userId)).toHaveLength(0);
  });

  it("EX-7: Priya, Ada (admin) and the server license-admin set the value over REST", async () => {
    expect((await setMode(fernhill, "off", priya.apiKey)).data.slack_link_access).toBe("off");
    expect((await setMode(fernhill, "automatic", ada.apiKey)).data.slack_link_access).toBe("automatic");
    expect((await setMode(fernhill, "ask_owner", root.apiKey)).data.slack_link_access).toBe("ask_owner");
  });

  it("EX-8: Alex, Dana and Vic get 403 over REST and the value does not change; Sal (no access) is refused too", async () => {
    const sal = await registerUser(app, "sal@fernhill.test", "Sal");
    await resetAuthRateLimit();
    for (const u of [alex, dana, vic, sal]) {
      const r = await setMode(fernhill, "automatic", u.apiKey);
      expect([403, 404], u.email).toContain(r.status);
    }
    expect((await jsonRequest(app, "GET", `/nests/${fernhill}/settings`, undefined, sal.apiKey)).status).toBe(404);
    expect((await jsonRequest(app, "GET", `/nests/${fernhill}/settings`, undefined, priya.apiKey)).data.slack_link_access).toBe("ask_owner");
  });

  it("EX-9: an unknown value is a 400 and nothing changes", async () => {
    const r = await setMode(fernhill, "maybe");
    expect(r.status).toBe(400);
    expect((await jsonRequest(app, "GET", `/nests/${fernhill}/settings`, undefined, priya.apiKey)).data.slack_link_access).toBe("ask_owner");
  });

  it("EX-7/EX-8 over MCP: owner reads and sets it; an editor is refused", async () => {
    const got = await mcp(fernhill, "context_surfaces_link_access_get", {}, priya.apiKey);
    expect(got.result?.isError).toBeFalsy();
    expect(JSON.stringify(got.result)).toContain("ask_owner");
    const set = await mcp(fernhill, "context_surfaces_link_access_update", { slack_link_access: "off" }, priya.apiKey);
    expect(set.result?.isError).toBeFalsy();
    expect((await jsonRequest(app, "GET", `/nests/${fernhill}/settings`, undefined, priya.apiKey)).data.slack_link_access).toBe("off");
    const bad = await mcp(fernhill, "context_surfaces_link_access_update", { slack_link_access: "maybe" }, priya.apiKey);
    expect(bad.result?.isError || bad.error).toBeTruthy();
    const denied = await mcp(fernhill, "context_surfaces_link_access_update", { slack_link_access: "automatic" }, alex.apiKey);
    expect(denied.result?.isError || denied.error).toBeTruthy();
    expect((await jsonRequest(app, "GET", `/nests/${fernhill}/settings`, undefined, priya.apiKey)).data.slack_link_access).toBe("off");
    await setMode(fernhill, "ask_owner");
  });
});

describe("PO-1624 EX-11: the migration keeps automatic for nests already bound to Slack", () => {
  it("backfill: a bound nest becomes automatic, an unbound one stays ask_owner, a removed binding does not count", async () => {
    const { SLACK_LINK_ACCESS_BACKFILL } = await import("../src/db/migrations.js");
    const bound = await newNest("Bound before upgrade");
    const removed = await newNest("Removed binding");
    const plain = await newNest("Never bound");
    const bind = async (nestId: string, status: string) => {
      const cols = (await DB.getDb().all("PRAGMA table_info(surface_bindings)")) as Array<{ name: string; notnull: number; dflt_value: unknown }>;
      const vals: Record<string, unknown> = { id: randomUUID(), install_id: installId, nest_id: nestId, conversation_id: `C_${randomUUID().slice(0, 6)}`, status };
      const names: string[] = [];
      const args: unknown[] = [];
      for (const c of cols) {
        if (c.name in vals) {
          names.push(c.name);
          args.push(vals[c.name]);
        } else if (c.notnull && c.dflt_value === null) {
          names.push(c.name);
          args.push(/_at$/.test(c.name) ? new Date().toISOString() : c.name === "conversation_kind" ? "public_channel" : "x");
        }
      }
      await DB.getDb().run(`INSERT INTO surface_bindings (${names.join(",")}) VALUES (${names.map(() => "?").join(",")})`, args as any);
    };
    await bind(bound, "active");
    await bind(removed, "removed");
    await DB.getDb().exec(SLACK_LINK_ACCESS_BACKFILL);
    const mode = async (id: string) => ((await DB.getDb().get("SELECT slack_link_access AS m FROM nests WHERE id = ?", [id])) as { m: string }).m;
    expect(await mode(bound)).toBe("automatic");
    expect(await mode(removed)).toBe("ask_owner");
    expect(await mode(plain)).toBe("ask_owner");
  });
});
