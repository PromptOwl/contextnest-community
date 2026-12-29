/**
 * PO-1636 (red-team follow-up, 2026-12-07): reading every document in a nest
 * is not reading every chat. Three whole-nest views took the `readsWholeNest`
 * shortcut past the chat member rule and told a nest member about direct
 * messages and private channels they are not in:
 *
 *   GET /nests/:id/comment-counts        the DM's and the channel's ids, with message counts
 *   GET /nests/:id/export?format=bundle  the DM node (both names), the private channel file, their history
 *   GET /nests/:id/folders               the conversations/channels folder counts
 *
 * Wendy writes to the nest and is in neither the DM nor #secret. Alice is in
 * both and keeps them.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import JSZip from "jszip";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, authed, resetAuthRateLimit } from "./helpers.js";
import { flushAccessLog } from "../src/governance/access-log.js";
import { getDb } from "../src/db/client.js";
import { handleToolCall } from "../src/mcp/tools.js";
import { engineCache } from "../src/nodes/engine.js";

type User = { apiKey: string; userId: string; email: string };

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let owner: User;
let alice: User; // in the DM and #secret
let wendy: User; // write collaborator, in neither
let nestId: string;
let dmId: string;
const SECRET = "nodes/channels/secret";
const GENERAL = "nodes/channels/general";
const PLAN = "nodes/launch-plan";
const enc = encodeURIComponent;

const get = (u: User, path: string) => jsonRequest(app, "GET", `/nests/${nestId}${path}`, undefined, u.apiKey);

async function bundle(u: User, qs = ""): Promise<Record<string, string>> {
  const res = await app.request(`/nests/${nestId}/export?format=bundle${qs}`, { headers: authed(u.apiKey) });
  expect(res.status).toBe(200);
  const zip = await JSZip.loadAsync(await res.arrayBuffer());
  const out: Record<string, string> = {};
  for (const e of Object.values(zip.files)) if (!e.dir) out[e.name] = await e.async("string");
  return out;
}

const folderCount = (folders: Array<{ path: string; count: number }>, path: string) => folders.find((f) => f.path === path)?.count;

beforeAll(async () => {
  env = setupTestEnv();
  process.env.TEAM_CHAT_ENABLED = "true";
  app = await createTestApp("key", { ownerEmail: "olivia@po1636b.test" });
  owner = await registerUser(app, "olivia@po1636b.test", "Olivia Owner");
  alice = await registerUser(app, "alice@po1636b.test", "Alice Example");
  await resetAuthRateLimit();
  wendy = await registerUser(app, "wendy@po1636b.test", "Wendy Writer");
  nestId = (await jsonRequest(app, "POST", "/nests", { name: "Team" }, owner.apiKey)).data.nest.id;
  for (const u of [alice, wendy]) {
    const r = await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: u.email, permission: "write" }, owner.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
  }
  const plan = await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, { title: "Launch Plan", content: "# Plan" }, owner.apiKey);
  expect(plan.status, JSON.stringify(plan.data)).toBe(201);
  expect((await jsonRequest(app, "POST", `/nests/${nestId}/channels`, { name: "general", purpose: "General" }, owner.apiKey)).status).toBeLessThan(300);
  const secret = await jsonRequest(app, "POST", `/nests/${nestId}/channels`, { name: "secret", private: true, purpose: "Need to know" }, alice.apiKey);
  expect(secret.status, JSON.stringify(secret.data)).toBeLessThan(300);
  const dm = await jsonRequest(app, "POST", `/nests/${nestId}/conversations`, { members: [owner.email] }, alice.apiKey);
  expect(dm.status, JSON.stringify(dm.data)).toBe(201);
  dmId = dm.data.conversation.id;
  // A message in each place, so each has a comment count.
  for (const [id, body] of [
    [dmId, "between us two"],
    [SECRET, "keep this quiet"],
    [GENERAL, "hello all"],
    [PLAN, "looks good"],
  ] as const) {
    const r = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${enc(id)}/annotations`, { body }, alice.apiKey);
    expect(r.status, `${id} ${JSON.stringify(r.data)}`).toBeLessThan(300);
  }
}, 300_000);

afterAll(async () => {
  delete process.env.TEAM_CHAT_ENABLED;
  await env.cleanup();
});

describe("PO-1636 denied: GET /comment-counts to a nest member who is not in the DM or the private channel", () => {
  it("names neither, and keeps the public channel and the document", async () => {
    const r = await get(wendy, "/comment-counts");
    expect(r.status).toBe(200);
    const ids = Object.keys(r.data.counts);
    expect(ids).not.toContain(dmId);
    expect(ids).not.toContain(SECRET);
    expect(ids).toContain(GENERAL);
    expect(ids).toContain(PLAN);
  });

  it("their own member still gets both", async () => {
    const ids = Object.keys((await get(alice, "/comment-counts")).data.counts);
    expect(ids).toEqual(expect.arrayContaining([dmId, SECRET, GENERAL, PLAN]));
  });
});

describe("PO-1636 denied: GET /export?format=bundle to the same member", () => {
  it("the zip holds neither the DM nor the private channel: no file, no history, no name", async () => {
    const files = await bundle(wendy, "&includeDrafts=1");
    const names = Object.keys(files);
    const dmSlug = dmId.split("/").pop()!;
    expect(names.filter((n) => n.includes(dmSlug))).toEqual([]);
    expect(names.filter((n) => n.includes("channels/secret"))).toEqual([]);
    for (const leak of [dmId, dmSlug, "Olivia Owner, Alice Example", "Need to know", "channels/secret"]) {
      expect(names.filter((n) => files[n].includes(leak)), leak).toEqual([]);
    }
    // What she may read still travels, with its history.
    expect(names).toContain(`${PLAN}.md`);
    expect(names).toContain(`${GENERAL}.md`);
    expect(names.some((n) => n.includes(".versions") && n.includes("launch-plan"))).toBe(true);
    // And it still imports.
    const imp = await jsonRequest(app, "POST", "/nests/import", { name: "Copy", files: names.map((path) => ({ path, content: files[path] })) }, wendy.apiKey);
    expect(imp.status, JSON.stringify(imp.data)).toBe(201);
    const list = await jsonRequest(app, "GET", `/nests/${imp.data.nest.id}/nodes`, undefined, wendy.apiKey);
    expect(list.data.nodes.map((n: { id: string }) => n.id)).toContain(PLAN);
  }, 60_000);

  it("their own member still exports both", async () => {
    const names = Object.keys(await bundle(alice, "&includeDrafts=1"));
    expect(names).toContain(`${dmId}.md`);
    expect(names).toContain(`${SECRET}.md`);
  });

  it("says the checkpoint chain was left out, and only then", async () => {
    const head = async (u: User) =>
      (await app.request(`/nests/${nestId}/export?format=bundle`, { headers: authed(u.apiKey) })).headers.get("X-Bundle-Checkpoints");
    expect(await head(wendy)).toBe("omitted");
    expect(await head(alice)).toBeNull(); // in every chat: the full bundle
  });

  it("the export is still in the access log", async () => {
    await bundle(wendy);
    await flushAccessLog();
    const rows = await getDb().all(
      "SELECT 1 FROM node_access_events WHERE nest_id = ? AND action = 'export' AND user_email = ?",
      [nestId, wendy.email],
    );
    expect(rows.length).toBeGreaterThan(0);
  });
});

describe("PO-1636 denied: GET /folders counts to the same member", () => {
  it("counts only what she can open: no conversations folder, one channel", async () => {
    const r = await get(wendy, "/folders");
    expect(r.status).toBe(200);
    expect(folderCount(r.data.folders, "conversations") ?? 0).toBe(0);
    expect(folderCount(r.data.folders, "channels")).toBe(1);
  });

  it("their own member counts both", async () => {
    const r = await get(alice, "/folders");
    expect(folderCount(r.data.folders, "conversations")).toBe(1);
    expect(folderCount(r.data.folders, "channels")).toBe(2);
  });
});

describe("po-1998 access: the census `recent` list and tags for the same member", () => {
  it("EX-8 names neither the DM nor the private channel, and offers no tag used only there", async () => {
    const { tags } = (await get(alice, `/nodes/${SECRET}`)).data.node;
    const tagged = await jsonRequest(app, "PATCH", `/nests/${nestId}/nodes/${SECRET}`, { tags: [...tags, "#hush-hush"] }, alice.apiKey);
    expect(tagged.status, JSON.stringify(tagged.data)).toBeLessThan(300);
    const census = async (u: User) => (await get(u, "/census")).data.census;

    const member = await census(alice);
    expect(member.recent.map((r: { id: string }) => r.id)).toEqual(expect.arrayContaining([dmId, SECRET, PLAN]));
    expect(Object.keys(member.tags)).toContain("#hush-hush");

    const hers = await census(wendy);
    expect(hers.recent.map((r: { id: string }) => r.id).sort()).toEqual([GENERAL, PLAN]);
    expect(Object.keys(hers.tags)).not.toContain("#hush-hush");
  });
});

// Recording 04 (2026-12-07): Sam, an editor not in Fernhill's DM, still got an
// EMPTY "Conversations" folder in the tree — there only because a DM exists.
// A chat container folder the caller can read nothing in is left out
// entirely, as if it did not exist; same for channels/.
describe("PO-1636 denied: the folder tree does not name an empty chat folder", () => {
  let quietId: string;
  const paths = (folders: Array<{ path: string }>) => folders.map((f) => f.path);
  const trees = async (u: User, nest: string): Promise<string[][]> => {
    const out: string[][] = [];
    for (const qs of ["/folders", "/folders?recursive=0", "/census"]) {
      const r = await jsonRequest(app, "GET", `/nests/${nest}${qs}`, undefined, u.apiKey);
      expect(r.status, `${qs} ${JSON.stringify(r.data)}`).toBe(200);
      out.push(paths(qs === "/census" ? r.data.census.folders : r.data.folders));
    }
    return out;
  };

  beforeAll(async () => {
    // A nest whose only chat is a DM and a private channel Wendy is in neither of.
    quietId = (await jsonRequest(app, "POST", "/nests", { name: "Quiet" }, owner.apiKey)).data.nest.id;
    for (const u of [alice, wendy]) {
      const r = await jsonRequest(app, "POST", `/nests/${quietId}/collaborators`, { email: u.email, permission: "write" }, owner.apiKey);
      expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
    }
    expect((await jsonRequest(app, "POST", `/nests/${quietId}/nodes`, { title: "Notes", content: "# Notes" }, owner.apiKey)).status).toBe(201);
    const ch = await jsonRequest(app, "POST", `/nests/${quietId}/channels`, { name: "hush", private: true, purpose: "Need to know" }, alice.apiKey);
    expect(ch.status, JSON.stringify(ch.data)).toBeLessThan(300);
    const dm = await jsonRequest(app, "POST", `/nests/${quietId}/conversations`, { members: [owner.email] }, alice.apiKey);
    expect(dm.status, JSON.stringify(dm.data)).toBe(201);
  }, 60_000);

  it("/folders, /folders?recursive=0 and /census leave out conversations/ and channels/ for her", async () => {
    for (const tree of await trees(wendy, quietId)) {
      expect(tree).not.toContain("conversations");
      expect(tree).not.toContain("channels");
    }
  });

  it("in the first nest she keeps channels/ (she reads #general) but not conversations/", async () => {
    for (const tree of await trees(wendy, nestId)) {
      expect(tree).not.toContain("conversations");
      expect(tree).toContain("channels");
    }
  });

  it("their own member still gets both folders, everywhere", async () => {
    for (const tree of await trees(alice, quietId)) {
      expect(tree).toEqual(expect.arrayContaining(["conversations", "channels"]));
    }
  });
});

describe("PO-1636 denied: the structure compliance report to the same member", () => {
  // Rules a DM (a uuid file) and a channel (a plain name) both break.
  const RULES = {
    structure: { enforce: false, closed: false },
    folders: { conversations: { file_name: "{date}-{slug}" }, channels: { file_name: "{date}-{slug}" } },
  };
  const reports = async (u: User): Promise<string[][]> => {
    const read = await get(u, "/structure?report=1");
    expect(read.status, JSON.stringify(read.data)).toBe(200);
    const check = await jsonRequest(app, "POST", `/nests/${nestId}/structure/check`, { report: true }, u.apiKey);
    expect(check.status, JSON.stringify(check.data)).toBe(200);
    return [read.data.violations, check.data.report.violations].map((vs) => vs.map((v: { path: string }) => v.path));
  };

  it("names neither the DM nor the private channel, in the report or in the count a save returns", async () => {
    const put = await jsonRequest(app, "PUT", `/nests/${nestId}/structure`, RULES, owner.apiKey);
    expect(put.status, JSON.stringify(put.data)).toBe(200);
    const dmPath = dmId.replace(/^nodes\//, "");
    for (const paths of await reports(wendy)) {
      expect(paths).toContain("channels/general");
      expect(paths).not.toContain(dmPath);
      expect(paths).not.toContain("channels/secret");
    }
    // Olivia is in the DM, not in #secret: her count is her report's.
    const [mine] = await reports(owner);
    expect(mine).toContain(dmPath);
    expect(mine).not.toContain("channels/secret");
    const again = await jsonRequest(app, "PUT", `/nests/${nestId}/structure`, RULES, owner.apiKey);
    expect(again.data.violations).toBe(mine.length);
  });

  it("their own member still sees both", async () => {
    for (const paths of await reports(alice)) {
      expect(paths).toEqual(expect.arrayContaining([dmId.replace(/^nodes\//, ""), "channels/secret", "channels/general"]));
    }
  });

  it("a closed structure does not name the conversations folder to her either", async () => {
    // conversations/ is not declared, so the folder itself breaks the rules.
    const closed = { structure: { enforce: false, closed: true }, folders: { channels: { file_name: "{slug}" } } };
    const put = await jsonRequest(app, "PUT", `/nests/${nestId}/structure`, closed, owner.apiKey);
    expect(put.status, JSON.stringify(put.data)).toBe(200);
    const chat = (paths: string[]) => paths.filter((p) => p === "conversations" || p.startsWith("conversations/"));
    for (const paths of await reports(wendy)) expect(chat(paths)).toEqual([]);
    for (const paths of await reports(alice)) expect(chat(paths)).not.toEqual([]);
    expect((await jsonRequest(app, "PUT", `/nests/${nestId}/structure`, RULES, owner.apiKey)).status).toBe(200);
  });
});

describe("PO-1636 denied: MCP context_overview to the same member", () => {
  const overview = async (u: User): Promise<string> => {
    const res = await app.request(`/nests/${nestId}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...authed(u.apiKey) },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "context_overview", arguments: {} } }),
    });
    return res.text();
  };

  it("does not count the DM and the private channel as nodes withheld from her", async () => {
    const text = await overview(wendy);
    expect(text).toContain("Launch Plan");
    expect(text).not.toContain("not visible to you");
    expect(text).not.toContain(dmId);
    expect(text).not.toContain("channels/secret");
  });

  it("nor to a narrowed reader: a public reader of a public nest is not told its chats exist", async () => {
    const open = (await jsonRequest(app, "POST", "/nests", { name: "Open" }, owner.apiKey)).data.nest.id;
    expect((await jsonRequest(app, "POST", `/nests/${open}/collaborators`, { email: alice.email, permission: "write" }, owner.apiKey)).status).toBeLessThan(300);
    expect((await jsonRequest(app, "POST", `/nests/${open}/nodes`, { title: "Open Notes", content: "# Notes" }, owner.apiKey)).status).toBe(201);
    expect((await jsonRequest(app, "POST", `/nests/${open}/channels`, { name: "hush", private: true, purpose: "Need to know" }, alice.apiKey)).status).toBeLessThan(300);
    expect((await jsonRequest(app, "POST", `/nests/${open}/conversations`, { members: [owner.email] }, alice.apiKey)).status).toBe(201);
    const vis = await jsonRequest(app, "PATCH", `/nests/${open}/visibility`, { visibility: "public", acknowledge_public: true }, owner.apiKey);
    expect(vis.status, JSON.stringify(vis.data)).toBeLessThan(300);
    await resetAuthRateLimit();
    const stranger = await registerUser(app, "stranger@po1636b.test", "Stranger"); // never a collaborator
    const { storage, query, versions } = await (engineCache as any).get(open);
    const text = (await handleToolCall("context_overview", {}, {
      storage, queryEngine: query, versionManager: versions, nestId: open, userId: stranger.userId, userEmail: stranger.email,
    } as any)) as unknown;
    const out = JSON.stringify(text);
    expect(out).toContain("Open Notes");
    expect(out).not.toContain("not visible to you");
  }, 60_000);
});
