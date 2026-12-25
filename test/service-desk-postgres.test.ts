/**
 * Service desk migration 131 on real Postgres. Gated like the other Postgres
 * suites: runs only with TEST_DATABASE_URL.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestEnv, createTestApp } from "./helpers.js";

const PG_URL = process.env.TEST_DATABASE_URL;
const d = PG_URL ? describe : describe.skip;

d("migration 131 (service desk) on Postgres", () => {
  let env: ReturnType<typeof setupTestEnv>;
  beforeAll(async () => {
    process.env.TEST_SUITE_PG_URL = PG_URL;
    env = setupTestEnv();
    await createTestApp("key");
  }, 120_000);
  afterAll(async () => {
    await env?.cleanup();
    delete process.env.TEST_SUITE_PG_URL;
  });

  it("creates the four tables and their indexes, and records the migration", async () => {
    const { getDb } = await import("../src/db/client.js");
    const db = getDb();
    const tables = (await db.all("SELECT table_name AS name FROM information_schema.tables WHERE table_schema = current_schema()")) as Array<{ name: string }>;
    const names = tables.map((t) => t.name);
    for (const t of ["service_desks", "service_requests", "service_request_messages", "service_desk_held"]) expect(names).toContain(t);
    const idx = (await db.all("SELECT indexname FROM pg_indexes WHERE schemaname = current_schema()")) as Array<{ indexname: string }>;
    for (const i of ["idx_service_desks_slug", "idx_service_requests_node", "idx_sr_messages_mid", "idx_service_desk_held_mid"]) expect(idx.map((r) => r.indexname)).toContain(i);
    expect(await db.get("SELECT id FROM schema_migrations WHERE id = '131_service_desk'")).toBeTruthy();
  });
});
