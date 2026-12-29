/**
 * Free tier: an unlicensed server accepts writes while it has 10 or fewer
 * billed users (auth/free-tier.ts). Viewers never count. Past that, the license gate closes with a
 * message that says why. A valid license allows writes at any head-count.
 *
 * Every write surface asks the same writesAllowed(), so each case below is
 * checked on all of them: REST (nest-level and nest-scoped), server-level MCP,
 * per-nest MCP, and workflow runs.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomUUID } from "node:crypto";
import { setupTestEnv, createTestApp, jsonRequest, seedPeople } from "./helpers.js";
import { FREE_TIER_MAX_USERS } from "../src/auth/free-tier.js";

const MCP_HEADERS = {
  "Content-Type": "application/json",
  Accept: "application/json, text/event-stream",
};
const OVER_LIMIT = /more than 10 users and no valid PromptOwl license, so writes are disabled/;

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let nestId: string;
let runId: string;
// Read by the mocked license on every call — flip `valid` mid-suite.
const overrides: Record<string, unknown> = {};

/** POST a JSON-RPC tools/call; returns the HTTP status plus the text payload
 *  (tool result text, or the JSON-RPC error message the gate sends). */
async function mcp(path: string, name: string, args: Record<string, unknown>) {
  const res = await app.request(path, {
    method: "POST",
    headers: MCP_HEADERS,
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const ct = res.headers.get("content-type") || "";
  const body = ct.includes("application/json")
    ? await res.json()
    : JSON.parse(
        (await res.text())
          .split("\n")
          .find((l: string) => l.startsWith("data: "))!
          .slice("data: ".length),
      );
  const text = body.error
    ? String(body.error.message)
    : body.result.content.map((c: any) => c.text).join("");
  return { status: res.status as number, text };
}

let seq = 0;
/** Try one write on every surface; returns what each one said. */
async function writeEverywhere() {
  seq++;
  const restNest = await jsonRequest(app, "POST", "/nests", { name: `Nest ${seq}` });
  const restNode = await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, {
    title: `REST doc ${seq}`,
    content: "body",
  });
  const serverMcp = await mcp("/mcp", "nest_create", { name: `MCP nest ${seq}` });
  const nestMcp = await mcp(`/nests/${nestId}/mcp`, "context_create", {
    title: `MCP doc ${seq}`,
    content: "body",
  });
  const runStep = await jsonRequest(app, "POST", `/runs/${runId}/steps`, { action: "read" });
  return { restNest, restNode, serverMcp, nestMcp, runStep };
}

async function peopleCount(): Promise<number> {
  const { countBilled } = await import("../src/auth/seats.js");
  return (await countBilled()).users;
}

beforeAll(async () => {
  process.env.FEATURE_WORKFLOW_PLANE = "true";
  env = setupTestEnv();
  // Open mode: the caller is the server admin, so blocked writes carry the
  // specific reason rather than the neutral read-only line.
  app = await createTestApp("open", { licenseOverrides: overrides });
  const nest = await jsonRequest(app, "POST", "/nests", { name: "Free tier" });
  expect(nest.status).toBe(201);
  nestId = nest.data.nest?.id ?? nest.data.id;
  const agent = await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, {
    title: "Digest Agent",
    content: "# Agent\n\nSummarize the day.",
    type: "agent",
  });
  expect(agent.status).toBe(201);
  const run = await jsonRequest(app, "POST", `/nests/${nestId}/run/nodes/digest-agent`, {});
  expect(run.status).toBe(201);
  runId = run.data.run_id;
});

afterAll(() => {
  delete process.env.FEATURE_WORKFLOW_PLANE;
  env.cleanup();
});

