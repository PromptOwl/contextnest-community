/**
 * PO-1642: the All nests page is headed with the community's name. The name
 * is the server's own display name (Settings → Community name), so /health,
 * which every signed-in page already reads and which carries the logo URL,
 * carries it too; null when unset.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest } from "./helpers";

const OWNER_EMAIL = "priya@fernhill.test";
let env: ReturnType<typeof setupTestEnv>;

beforeEach(() => {
  delete process.env.COMMUNITY_NAME;
  env = setupTestEnv();
});
afterEach(() => {
  delete process.env.COMMUNITY_NAME;
  env.cleanup();
});

describe("PO-1642: /health names the community", () => {
  it("EX-1: carries the configured community name, to anyone", async () => {
    const app = await createTestApp("key", { ownerEmail: OWNER_EMAIL });
    const admin = await registerUser(app, OWNER_EMAIL);
    const saved = await jsonRequest(app, "PATCH", "/admin/settings", { community_name: "Fernhill" }, admin.apiKey);
    expect(saved.status).toBe(200);
    const res = await app.request("/health");
    expect((await res.json()).community_name).toBe("Fernhill");
  });

  it("EX-3: is null when no name is set", async () => {
    const app = await createTestApp("key", { ownerEmail: OWNER_EMAIL });
    const res = await app.request("/health");
    expect((await res.json()).community_name).toBeNull();
  });
});
