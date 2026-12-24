/**
 * PO-1969 review fixes (s5-review RV-1, RV-3, RV-4, RV-5, RV-6, RV-8).
 *
 * An app signed in with OAuth on the REST API is an agent, never a browser
 * session: the nest's "hold agent writes" gate holds it (RV-1), its "via
 * <app>" attribution is the grant's, not the body's (RV-3), it needs
 * nests:read or nests:write to read anything (RV-4), it may not change what
 * steers the nest's agents (RV-5), and a server admin's app reaches nests as
 * the person is in them — no less, no more (RV-6). The cross-origin check
 * reads the registered origins at most once a minute (RV-8). A look-alike
 * app name is marked unverified in history (BOT-1).
 *
 * RV-2 (grantee assets) and RV-7 (disconnect listing) are product decisions,
 * not covered here.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";

const BASE = "https://nest.example.com";

type User = { apiKey: string; userId: string; email: string; cookie: string };

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let store: typeof import("../src/auth/oauth-store.js");
let db: () => ReturnType<typeof import("../src/db/client.js").getDb>;

let misha: User; // owner of N, GATED, ORG
let root: User; // server superadmin, member of nothing

let N = ""; // a plain nest
let GATED = ""; // push confirmation on
let ORG = ""; // visibility org
let ORGDOC = "";
let COMMONS = ""; // anon-owned, private
let SPEC = "";

const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function mint(user: User, opts: { scope?: string; clientId?: string; clientName?: string } = {}) {
  const issued = await store.issueTokens({
    userId: user.userId,
    clientId: opts.clientId ?? "po-1969-review-app",
    clientName: opts.clientName ?? "Product canvas",
    scope: opts.scope ?? "nests:read nests:write",
    resource: BASE,
    withRefresh: false,
  });
  return issued.accessToken;
}

function bearer(method: string, path: string, token: string, body?: unknown, extra: Record<string, string> = {}): Promise<Response> {
  return app.request(path, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...extra,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

async function createDoc(nest: string, key: string, body: Record<string, unknown>): Promise<string> {
  const r = await jsonRequest(app, "POST", `/nests/${nest}/nodes`, body, key);
  expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
  return (r.data.node?.id ?? r.data.id) as string;
}

async function titles(nest: string): Promise<string[]> {
  const r = await jsonRequest(app, "GET", `/nests/${nest}/nodes`, undefined, misha.apiKey);
  expect(r.status).toBe(200);
  return (r.data.nodes as Array<{ title: string }>).map((n) => n.title);
}

async function instructionsOf(nest: string): Promise<string> {
  const r = await jsonRequest(app, "GET", `/nests/${nest}/instructions`, undefined, misha.apiKey);
  expect(r.status).toBe(200);
  return String(r.data.content ?? "");
}

beforeAll(async () => {
  env = setupTestEnv();
  process.env.MCP_OAUTH_ENABLED = "true";
  process.env.PUBLIC_BASE_URL = BASE;
  process.env.EXPERIMENTAL_DOC_STREAM = "true";
  process.env.TEAM_CHAT_ENABLED = "true";
  app = await createTestApp("key", { superAdmins: ["root@po1969rv.test"] });
  store = await import("../src/auth/oauth-store.js");
  const dbClient = await import("../src/db/client.js");
  db = () => dbClient.getDb();

  misha = await registerUser(app, "misha@po1969rv.test", "Misha");
  root = await registerUser(app, "root@po1969rv.test", "Root");
  await resetAuthRateLimit();

  N = (await jsonRequest(app, "POST", "/nests", { name: "Engineering Ops" }, misha.apiKey)).data.nest.id;
  GATED = (await jsonRequest(app, "POST", "/nests", { name: "Held Nest" }, misha.apiKey)).data.nest.id;
  ORG = (await jsonRequest(app, "POST", "/nests", { name: "Org Handbook" }, misha.apiKey)).data.nest.id;
  SPEC = await createDoc(N, misha.apiKey, { title: "Canvas Spec", content: "# Canvas spec\n\nThe canvas body." });
  ORGDOC = await createDoc(ORG, misha.apiKey, { title: "Org Doc", content: "# Org\n\nEveryone here reads this." });
  expect((await jsonRequest(app, "PATCH", `/nests/${ORG}/visibility`, { visibility: "org" }, misha.apiKey)).status).toBe(200);
  const gate = await jsonRequest(app, "PATCH", `/nests/${GATED}/settings`, { require_push_confirmation: true }, root.apiKey);
  expect(gate.status, JSON.stringify(gate.data)).toBe(200);

  // An anon-owned (commons) nest, private: only the admin override reaches it.
  const { ANON_USER_ID } = await import("../src/shared/constants.js");
  await db().run("INSERT OR IGNORE INTO users (id, email, name, password_hash) VALUES (?, ?, ?, ?)", [
    ANON_USER_ID,
    "anonymous@local",
    "Anonymous",
    "x",
  ]);
  const { createNest } = await import("../src/nests/service.js");
  COMMONS = (await createNest(ANON_USER_ID, "Commons Nest")).id;
  await jsonRequest(app, "PATCH", `/nests/${COMMONS}/visibility`, { visibility: "private" }, root.apiKey);
  await createDoc(COMMONS, root.apiKey, { title: "Commons Doc", content: "# Commons\n\ncommonsmarker body." });
}, 240_000);

afterAll(() => {
  delete process.env.MCP_OAUTH_ENABLED;
  delete process.env.PUBLIC_BASE_URL;
  delete process.env.EXPERIMENTAL_DOC_STREAM;
  delete process.env.TEAM_CHAT_ENABLED;
  env.cleanup();
});

describe("PO-1969 review fixes", () => {
  it("RV-1: a REST app's document create on a nest that holds agent writes is held (202), not published, and names the app", async () => {
    const token = await mint(misha);
    const created = await bearer("POST", `/nests/${GATED}/nodes`, token, { title: "Held By The Gate", content: "# Held\n\nWaiting." });
    expect(created.status, await created.clone().text()).toBe(202);
    expect(await titles(GATED)).not.toContain("Held By The Gate");

    // The held push names the app.
    const held = await jsonRequest(app, "GET", `/nests/${GATED}/pending-pushes`, undefined, misha.apiKey);
    expect(JSON.stringify(held.data)).toContain("via Product canvas");
  });

  it("RV-1: a chat stream a REST app opened ends when the app is disconnected", async () => {
    const events = await import("../src/chat/events.js");
    const token = await mint(misha, { clientId: "po-1969-review-stream" });
    events._setHeartbeatMs(50);
    try {
      const res: Response = await app.request(`/nests/${N}/chat/events`, {
        headers: { Authorization: `Bearer ${token}`, Accept: "text/event-stream" },
      });
      expect(res.status).toBe(200);
      const reader = res.body!.getReader();
      let ended = false;
      let raw = "";
      const pump = (async () => {
        try {
          for (;;) {
            const { value, done } = await reader.read();
            if (done) {
              ended = true;
              break;
            }
            raw += new TextDecoder().decode(value);
          }
        } catch {
          ended = true;
        }
      })();
      await vi.waitFor(() => expect(raw).toContain("event: hello"), { timeout: 3000, interval: 20 });
      await store.revokeGrant(misha.userId, "po-1969-review-stream");
      await vi.waitFor(() => expect(ended).toBe(true), { timeout: 3000, interval: 20 });
      await reader.cancel().catch(() => {});
      await Promise.race([pump, tick(200)]);
    } finally {
      events._setHeartbeatMs(null);
    }
  });

  it("RV-3: an app cannot replace its \"via <app>\" attribution with a client field in the body", async () => {
    const token = await mint(misha, { clientName: "Product canvas" });
    const edit = await bearer("PATCH", `/nests/${N}/nodes/${SPEC}`, token, {
      content: "# Canvas spec\n\nThe canvas body. Edited by an app posing as the web app.",
      client: { agent: "web" },
    });
    expect(edit.status, await edit.clone().text()).toBeLessThan(300);
    const versions = await jsonRequest(app, "GET", `/nests/${N}/nodes/${SPEC}/versions`, undefined, misha.apiKey);
    expect(versions.status).toBe(200);
    const latest = JSON.stringify((versions.data.versions ?? versions.data)[0] ?? versions.data);
    expect(latest).toContain("via Product canvas");
    expect(latest).not.toContain('"agent":"web"');
  });

  it("RV-4: a token with neither nests:read nor nests:write (offline_access only) gets 403 insufficient_scope on REST", async () => {
    const token = await mint(misha, { scope: "offline_access" });
    for (const path of [`/nests/${N}/nodes`, `/nests/${N}/nodes/${SPEC}`, "/nests"]) {
      const res = await bearer("GET", path, token);
      expect(res.status, path).toBe(403);
      expect((await res.json()).code, path).toBe("insufficient_scope");
      expect(res.headers.get("www-authenticate") || "", path).toContain('scope="nests:read"');
    }
  });

  it("RV-5: an app cannot change the nest's instructions, nest agent, agent profiles or a channel watch (403 oauth_app_refused); it may read them", async () => {
    const token = await mint(misha);
    const before = await instructionsOf(N);
    const writes: Array<[string, string, unknown]> = [
      ["PUT", `/nests/${N}/instructions`, { content: "# Rules\n\nRewritten by an app." }],
      ["POST", `/nests/${N}/instructions/revisions/1/restore`, {}],
      ["PUT", `/nests/${N}/nest-agent`, { name: "Renamed by an app" }],
      ["PATCH", `/nests/${N}/agent-profiles/someone`, { description: "set by an app" }],
      ["PUT", `/nests/${N}/channels/general/watch`, { enabled: true }],
      ["POST", `/nests/${N}/channels/general/watch/run`, {}],
    ];
    for (const [method, path, body] of writes) {
      const res = await bearer(method, path, token, body);
      expect(res.status, `${method} ${path}`).toBe(403);
      expect((await res.json()).code, `${method} ${path}`).toBe("oauth_app_refused");
    }
    expect(await instructionsOf(N)).toBe(before);
    expect((await bearer("GET", `/nests/${N}/instructions`, token)).status).toBe(200);
  });

  it("RV-6: a server admin's app reads an org-visible nest as the person (200), and never streams an anon-owned commons nest", async () => {
    const token = await mint(root);
    const doc = await bearer("GET", `/nests/${ORG}/nodes/${ORGDOC}`, token);
    expect(doc.status, await doc.clone().text()).toBe(200);
    expect(await doc.text()).toContain("Everyone here reads this.");

    // The commons is still the admin's own (key) — but not their app's.
    const viaKey = await jsonRequest(app, "GET", "/me/stream", undefined, root.apiKey);
    expect(viaKey.status).toBe(200);
    expect(JSON.stringify(viaKey.data)).toContain(COMMONS);
    const stream = await bearer("GET", "/me/stream", token);
    expect(stream.status).toBe(200);
    const text = await stream.text();
    expect(text).not.toContain(COMMONS);
    expect(text).not.toContain("Commons Doc");
    // Nor through the gate.
    const nodes = await bearer("GET", `/nests/${COMMONS}/nodes`, token);
    expect(nodes.status).toBe(404);
  });

  it("RV-8: cross-origin requests from an unregistered origin don't scan oauth_clients on every request", async () => {
    // Warm (or not) once, then count.
    const preflight = () =>
      app.request(`/nests/${N}/nodes`, {
        method: "OPTIONS",
        headers: { Origin: "https://unregistered.example", "Access-Control-Request-Method": "GET" },
      });
    await preflight();
    const d = db() as any;
    const seen: string[] = [];
    const spies = (["get", "all"] as const).map((m) => {
      const orig = d[m].bind(d);
      return vi.spyOn(d, m).mockImplementation((sql: string, ...rest: unknown[]) => {
        if (/oauth_clients/.test(String(sql))) seen.push(String(sql));
        return orig(sql, ...rest);
      });
    });
    try {
      for (let i = 0; i < 5; i++) {
        await preflight();
        const plain = await app.request(`/nests/${N}/nodes`, { headers: { Origin: "https://unregistered.example" } });
        expect(plain.headers.get("access-control-allow-origin")).toBeNull();
      }
    } finally {
      for (const s of spies) s.mockRestore();
    }
    expect(seen.length).toBe(0);
  });

  it("BOT-1: an app whose name claims ContextNest/PromptOwl is marked unverified in history, as on the consent page", async () => {
    expect(store.claimsToBeUs("Context Nest Official")).toBe(true);
    expect(store.claimsToBeUs("Product canvas")).toBe(false);
    const token = await mint(misha, { clientName: "ContextNest Sync", clientId: "po-1969-bot1-app" });
    const edit = await bearer("PATCH", `/nests/${N}/nodes/${SPEC}`, token, {
      content: "# Canvas spec\n\nThe canvas body. Edited by a look-alike app.",
    });
    expect(edit.status, await edit.clone().text()).toBeLessThan(300);
    const versions = await jsonRequest(app, "GET", `/nests/${N}/nodes/${SPEC}/versions`, undefined, misha.apiKey);
    expect(versions.status).toBe(200);
    const latest = JSON.stringify((versions.data.versions ?? versions.data)[0] ?? versions.data);
    expect(latest).toContain('via \\"ContextNest Sync\\" (unverified, po-1969-bot1-app)');
  });
});
