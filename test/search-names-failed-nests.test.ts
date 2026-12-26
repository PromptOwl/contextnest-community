/**
 * PO-2136: a search across nests says which nests it couldn't search, in
 * `failed_nests` ([{ id, name }]), over REST (GET /search) and MCP
 * (context_search with no `nest`). Only nests the person may see are named,
 * and without a failure the answer is what it was.
 *
 * Runs on SQLite, and on Postgres too when TEST_DATABASE_URL is set.
 */
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { jsonRequest, settleSeals } from "./helpers.js";
import { onEachDatabase, type User } from "./client-trust-helpers.js";

onEachDatabase("PO-2136 a search says which nests it could not search", (s) => {
  let owner: User;
  let guest: User;
  let red: string;
  let green: string;
  let blue: string;

  beforeAll(async () => {
    owner = await s.register("owner@search.test");
    guest = await s.register("guest@search.test");
    red = await s.nest(owner, "Red nest");
    green = await s.nest(owner, "Green nest");
    blue = await s.nest(owner, "Blue nest");
    for (const n of [red, green, blue]) await s.note(owner, n, "Widget notes");
    // The guest reads Red and Green, and doesn't know that Blue exists.
    await s.member(owner, red, guest, "read");
    await s.member(owner, green, guest, "read");
    await settleSeals();
  }, 120_000);

  afterEach(() => vi.restoreAllMocks());

  /** These nests' storage can't be opened. */
  async function broken(...nests: string[]) {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { engineCache } = await import("../src/nodes/engine.js");
    const real = engineCache.get.bind(engineCache);
    vi.spyOn(engineCache, "get").mockImplementation(async (id: string) => {
      if (nests.includes(id)) throw new Error("disk /srv/secret-path is gone");
      return real(id);
    });
  }
  const search = async (who: { apiKey: string }, q = "widget") => {
    const r = await jsonRequest(s.app, "GET", `/search?q=${q}`, undefined, who.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    return r.data;
  };
  const mcp = (who: { apiKey: string }, query = "widget") => s.tool(who, "/mcp", "context_search", { query });
  const nestsOf = (rows: any[]) => rows.map((r) => r.nest_id ?? r.nest?.id).sort();

  it("1 one nest of three fails: the hits of the other two, and that nest's id and name", async () => {
    await broken(blue);
    const data = await search(owner);
    expect(nestsOf(data.nodes)).toEqual([red, green].sort());
    expect(data.count).toBe(2);
    // Exactly the id and the name: no error text, no path.
    expect(data.failed_nests).toEqual([{ id: blue, name: "Blue nest" }]);
  });

  it("1 a failed nest is named when nothing was found too, and when every nest failed", async () => {
    await broken(blue);
    const none = await search(owner, "nothingmatchesthis");
    expect(none.count).toBe(0);
    expect(none.failed_nests).toEqual([{ id: blue, name: "Blue nest" }]);
    vi.restoreAllMocks();
    await broken(red, green, blue);
    const all = await search(owner);
    expect(all.nodes).toEqual([]);
    expect(all.failed_nests.map((n: any) => n.id).sort()).toEqual([red, green, blue].sort());
  });

  it("2 only nests that the person may see are named", async () => {
    await broken(green, blue);
    const data = await search(guest);
    expect(nestsOf(data.nodes)).toEqual([red]);
    expect(data.failed_nests).toEqual([{ id: green, name: "Green nest" }]);
    const tool = await mcp(guest);
    expect(tool.data.failed_nests).toEqual([{ id: green, name: "Green nest" }]);
    for (const seen of [JSON.stringify(data), JSON.stringify(tool)]) {
      expect(seen).not.toContain(blue);
      expect(seen).not.toContain("Blue nest");
    }
  });

  it("2 a key for one nest names no other nest, and does name its own", async () => {
    const key = await s.ok("POST", "/auth/keys", { label: "red only", nest_id: red }, owner);
    await broken(blue);
    const other = await search({ apiKey: key.api_key });
    expect(nestsOf(other.nodes)).toEqual([red]);
    expect(JSON.stringify(other)).not.toContain(blue);
    vi.restoreAllMocks();
    await broken(red, blue);
    expect((await search({ apiKey: key.api_key })).failed_nests).toEqual([{ id: red, name: "Red nest" }]);
  });

  it("3 without a failure the answer is as it was", async () => {
    const data = await search(owner);
    expect(Object.keys(data).filter((k) => k !== "messages").sort()).toEqual(["count", "nodes", "query"]);
    expect(data.count).toBe(3);
    const tool = await mcp(owner);
    expect(Object.keys(tool.data).filter((k) => k !== "messages").sort()).toEqual(["count", "results"]);
    expect(tool.data.count).toBe(3);
  });

  it("4 the MCP search says the same, in its data and in its text", async () => {
    await broken(blue);
    const tool = await mcp(owner);
    expect(tool.isError).toBe(false);
    expect(nestsOf(tool.data.results)).toEqual([red, green].sort());
    expect(tool.data.failed_nests).toEqual([{ id: blue, name: "Blue nest" }]);
    // Many clients hand the model the text alone.
    expect(tool.text).toContain("Blue nest");
    expect(JSON.stringify(tool)).not.toContain("secret-path");
  });
});
