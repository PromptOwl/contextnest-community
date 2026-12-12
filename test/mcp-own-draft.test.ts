/**
 * MCP context_my_drafts { id } hands an author their OWN unapproved draft.
 *
 * Under stewardship an unapproved body never reaches AI — but that left an
 * author fixing their draft through an agent editing blind: context_get
 * refuses a never-approved draft, and serves the older approved text once one
 * exists. The author can now ask for the working copy explicitly; everyone
 * else (owner and stewards included) is refused. Once a version is approved,
 * context_get stays approved-only even for the author. A never-approved draft
 * is served by context_get to members, as the UI does (PO-1493).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  setupTestEnv,
  createTestApp,
  jsonRequest,
  registerUser,
  authed,
  resetAuthRateLimit,
} from "./helpers";

const MCP_HEADERS = {
  "Content-Type": "application/json",
  Accept: "application/json, text/event-stream",
};
let rpcId = 1;

async function callTool(
  app: any,
  nestId: string,
  apiKey: string,
  name: string,
  args: Record<string, unknown>,
) {
  const res = await app.request(`/nests/${nestId}/mcp`, {
    method: "POST",
    headers: { ...MCP_HEADERS, ...authed(apiKey) },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: rpcId++,
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
  const ct = res.headers.get("content-type") || "";
  return ct.includes("application/json")
    ? (await res.json()).result
    : JSON.parse(
        (await res.text())
          .split("\n")
          .find((l) => l.startsWith("data: "))!
          .slice("data: ".length),
      ).result;
}

const textOf = (r: any): string => (r?.content ?? []).map((c: any) => c.text ?? "").join("\n");

describe("MCP context_my_drafts: reading back the author's own draft", () => {
  let env: ReturnType<typeof setupTestEnv>;
  let app: any;
  let owner: { apiKey: string; userId: string };
  let writer: { apiKey: string; userId: string };
  let reviewer: { apiKey: string; userId: string };
  let stranger: { apiKey: string; userId: string };
  let nestId: string;

  beforeAll(async () => {
    env = setupTestEnv();
    app = await createTestApp("key");
    owner = await registerUser(app, "owner@acme.com", "Owner");
    writer = await registerUser(app, "writer@acme.com", "Writer");
    reviewer = await registerUser(app, "reviewer@acme.com", "Reviewer");
    // /auth/register allows 3 per IP per hour; this is the 4th.
    await resetAuthRateLimit();
    stranger = await registerUser(app, "stranger@acme.com", "Stranger");

    const { data } = await jsonRequest(app, "POST", "/nests", { name: "Draft Vault" }, owner.apiKey);
    nestId = data.nest.id;
    for (const email of ["writer@acme.com", "reviewer@acme.com"]) {
      await jsonRequest(
        app,
        "POST",
        `/nests/${nestId}/collaborators`,
        { email, permission: "write" },
        owner.apiKey,
      );
    }
    const nestPath = join(env.dataDir, "nests", nestId);
    mkdirSync(nestPath, { recursive: true });
    writeFileSync(
      join(nestPath, "stewards.yaml"),
      `nest:
  - email: reviewer@acme.com, role: reviewer, can_approve: true
`,
    );
    await jsonRequest(app, "POST", `/nests/${nestId}/stewards/sync`, {}, owner.apiKey);
  });

  afterAll(() => env.cleanup());

  it("author reads a never-approved draft; my_drafts refuses even the nest owner", async () => {
    const created = await jsonRequest(
      app,
      "POST",
      `/nests/${nestId}/nodes`,
      { title: "Fresh Draft", content: "unapproved words" },
      writer.apiKey,
    );
    expect(created.status).toBe(201);

    const mine = await callTool(app, nestId, writer.apiKey, "context_my_drafts", { id: "nodes/fresh-draft" });
    expect(mine.isError).toBeFalsy();
    expect(textOf(mine)).toContain("unapproved words");
    expect(textOf(mine)).toContain("your unapproved draft");

    // Never approved: context_get serves the draft to a member (PO-1493).
    const plainGet = await callTool(app, nestId, writer.apiKey, "context_get", { id: "nodes/fresh-draft" });
    expect(plainGet.isError).toBeFalsy();
    expect(textOf(plainGet)).toContain("unapproved words");

    const theirs = await callTool(app, nestId, owner.apiKey, "context_my_drafts", { id: "nodes/fresh-draft" });
    expect(theirs.isError).toBe(true);
    expect(textOf(theirs)).not.toContain("unapproved words");
  });

  it("PO-1493: owner gets and submits a never-approved draft; search and non-members don't see it", async () => {
    await jsonRequest(
      app,
      "POST",
      `/nests/${nestId}/nodes`,
      { title: "Owner Draft", content: "owner-only words" },
      writer.apiKey,
    );
    // EX-1: the owner reads the draft by id, marked as a draft.
    const got = await callTool(app, nestId, owner.apiKey, "context_get", { id: "nodes/owner-draft" });
    expect(got.isError).toBeFalsy();
    expect(textOf(got)).toContain("owner-only words");
    expect(textOf(got)).toMatch(/Status:\*\* draft/);

    // EX-4: search never serves the draft body.
    const found = await callTool(app, nestId, owner.apiKey, "context_search", { query: "owner-only" });
    expect(textOf(found)).not.toContain("owner-only words");

    // EX-5: a signed-in non-member gets a miss, no body.
    const denied = await callTool(app, nestId, stranger.apiKey, "context_get", { id: "nodes/owner-draft" });
    expect(textOf(denied)).not.toContain("owner-only words");

    // EX-3: the owner sends it to review.
    const sub = await callTool(app, nestId, owner.apiKey, "context_submit_review", { id: "nodes/owner-draft" });
    expect(sub.isError).toBeFalsy();
    expect(textOf(sub)).toMatch(/Submitted/);
  });

  it("author reads their edit past the approved version; context_get and others stay approved", async () => {
    await jsonRequest(
      app,
      "POST",
      `/nests/${nestId}/nodes`,
      { title: "Living Doc", content: "approved text" },
      writer.apiKey,
    );
    await jsonRequest(app, "POST", `/nests/${nestId}/nodes/nodes/living-doc/submit-review`, {}, writer.apiKey);
    const approve = await jsonRequest(
      app,
      "POST",
      `/nests/${nestId}/nodes/nodes/living-doc/approve`,
      {},
      reviewer.apiKey,
    );
    expect(approve.status).toBe(200);

    const edit = await jsonRequest(
      app,
      "PATCH",
      `/nests/${nestId}/nodes/nodes/living-doc`,
      { content: "fixed text" },
      writer.apiKey,
    );
    expect(edit.status).toBe(200);

    const mine = await callTool(app, nestId, writer.apiKey, "context_my_drafts", { id: "nodes/living-doc" });
    expect(textOf(mine)).toContain("fixed text");
    expect(textOf(mine)).toMatch(/AI readers still get approved v\d+/);

    // The author's plain context_get still serves the approved text.
    const plainGet = await callTool(app, nestId, writer.apiKey, "context_get", { id: "nodes/living-doc" });
    expect(textOf(plainGet)).toContain("approved text");
    expect(textOf(plainGet)).not.toContain("fixed text");

    // Owner and steward can't pull someone else's draft through this door.
    for (const key of [owner.apiKey, reviewer.apiKey]) {
      const r = await callTool(app, nestId, key, "context_my_drafts", { id: "nodes/living-doc" });
      expect(r.isError).toBe(true);
      expect(textOf(r)).not.toContain("fixed text");
    }
  });

  it("author revising a pending submission over MCP reads back the revision", async () => {
    await jsonRequest(
      app,
      "POST",
      `/nests/${nestId}/nodes`,
      { title: "Submitted Doc", content: "as submitted" },
      writer.apiKey,
    );
    await jsonRequest(app, "POST", `/nests/${nestId}/nodes/nodes/submitted-doc/submit-review`, {}, writer.apiKey);

    const upd = await callTool(app, nestId, writer.apiKey, "context_update", {
      id: "nodes/submitted-doc",
      content: "revised after submit",
    });
    expect(upd.isError).toBeFalsy();

    const mine = await callTool(app, nestId, writer.apiKey, "context_my_drafts", { id: "nodes/submitted-doc" });
    expect(textOf(mine)).toContain("revised after submit");
    expect(textOf(mine)).toContain("pending_review");

    // Still locked for a teammate, and still unreadable by their agent.
    const lockedEdit = await callTool(app, nestId, owner.apiKey, "context_update", {
      id: "nodes/submitted-doc",
      content: "teammate edit",
    });
    expect(lockedEdit.isError).toBe(true);
    const theirs = await callTool(app, nestId, owner.apiKey, "context_my_drafts", { id: "nodes/submitted-doc" });
    expect(textOf(theirs)).not.toContain("revised after submit");
  });

  it("a rejected draft reads back as the author's working copy, by title too", async () => {
    await jsonRequest(
      app,
      "POST",
      `/nests/${nestId}/nodes`,
      { title: "Bounced Doc", content: "needs another pass" },
      writer.apiKey,
    );
    await jsonRequest(app, "POST", `/nests/${nestId}/nodes/nodes/bounced-doc/submit-review`, {}, writer.apiKey);
    const reject = await jsonRequest(
      app,
      "POST",
      `/nests/${nestId}/nodes/nodes/bounced-doc/reject`,
      { note: "tighten the intro" },
      reviewer.apiKey,
    );
    expect(reject.status).toBe(200);

    const byTitle = await callTool(app, nestId, writer.apiKey, "context_my_drafts", { title: "Bounced Doc" });
    expect(byTitle.isError).toBeFalsy();
    expect(textOf(byTitle)).toContain("needs another pass");
    // A send-back leaves the author's draft (#768 W-3).
    expect(textOf(byTitle)).toMatch(/draft|sent back/i);

    // PO-1493 EX-6: the reviewer and the reason show in the version history.
    const history = await callTool(app, nestId, writer.apiKey, "context_versions", { id: "nodes/bounced-doc" });
    expect(textOf(history)).toMatch(/changes requested by reviewer@acme\.com: "tighten the intro"/);
  });

  it("is refused on a nest without stewardship (context_get already serves the live text)", async () => {
    const { data } = await jsonRequest(app, "POST", "/nests", { name: "Open Vault" }, writer.apiKey);
    const openNest = data.nest.id;
    await jsonRequest(app, "PATCH", `/nests/${openNest}/settings`, { stewardship_enabled: false }, writer.apiKey);
    await jsonRequest(app, "POST", `/nests/${openNest}/nodes`, { title: "Open Doc", content: "live text" }, writer.apiKey);

    const r = await callTool(app, openNest, writer.apiKey, "context_my_drafts", { id: "nodes/open-doc" });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain("context_get");
    const get = await callTool(app, openNest, writer.apiKey, "context_get", { id: "nodes/open-doc" });
    expect(textOf(get)).toContain("live text");
  });

  // Last: downgrades the writer for the rest of the file.
  it("an author who lost edit rights can no longer read the draft back", async () => {
    await jsonRequest(
      app,
      "POST",
      `/nests/${nestId}/nodes`,
      { title: "Orphaned Draft", content: "written before the downgrade" },
      writer.apiKey,
    );
    const before = await callTool(app, nestId, writer.apiKey, "context_my_drafts", { id: "nodes/orphaned-draft" });
    expect(textOf(before)).toContain("written before the downgrade");

    const collabs = await jsonRequest(app, "GET", `/nests/${nestId}/collaborators`, undefined, owner.apiKey);
    const row = (collabs.data.collaborators ?? collabs.data).find((c: any) => c.email === "writer@acme.com");
    const down = await jsonRequest(
      app,
      "PATCH",
      `/nests/${nestId}/collaborators/${row.id}`,
      { permission: "read" },
      owner.apiKey,
    );
    expect(down.status).toBe(200);

    const after = await callTool(app, nestId, writer.apiKey, "context_my_drafts", { id: "nodes/orphaned-draft" });
    expect(after.isError).toBe(true);
    expect(textOf(after)).not.toContain("written before the downgrade");
  });
});