describe("po-1807 editors count toward the Free tier", () => {
  it("po-1807 Q1 an unlicensed server with 10 or fewer seats including editors still accepts writes, and with more than 10 seats including editors it refuses them with FREE_TIER_EXCEEDED_MESSAGE", async () => {
    const { FREE_TIER_EXCEEDED_MESSAGE } = await import("../src/auth/free-tier.js");
    const { getDb } = await import("../src/db/client.js");
    const db = getDb();
    const owner = ((await db.get("SELECT user_id FROM nests WHERE id = ?", [nestId])) as { user_id: string }).user_id;
    const added: string[] = [];
    const addEditor = async () => {
      const id = randomUUID();
      added.push(id);
      await db.run("INSERT INTO users (id, email, name, password_hash) VALUES (?, ?, ?, ?)", [id, `editor-${id}@example.com`, null, "x"]);
      await db.run(
        "INSERT INTO nest_collaborators (id, nest_id, user_id, permission, granted_by) VALUES (?, ?, ?, 'write', ?)",
        [randomUUID(), nestId, id, owner],
      );
    };
    overrides.valid = false;
    try {
      // Given: no license, and editors (not owners) filling the Free tier's seats.
      const room = FREE_TIER_MAX_USERS - (await peopleCount());
      for (let i = 0; i < room; i++) await addEditor();
      expect(await peopleCount()).toBe(FREE_TIER_MAX_USERS);
      // Then: writes still work.
      const within = await writeEverywhere();
      expect(within.restNode.status).toBe(201);
      expect(within.nestMcp.status).toBe(200);
      // When: one more editor.
      await addEditor();
      // Then: every surface refuses writes, saying why.
      const w = await writeEverywhere();
      expect(w.restNest.status).toBe(503);
      expect(w.restNest.data.reason).toContain(FREE_TIER_EXCEEDED_MESSAGE);
      expect(w.restNode.status).toBe(503);
      expect(w.restNode.data.reason).toContain(FREE_TIER_EXCEEDED_MESSAGE);
      expect(w.serverMcp.text).toContain(FREE_TIER_EXCEEDED_MESSAGE);
      expect(w.nestMcp.status).toBe(503);
      expect(w.nestMcp.text).toContain(FREE_TIER_EXCEEDED_MESSAGE);
      expect(w.runStep.status).toBe(403);
      expect(w.runStep.data.error).toContain(FREE_TIER_EXCEEDED_MESSAGE);
    } finally {
      // The file's suites share one server: take the count back down.
      for (const id of added) {
        await db.run("DELETE FROM nest_collaborators WHERE user_id = ?", [id]);
        await db.run("DELETE FROM users WHERE id = ?", [id]);
      }
      delete overrides.valid;
    }
  });
});

describe("no license, 10 or fewer people", () => {
  beforeAll(async () => {
    overrides.valid = false;
    await seedPeople(FREE_TIER_MAX_USERS - (await peopleCount()), "free");
    expect(await peopleCount()).toBe(FREE_TIER_MAX_USERS);
  });

  it("allows writes on REST, MCP (server + per-nest) and workflow runs", async () => {
    const w = await writeEverywhere();
    expect(w.restNest.status).toBe(201);
    expect(w.restNode.status).toBe(201);
    expect(w.serverMcp.status).toBe(200);
    expect(w.serverMcp.text).toMatch(/^Created nest/);
    expect(w.nestMcp.status).toBe(200);
    expect(w.nestMcp.text).not.toMatch(/licen|read-only/i);
    expect(w.runStep.status).toBe(201);
  });

  it("opens governance views too (they sit behind the same gate)", async () => {
    const res = await jsonRequest(app, "GET", `/nests/${nestId}/review-queue`);
    expect(res.status).toBe(200);
  });

  it("opens teammate management too", async () => {
    expect((await jsonRequest(app, "GET", "/auth/teammates")).status).not.toBe(503);
  });

  it("never counts viewers, so sign-ups alone can't close the gate", async () => {
    await seedPeople(FREE_TIER_MAX_USERS * 2, "viewer", { viewers: true });
    expect(await peopleCount()).toBe(FREE_TIER_MAX_USERS);
    expect((await writeEverywhere()).restNode.status).toBe(201);
  });

  it("PO-1868 EX-7: an org nest makes everyone a billed user, but never closes the gate", async () => {
    const { getDb } = await import("../src/db/client.js");
    const { countBilled } = await import("../src/auth/seats.js");
    const db = getDb();
    const before = (await db.get("SELECT visibility FROM nests WHERE id = ?", [nestId])) as { visibility: string };
    await db.run("UPDATE nests SET visibility = 'org' WHERE id = ?", [nestId]);
    try {
      expect((await countBilled()).users).toBeGreaterThan(FREE_TIER_MAX_USERS); // reported and plan-checked
      expect((await countBilled({ byRole: true })).users).toBe(FREE_TIER_MAX_USERS); // the gate's count
      expect((await writeEverywhere()).restNode.status).toBe(201);
    } finally {
      await db.run("UPDATE nests SET visibility = ? WHERE id = ?", [before.visibility, nestId]);
    }
  });

  it("falls back to Free when a license has ended, so writes stay open", async () => {
    overrides.reason = "expired";
    try {
      expect((await writeEverywhere()).restNode.status).toBe(201);
    } finally {
      delete overrides.reason;
    }
  });

  it("still blocks writes while PromptOwl has the server suspended", async () => {
    overrides.suspended = true;
    try {
      const w = await writeEverywhere();
      expect(w.restNode.status).toBe(503);
      expect(w.nestMcp.status).toBe(503);
    } finally {
      delete overrides.suspended;
    }
  });
});

