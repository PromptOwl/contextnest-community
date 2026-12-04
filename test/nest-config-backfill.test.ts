import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import { setupTestEnv, createTestApp, registerUser, jsonRequest } from "./helpers.js";

// po-1427: nests made before config.yaml existed have no settings file, so
// Structure rules cannot be saved. A one-shot backfill on start writes one.
describe("backfill: nest config files", () => {
  let env: ReturnType<typeof setupTestEnv>;
  let user: { apiKey: string };
  let app: any;
  let db: any;
  let backfill: (db: any) => Promise<void>;
  const cfgPath = (id: string) => join(env.dataDir, "nests", id, ".context", "config.yaml");
  const makeNest = async (name: string) =>
    (await jsonRequest(app, "POST", "/nests", { name }, user.apiKey)).data.nest.id as string;
  const reset = () => db.run("DELETE FROM schema_migrations WHERE id = ?", ["007_backfill_nest_config_files"]);

  beforeAll(async () => {
    env = setupTestEnv();
    app = await createTestApp("key");
    user = await registerUser(app, "owner@acme.com", "Owner");
    ({ getDb: db } = await import("../src/db/client.js"));
    db = db();
    ({ backfillNestConfigFiles: backfill } = await import("../src/db/backfill.js"));
  }, 30000);

  afterAll(() => env.cleanup());

  it("writes a settings file with version 1 and the nest name where one is missing", async () => {
    const id = await makeNest("Older Nest");
    rmSync(cfgPath(id));
    await reset();
    await backfill(db);
    const raw = readFileSync(cfgPath(id), "utf-8");
    expect(raw).toMatch(/^version: 1$/m);
    expect(raw).toMatch(/^name: Older Nest$/m);
  });

  it("leaves an existing settings file byte-for-byte unchanged", async () => {
    const id = await makeNest("Edited Nest");
    const custom = "# mine\nversion: 1\nname: Edited Nest\nreview: 'on'\n";
    writeFileSync(cfgPath(id), custom);
    await reset();
    await backfill(db);
    expect(readFileSync(cfgPath(id), "utf-8")).toBe(custom);
  });

  it("skips a nest whose folder is gone, without creating it", async () => {
    const id = await makeNest("Gone Nest");
    rmSync(join(env.dataDir, "nests", id), { recursive: true });
    await reset();
    await backfill(db);
    expect(existsSync(join(env.dataDir, "nests", id))).toBe(false);
  });

  it("a nest that fails does not stop the others, and the run retries next start", async () => {
    const bad = await makeNest("Bad Nest");
    const good = await makeNest("Good Nest");
    // A directory where the file should be: readConfig throws (not ENOENT).
    rmSync(cfgPath(bad));
    rmSync(cfgPath(good));
    mkdirSync(cfgPath(bad));
    await reset();
    await backfill(db);
    expect(readFileSync(cfgPath(good), "utf-8")).toMatch(/^name: Good Nest$/m);
    expect(await db.get("SELECT id FROM schema_migrations WHERE id = ?", ["007_backfill_nest_config_files"])).toBeFalsy();
    rmSync(cfgPath(bad), { recursive: true });
  });

  it("runs once: a second start does nothing", async () => {
    await reset();
    await backfill(db);
    const id = await makeNest("Later Nest");
    rmSync(cfgPath(id));
    await backfill(db);
    expect(existsSync(cfgPath(id))).toBe(false);
  });
});
