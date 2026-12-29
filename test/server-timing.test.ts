/** po-1998: Server-Timing says where a request's time went, in durations only. */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, authed, resetAuthRateLimit } from "./helpers.js";

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let owner: Awaited<ReturnType<typeof registerUser>>;
let stranger: Awaited<ReturnType<typeof registerUser>>;
let nestId: string;

const get = (path: string, key?: string): Promise<Response> => app.request(path, key ? { headers: authed(key) } : {});
const durations = (header: string) =>
  Object.fromEntries(header.split(", ").map((p) => p.split(";dur=")).map(([k, v]) => [k, Number(v)]));

beforeAll(async () => {
  env = setupTestEnv();
  app = await createTestApp("key", { ownerEmail: "owner@timing.test" });
  owner = await registerUser(app, "owner@timing.test", "Owner");
  await resetAuthRateLimit();
  stranger = await registerUser(app, "stranger@timing.test", "Stranger");
  nestId = (await jsonRequest(app, "POST", "/nests", { name: "Timed" }, owner.apiKey)).data.nest.id;
});
afterAll(() => env.cleanup());

describe("po-1998: Server-Timing", () => {
  it("a nest read reports sign-in, access, database and total time, and nothing else", async () => {
    const res = await get(`/nests/${nestId}/nodes`, owner.apiKey);
    expect(res.status).toBe(200);
    const header = res.headers.get("Server-Timing") ?? "";
    expect(header).toMatch(/^[a-z]+;dur=\d+(\.\d)?(, [a-z]+;dur=\d+(\.\d)?)*$/);
    const t = durations(header);
    expect(Object.keys(t).sort()).toEqual(["access", "auth", "db", "total"]);
    for (const k of ["access", "auth", "db"]) expect(t[k]).toBeLessThanOrEqual(t.total + 0.1);
  });

  it("a refused request carries no timing, so it can't hint that a hidden nest exists", async () => {
    for (const res of [
      await get(`/nests/${nestId}/nodes`),
      await get(`/nests/${nestId}/nodes`, stranger.apiKey),
      await get("/nests/no-such-nest/nodes", stranger.apiKey),
    ]) {
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(res.headers.get("Server-Timing")).toBeNull();
    }
  });

  it("work that overlaps counts once", async () => {
    const { runWithServerTiming, startPhase, serverTimingHeader }: any = await import("../src/shared/server-timing.js" as string);
    const wait = async () => {
      const end = startPhase("db");
      await new Promise((r) => setTimeout(r, 60));
      end();
      end(); // a second stop changes nothing
    };
    const header = await runWithServerTiming(async () => {
      await Promise.all([wait(), wait(), wait()]);
      return serverTimingHeader();
    });
    const t = durations(header);
    expect(t.db).toBeGreaterThan(40);
    expect(t.db).toBeLessThanOrEqual(t.total + 0.1);
  });

  it("outside a request, timing is off", async () => {
    const { startPhase, serverTimingHeader }: any = await import("../src/shared/server-timing.js" as string);
    startPhase("db")();
    expect(serverTimingHeader()).toBeNull();
  });
});