describe("no license, 11 people", () => {
  beforeAll(async () => {
    overrides.valid = false;
    await seedPeople(1, "eleventh");
    expect(await peopleCount()).toBe(FREE_TIER_MAX_USERS + 1);
  });

  it("blocks writes on every surface, saying why", async () => {
    const w = await writeEverywhere();
    expect(w.restNest.status).toBe(503);
    expect(w.restNest.data.error).toBe("License required");
    expect(w.restNest.data.reason).toMatch(OVER_LIMIT);
    expect(w.restNode.status).toBe(503);
    expect(w.restNode.data.reason).toMatch(OVER_LIMIT);
    expect(w.serverMcp.text).toMatch(OVER_LIMIT);
    expect(w.nestMcp.status).toBe(503);
    expect(w.nestMcp.text).toMatch(OVER_LIMIT);
    expect(w.runStep.status).toBe(403);
    expect(w.runStep.data.error).toMatch(OVER_LIMIT);
  });

  it("tells the admin how to fix it", async () => {
    const res = await jsonRequest(app, "POST", "/nests", { name: "Blocked" });
    expect(res.data.reason).toContain("POST /license/install");
  });

  it("locks teammate management", async () => {
    expect((await jsonRequest(app, "GET", "/auth/teammates")).status).toBe(503);
  });

  it("keeps reads open", async () => {
    expect((await jsonRequest(app, "GET", "/nests")).status).toBe(200);
    expect((await jsonRequest(app, "GET", `/nests/${nestId}`)).status).toBe(200);
  });
});

describe("valid license, any number of people", () => {
  beforeAll(async () => {
    overrides.valid = true;
    await seedPeople(40, "licensed");
    expect(await peopleCount()).toBeGreaterThan(50);
  });
  afterAll(() => {
    delete overrides.valid;
  });

  it("allows writes on every surface", async () => {
    const w = await writeEverywhere();
    expect(w.restNest.status).toBe(201);
    expect(w.restNode.status).toBe(201);
    expect(w.serverMcp.text).toMatch(/^Created nest/);
    expect(w.nestMcp.status).toBe(200);
    expect(w.nestMcp.text).not.toMatch(OVER_LIMIT);
    expect(w.runStep.status).toBe(201);
  });

  it("goes read-only once PromptOwl has been unreachable past 24 hours, and recovers", async () => {
    const OFFLINE = /hasn't reached PromptOwl to check its license since/;
    overrides.offlineSince = "2026-10-01T00:00:00.000Z";
    try {
      const w = await writeEverywhere();
      expect(w.restNest.status).toBe(503);
      expect(w.restNest.data.error).toBe("License check overdue");
      expect(w.restNest.data.offline_since).toBe("2026-10-01T00:00:00.000Z");
      expect(w.restNode.status).toBe(503);
      expect(w.restNode.data.reason).toMatch(OFFLINE);
      expect(w.serverMcp.text).toMatch(OFFLINE);
      expect(w.nestMcp.status).toBe(503);
      expect(w.nestMcp.text).toMatch(OFFLINE);
      expect(w.runStep.status).toBe(403);
      expect(w.runStep.data.error).toMatch(OFFLINE);
      // Reads stay open.
      expect((await jsonRequest(app, "GET", "/nests")).status).toBe(200);
      expect((await jsonRequest(app, "GET", `/nests/${nestId}`)).status).toBe(200);
      expect((await jsonRequest(app, "GET", "/admin/license")).data.offline_since).toBe("2026-10-01T00:00:00.000Z");
    } finally {
      delete overrides.offlineSince;
    }
    expect((await writeEverywhere()).restNode.status).toBe(201);
  });
});

describe("people count", () => {
  it("leaves out access-key service identities, even ones that own a nest", async () => {
    const before = await peopleCount();
    const { getDb } = await import("../src/db/client.js");
    await getDb().run(
      "INSERT INTO users (id, email, name, password_hash, is_service) VALUES (?, ?, ?, ?, 1)",
      ["svc-free-tier", "svc-free-tier@keys.local", null, "x"],
    );
    await getDb().run("INSERT INTO nests (id, user_id, name, slug) VALUES (?, ?, ?, ?)", [
      "svc-free-tier-nest", "svc-free-tier", "Service nest", "service-nest",
    ]);
    expect(await peopleCount()).toBe(before);
  });
});
