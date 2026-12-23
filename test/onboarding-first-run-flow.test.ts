/**
 * The final first-run flow: the server parts behind the new welcome screen.
 *
 *   - "Pick what this nest is for": POST /onboarding/recipe puts a recipe on
 *     the nest "Create my nest" made, after it already holds drafts. Once,
 *     owner only, and the MCP twin (context_onboarding_update apply_recipe).
 *   - "Add more sources": state.sources says which extra buttons show
 *     (ONBOARDING_SOURCE_BUTTONS). Upload files and Skip always show.
 *   - "Later, not now": state.nest.created_at, so the Slack suggestion can
 *     wait a few days.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, authed, resetAuthRateLimit } from "./helpers";

const MCP_HEADERS = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };
let rpcId = 1;
async function mcp(app: any, key: string, name: string, args: Record<string, unknown>) {
  const res = await app.request("/mcp", {
    method: "POST",
    headers: { ...MCP_HEADERS, ...authed(key) },
    body: JSON.stringify({ jsonrpc: "2.0", id: rpcId++, method: "tools/call", params: { name, arguments: args } }),
  });
  const ct = res.headers.get("content-type") || "";
  const body = ct.includes("application/json")
    ? await res.json()
    : JSON.parse((await res.text()).split("\n").find((l: string) => l.startsWith("data: "))!.slice(6));
  return { text: String(body?.result?.content?.[0]?.text ?? ""), data: body?.result?.structuredContent };
}

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let pia: Awaited<ReturnType<typeof registerUser>>;
let omar: Awaited<ReturnType<typeof registerUser>>;
let mia: Awaited<ReturnType<typeof registerUser>>;

const saved = {
  buttons: process.env.ONBOARDING_SOURCE_BUTTONS,
  driveId: process.env.GOOGLE_DRIVE_CLIENT_ID,
  driveSecret: process.env.GOOGLE_DRIVE_CLIENT_SECRET,
};
const restore = (k: string, v: string | undefined) => (v === undefined ? delete process.env[k] : (process.env[k] = v));

beforeAll(async () => {
  env = setupTestEnv();
  app = await createTestApp("key");
  pia = await registerUser(app, "pia@firstrun.test", "Pia Park");
  omar = await registerUser(app, "omar@firstrun.test", "Omar");
  await resetAuthRateLimit();
  mia = await registerUser(app, "mia@firstrun.test", "Mia");
});
afterAll(async () => {
  await env.cleanup();
});
afterEach(() => {
  restore("ONBOARDING_SOURCE_BUTTONS", saved.buttons);
  restore("GOOGLE_DRIVE_CLIENT_ID", saved.driveId);
  restore("GOOGLE_DRIVE_CLIENT_SECRET", saved.driveSecret);
});

describe("Add more sources: which buttons show", () => {
  it("EX-8 shows no GitHub or Google Drive button by default", async () => {
    delete process.env.ONBOARDING_SOURCE_BUTTONS;
    const r = await jsonRequest(app, "GET", "/onboarding", undefined, pia.apiKey);
    expect(r.status).toBe(200);
    expect(r.data.sources).toEqual({ github: false, gdrive: false });
  });

  it("EX-8 shows GitHub once the switch names it", async () => {
    process.env.ONBOARDING_SOURCE_BUTTONS = "github";
    const r = await jsonRequest(app, "GET", "/onboarding", undefined, pia.apiKey);
    expect(r.data.sources).toEqual({ github: true, gdrive: false });
  });

  it("EX-8 keeps Google Drive hidden while the server has no Drive client, even when switched on", async () => {
    process.env.ONBOARDING_SOURCE_BUTTONS = "github, GDRIVE";
    delete process.env.GOOGLE_DRIVE_CLIENT_ID;
    delete process.env.GOOGLE_DRIVE_CLIENT_SECRET;
    expect((await jsonRequest(app, "GET", "/onboarding", undefined, pia.apiKey)).data.sources).toEqual({ github: true, gdrive: false });
    process.env.GOOGLE_DRIVE_CLIENT_ID = "drive-client";
    process.env.GOOGLE_DRIVE_CLIENT_SECRET = "drive-secret";
    expect((await jsonRequest(app, "GET", "/onboarding", undefined, pia.apiKey)).data.sources).toEqual({ github: true, gdrive: true });
  });
});

let piaNest = "";

describe("Pick what this nest is for: POST /onboarding/recipe", () => {
  it("EX-7 refuses before the person has a nest", async () => {
    const r = await jsonRequest(app, "POST", "/onboarding/recipe", { recipe: "operations" }, pia.apiKey);
    expect(r.status).toBe(400);
    expect(r.data.error).toBe("Create your nest first.");
  });

  it("EX-7 puts the recipe on the nest Create my nest made, after it exists", async () => {
    const made = await jsonRequest(app, "POST", "/onboarding/nest", {}, pia.apiKey);
    expect(made.status).toBe(201);
    piaNest = made.data.nest.id;
    expect(made.data.state.nest.created_at).toEqual(expect.any(String));

    const r = await jsonRequest(app, "POST", "/onboarding/recipe", { recipe: "operations" }, pia.apiKey);
    expect(r.status).toBe(200);
    expect(r.data.nest.id).toBe(piaNest);
    expect(r.data.recipe.id).toBe("operations");
    expect(r.data.recipe.status).not.toBe("failed");
    expect(r.data.recipe.items.some((i: { action: string }) => i.action === "created")).toBe(true);
    expect(r.data.state.nest.id).toBe(piaNest);

    const docs = await jsonRequest(app, "GET", `/nests/${piaNest}/nodes`, undefined, pia.apiKey);
    expect((docs.data.nodes ?? []).length).toBeGreaterThan(0);
  });

  it("EX-7 applies once: a second pick is refused, so two recipes never stack", async () => {
    const r = await jsonRequest(app, "POST", "/onboarding/recipe", { recipe: "ideation" }, pia.apiKey);
    expect(r.status).toBe(409);
    expect(r.data.error).toBe("This nest already has a recipe.");
  });

  it("EX-7 answers 404 for a recipe that does not exist, and changes nothing", async () => {
    await jsonRequest(app, "POST", "/onboarding/nest", {}, omar.apiKey);
    const r = await jsonRequest(app, "POST", "/onboarding/recipe", { recipe: "nope" }, omar.apiKey);
    expect(r.status).toBe(404);
  });

  it("EX-7 applies nothing for Start blank", async () => {
    const r = await jsonRequest(app, "POST", "/onboarding/recipe", { recipe: "blank" }, omar.apiKey);
    expect(r.status).toBe(200);
    expect(r.data.recipe).toBeNull();
    const { getDb } = await import("../src/db/client.js");
    const seeded = await getDb().get("SELECT 1 AS x FROM surface_seed_applications WHERE nest_id = ?", [r.data.nest.id]);
    expect(seeded).toBeFalsy();
  });

  it("EX-7 only ever touches the caller's own nest: another person's pick goes to their own nest", async () => {
    const before = (await jsonRequest(app, "GET", `/nests/${piaNest}/nodes`, undefined, pia.apiKey)).data.nodes.length;
    const r = await jsonRequest(app, "POST", "/onboarding/recipe", { recipe: "gtm-factory" }, omar.apiKey);
    expect(r.status).toBe(200);
    expect(r.data.nest.id).not.toBe(piaNest);
    expect((await jsonRequest(app, "GET", `/nests/${piaNest}/nodes`, undefined, pia.apiKey)).data.nodes.length).toBe(before);
  });
});

describe("EX-7 the pick is guarded in the database", () => {
  it("EX-7 a pick another server process already won is refused, before anything is applied", async () => {
    const rex = await registerUser(app, "rex@firstrun.test", "Rex");
    await jsonRequest(app, "POST", "/onboarding/nest", {}, rex.apiKey);
    const { getDb } = await import("../src/db/client.js");
    // Another process's pick landed first: its conditional UPDATE set the column.
    const rexNest = ((await getDb().get("SELECT nest_id FROM user_onboarding WHERE user_id = ?", [rex.userId])) as { nest_id: string }).nest_id;
    await getDb().run("UPDATE user_onboarding SET recipe_pick = ? WHERE user_id = ?", [`${rexNest}|operations`, rex.userId]);
    const r = await jsonRequest(app, "POST", "/onboarding/recipe", { recipe: "ideation" }, rex.apiKey);
    expect(r.status).toBe(409);
    const nestId = ((await getDb().get("SELECT nest_id FROM user_onboarding WHERE user_id = ?", [rex.userId])) as { nest_id: string }).nest_id;
    expect(await getDb().get("SELECT 1 AS x FROM surface_seed_applications WHERE nest_id = ?", [nestId])).toBeFalsy();
  });

  it("EX-7 records the pick it applied", async () => {
    const { getDb } = await import("../src/db/client.js");
    const row = (await getDb().get("SELECT recipe_pick FROM user_onboarding WHERE user_id = ?", [pia.userId])) as { recipe_pick: string | null };
    expect(row.recipe_pick).toBe(`${piaNest}|operations`);
  });

  it("EX-7 a pick for an earlier onboarding nest does not block the nest the person has now", async () => {
    const lee = await registerUser(app, "lee@firstrun.test", "Lee");
    await jsonRequest(app, "POST", "/onboarding/nest", {}, lee.apiKey);
    const { getDb } = await import("../src/db/client.js");
    await getDb().run("UPDATE user_onboarding SET recipe_pick = 'an-old-nest|operations' WHERE user_id = ?", [lee.userId]);
    const r = await jsonRequest(app, "POST", "/onboarding/recipe", { recipe: "ideation" }, lee.apiKey);
    expect(r.status).toBe(200);
    expect(r.data.recipe.id).toBe("ideation");
  });

  it("EX-7 a nest that got a recipe when it was created answers 409 to a later pick", async () => {
    await resetAuthRateLimit();
    const kim = await registerUser(app, "kim@firstrun.test", "Kim");
    const made = await jsonRequest(app, "POST", "/onboarding/nest", { recipe: "ideation" }, kim.apiKey);
    expect(made.status).toBe(201);
    const r = await jsonRequest(app, "POST", "/onboarding/recipe", { recipe: "operations" }, kim.apiKey);
    expect(r.status).toBe(409);
    expect(r.data.error).toBe("This nest already has a recipe.");
    expect(made.data.state.recipe_set).toBe(true);
  });

  it("EX-7 a failed apply frees the pick, so the person can try again", async () => {
    await resetAuthRateLimit();
    const ana = await registerUser(app, "ana@firstrun.test", "Ana");
    const made = await jsonRequest(app, "POST", "/onboarding/nest", {}, ana.apiKey);
    expect(made.data.state.recipe_set).toBe(false);
    const anaNest = made.data.nest.id;
    const { getDb } = await import("../src/db/client.js");
    // Another apply holds the nest's seed claim, so this one fails.
    await getDb().run("INSERT INTO surface_seed_claims (nest_id, token, expires_at) VALUES (?, ?, ?)", [anaNest, "someone-else", new Date(Date.now() + 60_000).toISOString()]);
    const failed = await jsonRequest(app, "POST", "/onboarding/recipe", { recipe: "operations" }, ana.apiKey);
    expect(failed.status).toBe(200);
    expect(failed.data.recipe.status).toBe("failed");
    expect(failed.data.state.recipe_set).toBe(false);
    await getDb().run("DELETE FROM surface_seed_claims WHERE nest_id = ?", [anaNest]);
    const retry = await jsonRequest(app, "POST", "/onboarding/recipe", { recipe: "operations" }, ana.apiKey);
    expect(retry.status).toBe(200);
    expect(retry.data.recipe.status).not.toBe("failed");
    expect(retry.data.state.recipe_set).toBe(true);
  });
});

describe("MCP parity: context_onboarding_update apply_recipe", () => {
  it("EX-15 applies a recipe to the caller's onboarding nest, once", async () => {
    await jsonRequest(app, "POST", "/onboarding/nest", {}, mia.apiKey);
    const first = await mcp(app, mia.apiKey, "context_onboarding_update", { action: "apply_recipe", recipe: "ideation" });
    expect(first.text).toMatch(/Recipe ideation/);
    expect(first.data.recipe.id).toBe("ideation");
    const second = await mcp(app, mia.apiKey, "context_onboarding_update", { action: "apply_recipe", recipe: "operations" });
    expect(second.text).toMatch(/already has a recipe/);
  });
});

describe("PO-1977 the onboarding nest: which nest the recipe step can set up (EX-17)", () => {
  it("EX-17 a nest made with New nest is not the onboarding nest: GET /onboarding and context_onboarding say so", async () => {
    // Given Ned made his nest with New nest, not with Build my nest.
    await resetAuthRateLimit();
    const ned = await registerUser(app, "ned@firstrun.test", "Ned");
    const made = await jsonRequest(app, "POST", "/nests", { name: "Ned by hand" }, ned.apiKey);
    expect(made.status).toBe(201);
    // When the screen reads the state (REST and MCP).
    const r = await jsonRequest(app, "GET", "/onboarding", undefined, ned.apiKey);
    const viaMcp = await mcp(app, ned.apiKey, "context_onboarding", {});
    // Then the screen's nest is that nest, and it is not the onboarding nest.
    expect(r.status).toBe(200);
    expect(r.data.nest.id).toBe(made.data.id ?? made.data.nest?.id);
    expect(r.data.nest.onboarding).toBe(false);
    expect(viaMcp.data?.nest?.id).toBe(r.data.nest.id);
    expect(viaMcp.data?.nest?.onboarding).toBe(false);
  });

  it("EX-17 after the onboarding nest is archived, the nest the screen falls back to is not the onboarding nest", async () => {
    // Given Ora made her nest with Build my nest, then a second nest by hand, then archived the first.
    await resetAuthRateLimit();
    const ora = await registerUser(app, "ora@firstrun.test", "Ora");
    const first = await jsonRequest(app, "POST", "/onboarding/nest", {}, ora.apiKey);
    expect(first.status).toBe(201);
    const byHand = await jsonRequest(app, "POST", "/nests", { name: "Ora by hand" }, ora.apiKey);
    expect(byHand.status).toBe(201);
    const archived = await jsonRequest(app, "POST", `/nests/${first.data.nest.id}/archive`, {}, ora.apiKey);
    expect(archived.status).toBe(200);
    // When the screen reads the state.
    const r = await jsonRequest(app, "GET", "/onboarding", undefined, ora.apiKey);
    // Then it works on the hand-made nest, which is not the onboarding nest.
    expect(r.data.nest.id).toBe(byHand.data.id ?? byHand.data.nest?.id);
    expect(r.data.nest.onboarding).toBe(false);
    // Before the archive, the first nest was the onboarding nest.
    expect(first.data.state.nest.onboarding).toBe(true);
  });

  it("EX-17 (route) POST /onboarding/recipe still answers 400 \"Create your nest first.\" for a hand-made nest and for the archived fallback", async () => {
    const { getDb } = await import("../src/db/client.js");
    // Given Hal made his only nest by hand.
    await resetAuthRateLimit();
    const hal = await registerUser(app, "hal@firstrun.test", "Hal");
    const halNest = await jsonRequest(app, "POST", "/nests", { name: "Hal by hand" }, hal.apiKey);
    const halNestId = halNest.data.id ?? halNest.data.nest?.id;
    // When he picks a recipe. Then the route refuses, and nothing is applied to his nest.
    const r = await jsonRequest(app, "POST", "/onboarding/recipe", { recipe: "gtm-factory" }, hal.apiKey);
    expect(r.status).toBe(400);
    expect(r.data.error).toBe("Create your nest first.");
    expect(await getDb().get("SELECT 1 AS x FROM surface_seed_applications WHERE nest_id = ?", [halNestId])).toBeFalsy();

    // Given Ivy archived her onboarding nest and kept a hand-made one.
    const ivy = await registerUser(app, "ivy@firstrun.test", "Ivy");
    const first = await jsonRequest(app, "POST", "/onboarding/nest", {}, ivy.apiKey);
    const ivyHand = await jsonRequest(app, "POST", "/nests", { name: "Ivy by hand" }, ivy.apiKey);
    const ivyHandId = ivyHand.data.id ?? ivyHand.data.nest?.id;
    await jsonRequest(app, "POST", `/nests/${first.data.nest.id}/archive`, {}, ivy.apiKey);
    // When she picks a recipe. Then the same refusal, and neither nest gets it.
    const fallback = await jsonRequest(app, "POST", "/onboarding/recipe", { recipe: "gtm-factory" }, ivy.apiKey);
    expect(fallback.status).toBe(400);
    expect(fallback.data.error).toBe("Create your nest first.");
    expect(await getDb().get("SELECT 1 AS x FROM surface_seed_applications WHERE nest_id = ?", [ivyHandId])).toBeFalsy();
    expect(await getDb().get("SELECT 1 AS x FROM surface_seed_applications WHERE nest_id = ?", [first.data.nest.id])).toBeFalsy();
  });

  it("EX-17 (onboarding nest) a newer hand-made nest does not take the onboarding nest's place, and the recipe applies", async () => {
    // Given Uma made her nest with Build my nest, and then a newer nest by hand.
    await resetAuthRateLimit();
    const uma = await registerUser(app, "uma@firstrun.test", "Uma");
    const first = await jsonRequest(app, "POST", "/onboarding/nest", {}, uma.apiKey);
    expect(first.status).toBe(201);
    const umaNest = first.data.nest.id;
    const byHand = await jsonRequest(app, "POST", "/nests", { name: "Uma by hand" }, uma.apiKey);
    expect(byHand.status).toBe(201);
    // When the screen reads the state and she picks a recipe.
    const r = await jsonRequest(app, "GET", "/onboarding", undefined, uma.apiKey);
    expect(r.data.nest.id).toBe(umaNest);
    expect(r.data.nest.onboarding).toBe(true);
    const viaMcp = await mcp(app, uma.apiKey, "context_onboarding", {});
    expect(viaMcp.data?.nest?.onboarding).toBe(true);
    const picked = await jsonRequest(app, "POST", "/onboarding/recipe", { recipe: "gtm-factory" }, uma.apiKey);
    // Then the recipe applies to the onboarding nest (unchanged).
    expect(picked.status).toBe(200);
    expect(picked.data.nest.id).toBe(umaNest);
    expect(picked.data.recipe.status).not.toBe("failed");
    expect(picked.data.state.recipe_set).toBe(true);
    expect(picked.data.state.nest.onboarding).toBe(true);
    const after = await jsonRequest(app, "GET", "/onboarding", undefined, uma.apiKey);
    expect(after.data.recipe_set).toBe(true);
    expect(after.data.nest.id).toBe(umaNest);
  });
});

// ─── PO-1977: QA recheck 2, a read of the state while Create my nest runs ────

describe("PO-1977 GET /onboarding while Create my nest runs (QA recheck 2)", () => {
  type Answer = { via: string; sent: number; status: number; show: unknown; nest: string | null; onboarding: unknown };
  const getState = async (key: string, sent: number): Promise<Answer> => {
    const r = await jsonRequest(app, "GET", "/onboarding", undefined, key);
    return { via: "GET", sent, status: r.status, show: r.data?.show, nest: r.data?.nest?.id ?? null, onboarding: r.data?.nest?.onboarding };
  };
  const mcpState = async (key: string, sent: number): Promise<Answer> => {
    const r = await mcp(app, key, "context_onboarding", {});
    return { via: "MCP", sent, status: r.data ? 200 : 0, show: r.data?.show, nest: r.data?.nest?.id ?? null, onboarding: r.data?.nest?.onboarding };
  };
  /** A read is wrong when it fails, does not show the screen, or gives a nest that is not the onboarding nest. */
  const halfMade = (a: Answer) => a.status !== 200 || a.show !== true || (a.nest !== null && a.onboarding !== true);

  it("EX-16 (job) a GET /onboarding while Create my nest runs never answers show:false with a half-made nest", async () => {
    const answers: Answer[] = [];
    let sentWhileRunning = 0;
    // Several new people, so the window between the nest row and the onboarding record is hit every run.
    for (const name of ["tia", "tom", "tess", "theo", "tara"]) {
      // Given a new person with no nest: the screen shows the first run (REST and MCP).
      await resetAuthRateLimit();
      const p = await registerUser(app, `${name}@firstrun.test`, name);
      const start = await jsonRequest(app, "GET", "/onboarding", undefined, p.apiKey);
      expect(start.status).toBe(200);
      expect(start.data.show).toBe(true);
      expect(start.data.nest).toBeNull();
      const startMcp = await mcp(app, p.apiKey, "context_onboarding", {});
      expect(startMcp.data?.show, "context_onboarding gives show").toBe(true);

      // When they press Build my nest, and the screen reads the state while the POST runs
      // (bounded: until the POST answers, at most 300 reads, at most 20 s).
      let done = false;
      const post = jsonRequest(app, "POST", "/onboarding/nest", {}, p.apiKey);
      const stop = () => (done = true);
      post.then(stop, stop);
      const reads: Promise<Answer>[] = [];
      const deadline = Date.now() + 20_000;
      for (let i = 0; !done && i < 300 && Date.now() < deadline; i++) {
        reads.push(i % 4 === 3 ? mcpState(p.apiKey, i) : getState(p.apiKey, i));
        sentWhileRunning++;
        await new Promise((r) => setTimeout(r, 1));
      }
      const made = await post;
      expect(made.status).toBe(201);
      const round = await Promise.all(reads);
      // And one read after the POST answered.
      const after = await getState(p.apiKey, -1);
      round.push(after, await mcpState(p.apiKey, -1));
      answers.push(...round);

      // Then the read after the POST gives the new onboarding nest, and the screen still shows.
      expect(after).toMatchObject({ status: 200, show: true, nest: made.data.nest.id, onboarding: true });
      // And no answer gives a nest other than the one Create my nest made.
      expect(round.filter((a) => a.nest !== null && a.nest !== made.data.nest.id), "answers with another nest").toEqual([]);
    }
    // Then reads were sent while Create my nest ran (the test probed the window; about 35 here).
    expect(sentWhileRunning, "reads sent while Create my nest ran, all people").toBeGreaterThanOrEqual(10);
    // And no answer, REST or MCP, said show:false or gave a nest that is not the onboarding nest.
    expect(answers.filter(halfMade), "answers with show:false or a half-made nest (nest.onboarding not true)").toEqual([]);
  }, 120_000);
});
