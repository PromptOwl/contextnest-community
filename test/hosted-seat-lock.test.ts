import { expect, it, vi } from "vitest";
import { takeSeatLock, withSeatLock } from "../src/auth/seats.js";

const pg = vi.hoisted(() => ({
  get: vi.fn(),
  release: vi.fn(),
  query: vi.fn(),
}));

vi.mock("../src/config.js", () => ({
  config: { SHARED_DEPLOYMENT: true, OFFICIAL_COMMUNITY_SSO_SECRET: "test" },
}));
vi.mock("../src/db/client.js", () => ({
  getDb: () => ({ dialect: "postgres", get: pg.get, pool: { connect: async () => pg } }),
}));

it("refuses verification when a grant on another instance still holds the lock", async () => {
  pg.get.mockResolvedValueOnce({ acquired: false }).mockResolvedValueOnce({ acquired: true });
  await expect(withSeatLock(() => takeSeatLock(true))).rejects.toThrow(/retry/i);
  await expect(withSeatLock(() => takeSeatLock(true))).resolves.toBeUndefined();
  expect(pg.get).toHaveBeenCalledWith(expect.stringContaining("pg_try_advisory_xact_lock"));
});

it("holds one shared lock through the grant and releases it even on a failed write", async () => {
  pg.query.mockResolvedValueOnce({ rows: [{ acquired: true }] }).mockResolvedValueOnce({ rows: [] });
  await expect(withSeatLock(async () => {
    await takeSeatLock();
    await takeSeatLock();
    expect(pg.query).toHaveBeenCalledTimes(1);
    expect(pg.release).not.toHaveBeenCalled();
    throw new Error("write failed");
  })).rejects.toThrow("write failed");
  expect(pg.query).toHaveBeenLastCalledWith(expect.stringContaining("pg_advisory_unlock_shared"));
  expect(pg.release).toHaveBeenCalledTimes(1);
});
