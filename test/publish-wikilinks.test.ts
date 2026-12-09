/**
 * PO-1641: a document opened through its public link (`/p/:slug`) renders its
 * `[[wikilinks]]` (and `contextnest://` / `nodes/…` document links) the way the
 * app does, instead of as raw `[[nodes/…|Label]]` markup.
 *
 * The rule: a link becomes an anchor only when its target has its own live,
 * public-mode publish link in the same nest. Anything else renders as the
 * label written in the source and nothing more: never the target's title, its
 * path, an href, or any other sign that it exists.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest } from "./helpers.js";

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let owner: { apiKey: string; userId: string; email: string };
let fernhill: string;
let other: string;
let pricingSlug: string;
let launchSlug: string;
let launchHtml: string;

const SECRET_TITLE = "Board Notes: confidential acquisition";

async function doc(nestId: string, title: string, content: string) {
  const res = await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, { title, content }, owner.apiKey);
  expect(res.status).toBeLessThan(300);
}

async function publish(nestId: string, nodeId: string, extra: Record<string, unknown> = {}) {
  const res = await jsonRequest(
    app,
    "POST",
    `/nests/${nestId}/publications`,
    { node_id: nodeId, access_mode: "public", ...extra },
    owner.apiKey,
  );
  expect(res.status).toBe(201);
  return res.data.publish as { id: string; slug: string };
}

/** The rendered document body, without the page chrome around it. */
function mainOf(html: string): string {
  const m = html.match(/<main>([\s\S]*?)<\/main>/);
  return m ? m[1] : html;
}

beforeAll(async () => {
  env = setupTestEnv();
  app = await createTestApp("key");
  owner = await registerUser(app, "priya@fernhill.test", "Priya");
  fernhill = (await jsonRequest(app, "POST", "/nests", { name: "Fernhill" }, owner.apiKey)).data.nest.id;
  other = (await jsonRequest(app, "POST", "/nests", { name: "Elsewhere" }, owner.apiKey)).data.nest.id;

  await doc(fernhill, "Pricing", "# Pricing\n\nTiers.");
  await doc(fernhill, SECRET_TITLE.replace(":", ""), "Private.");
  await doc(fernhill, "Partner Brief", "Gated.");
  await doc(fernhill, "Old Deck", "Revoked.");
  await doc(fernhill, "Stale Deck", "Expired.");
  // Same path as a Fernhill draft, but published in another nest.
  await doc(other, "Roadmap", "Elsewhere.");
  await publish(other, "nodes/roadmap");

  await doc(
    fernhill,
    "Launch Plan",
    [
      "# Launch Plan",
      "",
      "EX1 see [[nodes/pricing|our pricing]] first.",
      "",
      "EX2 then ask [[nodes/board-notes-confidential-acquisition|the board]].",
      "",
      "EX3 read [[nodes/partner-brief|the partner brief]].",
      "",
      "EX4 bare [[nodes/pricing]] link.",
      "",
      "EX5a [[nodes/old-deck|old deck]] and EX5b [[nodes/stale-deck|stale deck]].",
      "",
      "EX6 [the notes](contextnest://nodes/board-notes-confidential-acquisition) here.",
      "",
      "EX7 code `[[nodes/pricing|kept]]` stays.",
      "",
      "EX8 [[nodes/roadmap|the roadmap]] too.",
      "",
      "EX9 a typo [[nodes/no-such-page|nowhere]].",
    ].join("\n"),
  );

  pricingSlug = (await publish(fernhill, "nodes/pricing")).slug;
  await publish(fernhill, "nodes/partner-brief", { access_mode: "code", code: "letmein" });
  const old = await publish(fernhill, "nodes/old-deck");
  await jsonRequest(app, "DELETE", `/nests/${fernhill}/publications/${old.id}`, undefined, owner.apiKey);
  await publish(fernhill, "nodes/stale-deck", { expires_at: new Date(Date.now() - 60_000).toISOString() });
  launchSlug = (await publish(fernhill, "nodes/launch-plan")).slug;

  const res = await app.request(`/p/${launchSlug}`);
  expect(res.status).toBe(200);
  launchHtml = await res.text();
});

afterAll(() => env.cleanup());

describe("PO-1641: wikilinks on a published page", () => {
  it("never shows raw [[…]] markup outside code", () => {
    const body = mainOf(launchHtml).replace(/<code>[\s\S]*?<\/code>/g, "");
    expect(body).not.toContain("[[");
    expect(body).not.toContain("]]");
  });

  it("EX-1: a target with its own public link is a link to that page", () => {
    expect(mainOf(launchHtml)).toContain(`<a href="/p/${pricingSlug}">our pricing</a>`);
  });

  it("EX-2 (denied): a non-public target is its written label only, revealing nothing else", () => {
    const body = mainOf(launchHtml);
    expect(body).toContain("EX2 then ask the board.");
    expect(launchHtml).not.toContain("confidential");
    expect(launchHtml).not.toContain("board-notes");
    expect(launchHtml).not.toContain("Board Notes");
  });

  it("EX-3 (denied): a target behind a passcode is not linked", () => {
    expect(mainOf(launchHtml)).toContain("EX3 read the partner brief.");
  });

  it("EX-4: an unaliased link shows the text as written, not the page title", () => {
    expect(mainOf(launchHtml)).toContain(`EX4 bare <a href="/p/${pricingSlug}">pricing</a> link.`);
  });

  it("EX-5 (denied): a revoked or expired link is not linked", () => {
    expect(mainOf(launchHtml)).toContain("EX5a old deck and EX5b stale deck.");
  });

  it("EX-6 (denied): a contextnest:// link to a private doc keeps only its label", () => {
    expect(mainOf(launchHtml)).toContain("EX6 the notes here.");
    expect(launchHtml).not.toContain("contextnest://");
  });

  it("EX-7: a wikilink inside code is left as written", () => {
    expect(mainOf(launchHtml)).toContain("<code>[[nodes/pricing|kept]]</code>");
  });

  it("EX-8 (denied): a public page in another nest is never linked", () => {
    expect(mainOf(launchHtml)).toContain("EX8 the roadmap too.");
  });

  it("a typo is plain text, not a dead link", () => {
    expect(mainOf(launchHtml)).toContain("EX9 a typo nowhere.");
  });

  it("keeps the body's own heading as the page's one title", () => {
    expect(mainOf(launchHtml)).toMatch(/^<h1[^>]*>Launch Plan<\/h1>/);
  });

  it("the sandboxed /view render resolves the same way, and opens a link in a new tab, not inside the comment frame", async () => {
    const res = await app.request(`/p/${launchSlug}/view`);
    const html = await res.text();
    expect(html).toContain(`<a target="_blank" rel="noopener" href="/p/${pricingSlug}">our pricing</a>`);
    expect(html).not.toContain("confidential");
    // The unframed page keeps a plain link.
    expect(launchHtml).toContain(`<a href="/p/${pricingSlug}">our pricing</a>`);
  });
});
