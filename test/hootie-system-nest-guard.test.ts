/**
 * PO-1717: Hootie's system nest (system-nest.ts) can't be deleted or
 * archived, by anyone, over REST or MCP (the guard is in the service both
 * call), and a stored id that no longer resolves is replaced by a new,
 * seeded system nest instead of breaking every save.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest } from "./helpers.js";

describe("Hootie's system nest is kept", () => {
  let env: ReturnType<typeof setupTestEnv>;
  let app: any;
  let priya: { apiKey: string; email: string; userId?: string };
  let sys: typeof import("../src/hootie/system-nest.js");

  beforeAll(async () => {
    env = setupTestEnv();
    process.env.HOOTIE_ENABLED = "true";
    app = await createTestApp("key", { superAdmins: ["priya@fernhill.test"] });
    sys = await import("../src/hootie/system-nest.js");
    sys._resetSystemNest();
    priya = await registerUser(app, "priya@fernhill.test", "Priya");
  }, 120_000);

  afterAll(async () => {
    delete process.env.HOOTIE_ENABLED;
    await env.cleanup();
  });

  it("its owner can't delete or archive it; an ordinary nest still goes", async () => {
    const id = await sys.ensureSystemNest(priya.userId!);
    const del = await jsonRequest(app, "DELETE", `/nests/${id}`, undefined, priya.apiKey);
    expect(del.status).toBe(400);
    expect(JSON.stringify(del.data)).toMatch(/system nest/i);
    const arch = await jsonRequest(app, "POST", `/nests/${id}/archive`, {}, priya.apiKey);
    expect(arch.status).toBe(400);
    const { getNest, deleteNest, archiveNest } = await import("../src/nests/service.js");
    await expect(deleteNest(id)).rejects.toThrow(/system nest/i);
    await expect(archiveNest(id)).rejects.toThrow(/system nest/i);
    const still = await getNest(id);
    expect(still?.id).toBe(id);
    expect((still as any).archived_at ?? null).toBeNull();
    expect(await sys.systemNestId()).toBe(id);

    const other = await jsonRequest(app, "POST", "/nests", { name: "Scratch" }, priya.apiKey);
    const otherId = other.data.nest?.id ?? other.data.id;
    expect((await jsonRequest(app, "DELETE", `/nests/${otherId}`, undefined, priya.apiKey)).status).toBe(200);
  });

  it("a stored id that no longer resolves is replaced by a new, seeded system nest", async () => {
    const old = await sys.ensureSystemNest(priya.userId!);
    // A system nest lost before the guard existed: the row is gone, the setting still names it.
    const { getDb } = await import("../src/db/client.js");
    await getDb().run("DELETE FROM nests WHERE id = ?", [old]);
    sys._resetSystemNest();
    expect(await sys.systemNestId()).toBeNull();
    const id = await sys.ensureSystemNest(priya.userId!);
    expect(id).not.toBe(old);
    expect(await sys.systemNestId()).toBe(id);
    sys._resetSystemNest();
    expect(await sys.ensureSystemNest(priya.userId!)).toBe(id);
  });
});
