/**
 * First-run onboarding REST (PO-1185). Mounted at /onboarding behind
 * flexAuthMiddleware. Every route acts on the caller only; nest routes check
 * the caller's access to that nest. The MCP twins are in
 * src/mcp/onboarding-tools.ts and call the same service functions.
 *
 *   GET  /onboarding                          state for the welcome screen
 *   POST /onboarding/dismiss                  Skip / Done
 *   POST /onboarding/reopen                   "Getting started" on Home
 *   POST /onboarding/nest      {name?}        "Create my nest" (idempotent)
 *   POST /onboarding/recipe    {recipe}       "Pick what this nest is for" (once)
 *   GET  /onboarding/connection?nest_id=&since=   the connect proof
 *   POST /onboarding/distill   {nest_id, url} start a distill
 *   GET  /onboarding/distill/:jobId           its progress
 *   GET  /onboarding/slack/start?nest_id=     self-serve Slack (browser redirect)
 */
import { Hono } from "hono";
import type { AuthEnv } from "../auth/middleware.js";
import { personalGate } from "../auth/personal-gate.js";
import { requestBaseUrl } from "../shared/base-url.js";
import { credentialMayContribute } from "../governance/org-contribution.js";
import {
  applyMyNestRecipe,
  assertCanReadNest,
  connectionEvidence,
  createMyNest,
  dismissOnboarding,
  getOnboardingState,
  reopenOnboarding,
} from "./service.js";
import { fail, startAsCaller } from "../distill/routes.js";
import { getDistillJob } from "../distill/service.js";
import { parseRecipeRef } from "../nests/recipe-service.js";

export const onboardingRoutes = new Hono<AuthEnv>();

onboardingRoutes.use(
  "*",
  personalGate({
    what: "onboarding",
    // /slack/start begins an install, so it counts as a write although it is a GET.
    writes: (c) => c.req.method !== "GET" || c.req.path.endsWith("/slack/start"),
    createsContent: (c) => c.req.method === "POST" && /\/(nest|distill|recipe)$/.test(c.req.path),
  }),
);

onboardingRoutes.get("/", async (c) => {
  try {
    return c.json(await getOnboardingState(c.get("userId"), requestBaseUrl(c.req.url)));
  } catch (err) {
    return fail(c, err);
  }
});

onboardingRoutes.post("/dismiss", async (c) => {
  try {
    await dismissOnboarding(c.get("userId"));
    return c.json(await getOnboardingState(c.get("userId"), requestBaseUrl(c.req.url)));
  } catch (err) {
    return fail(c, err);
  }
});

onboardingRoutes.post("/reopen", async (c) => {
  try {
    await reopenOnboarding(c.get("userId"));
    return c.json(await getOnboardingState(c.get("userId"), requestBaseUrl(c.req.url)));
  } catch (err) {
    return fail(c, err);
  }
});

onboardingRoutes.post("/nest", async (c) => {
  try {
    if (!credentialMayContribute(c)) return c.json({ error: "Creating your nest needs your own full credential (a browser session or a read-write key)." }, 403);
    const b = (await c.req.json().catch(() => ({}))) as { name?: unknown; recipe?: unknown };
    const recipe = parseRecipeRef(b.recipe);
    const nest = await createMyNest(c.get("userId"), typeof b.name === "string" ? b.name : undefined, recipe, c.get("apiKeyId") ?? null);
    // A recipe applies only to a nest this call makes: say so when it was not.
    const ignored = recipe && !nest.created ? { recipe_ignored: "You already have a nest, so the recipe was not applied. Apply it with POST /surfaces/seeds/apply." } : {};
    return c.json({ nest, ...ignored, state: await getOnboardingState(c.get("userId"), requestBaseUrl(c.req.url)) }, nest.created ? 201 : 200);
  } catch (err) {
    return fail(c, err);
  }
});

// The first run's recipe step: the recipe goes on the nest "Create my nest"
// made, after its first drafts (PO-1411 recipes, applied later in the flow).
onboardingRoutes.post("/recipe", async (c) => {
  try {
    if (!credentialMayContribute(c)) return c.json({ error: "Setting up your nest needs your own full credential (a browser session or a read-write key)." }, 403);
    const b = (await c.req.json().catch(() => ({}))) as { recipe?: unknown };
    const out = await applyMyNestRecipe(c.get("userId"), parseRecipeRef(b.recipe), c.get("apiKeyId") ?? null);
    return c.json({ ...out, state: await getOnboardingState(c.get("userId"), requestBaseUrl(c.req.url)) });
  } catch (err) {
    return fail(c, err);
  }
});

onboardingRoutes.get("/connection", async (c) => {
  try {
    const nestId = c.req.query("nest_id") ?? "";
    if (!nestId) return c.json({ error: "nest_id is required" }, 400);
    await assertCanReadNest(c.get("userId"), nestId);
    return c.json(await connectionEvidence(c.get("userId"), nestId, c.req.query("since")));
  } catch (err) {
    return fail(c, err);
  }
});

onboardingRoutes.post("/distill", async (c) => {
  try {
    const b = ((await c.req.json().catch(() => null)) ?? {}) as { nest_id?: unknown; url?: unknown };
    return await startAsCaller(c, b, { url: b.url });
  } catch (err) {
    return fail(c, err);
  }
});

onboardingRoutes.get("/distill/:jobId", async (c) => {
  try {
    const job = await getDistillJob(c.req.param("jobId"), c.get("userId"));
    if (!job) return c.json({ error: "Not found" }, 404);
    return c.json({ job });
  } catch (err) {
    return fail(c, err);
  }
});

/**
 * The browser entry point for self-serve Slack: hands over to the Surfaces
 * Slack route, which owns every check (toggle, ownership, session binding,
 * rate limit) and the OAuth state. A redirect, not a second implementation.
 */
onboardingRoutes.get("/slack/start", async (c) => {
  const nestId = c.req.query("nest_id") ?? "";
  return c.redirect(`/surfaces/slack/hosted/oauth/self-serve?home_nest_id=${encodeURIComponent(nestId)}`, 302);
});
