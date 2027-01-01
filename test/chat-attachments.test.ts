/**
 * PO-2017: people can attach a file to a chat message.
 *
 * Who may upload, see and open a file is the ticket's access table: the
 * members of the channel or conversation, nobody else. Every "hidden" case
 * first proves that a member CAN open the file, so a 404 here is a refusal
 * and not a missing route.
 *
 * EX-3's other half (the refusal is shown and the typed text stays) is e2e:
 * tests/features/chat-attachments.
 */
import { existsSync, readdirSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit, authed } from "./helpers.js";

type Who = { apiKey: string };
type User = Who & { userId: string; email: string; cookie: string };
type Attachment = { id: string; name: string; type: string; size: number };

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let db: any;
let sadie: User; // server admin, never added to a nest
let olivia: User; // nest owner
let adam: User; // admin collaborator
let dana: User; // READ collaborator, member of #leads
let wes: User; // write collaborator, member of #leads
let vic: User; // read collaborator, outside #leads
let gina: User; // a share on one document, nothing else
let carl: User; // a share on the #ops channel node, nothing else
let stranger: User; // no access; owns another nest
let nestId: string;
let pubNestId: string; // public (or org-visible), nobody added
let otherNestId: string; // Dana is a member here too

const OPS = "nodes/channels/ops";
const LEADS = "nodes/channels/leads"; // private: Olivia, Dana, Wes
const UNKNOWN_ID = "00000000-0000-4000-8000-000000000000";
const MB = 1024 * 1024;
const enc = encodeURIComponent;
const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms));

// 1x1 transparent PNG.
const PNG = new Uint8Array(
  Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"),
);
const PDF = new TextEncoder().encode("%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n");
const bigFile = (size: number, head: Uint8Array) => {
  const bytes = new Uint8Array(size);
  bytes.set(head);
  return bytes;
};

// ─── helpers ────────────────────────────────────────────────────────────

const must = async (p: Promise<{ status: number; data: any }>) => {
  const r = await p;
  expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
  return r.data;
};

type UploadOpts = { node?: string; nest?: string; name?: string; bytes?: Uint8Array; type?: string; headers?: Record<string, string> };

async function upload(u: Who, { node = OPS, nest = nestId, name = "chart.png", bytes = PNG, type = "image/png", headers = {} }: UploadOpts = {}) {
  const form = new FormData();
  form.append("file", new File([bytes], name, { type }));
  const res: Response = await app.request(`/nests/${nest}/chat/attachments?conversation=${enc(node)}`, {
    method: "POST",
    headers: { ...authed(u.apiKey), ...headers },
    body: form,
  });
  const text = await res.text();
  let data: any;
  try {
    data = JSON.parse(text);
  } catch {
    data = { raw: text };
  }
  return { status: res.status, data };
}

/** Upload that must succeed → the attachment. */
async function uploaded(u: Who, opts: UploadOpts = {}): Promise<Attachment> {
  const r = await upload(u, opts);
  expect(r.status, `POST chat/attachments: ${JSON.stringify(r.data)}`).toBe(201);
  return r.data.attachment;
}

const fileRoute = (id: string, nest = nestId) => `/nests/${nest}/chat/attachments/${id}`;

async function get(u: Who, id: string, headers: Record<string, string> = {}, nest = nestId, method = "GET") {
  const res: Response = await app.request(fileRoute(id, nest), { method, headers: { ...authed(u.apiKey), ...headers } });
  const bytes = new Uint8Array(await res.arrayBuffer());
  return { status: res.status, headers: res.headers, bytes, text: Buffer.from(bytes).toString("utf8") };
}

/** The file is hidden: 404, and the same answer this caller gets for an id that never existed. */
async function expectHidden(u: Who, id: string, label: string, nest = nestId) {
  const real = await get(u, id, {}, nest);
  const unknown = await get(u, UNKNOWN_ID, {}, nest);
  expect(real.status, `${label}: ${real.text}`).toBe(404);
  expect({ status: unknown.status, text: unknown.text }, `${label}: a real id reads like an unknown one`).toEqual({ status: real.status, text: real.text });
  expect((await get(u, id, {}, nest, "HEAD")).status, `${label}: HEAD`).toBe(404);
}

const post = (u: Who, body: string, attachments?: unknown, node = OPS, nest = nestId) =>
  jsonRequest(app, "POST", `/nests/${nest}/nodes/${enc(node)}/annotations`, { body, ...(attachments === undefined ? {} : { attachments }) }, u.apiKey);
const replyTo = (u: Who, threadId: string, body: string, attachments?: unknown, node = OPS, nest = nestId) =>
  jsonRequest(app, "POST", `/nests/${nest}/nodes/${enc(node)}/annotations/${threadId}/comments`, { body, ...(attachments === undefined ? {} : { attachments }) }, u.apiKey);

/** Upload a file and send it → the message and its file. */
async function sendFile(u: Who, body: string, opts: UploadOpts = {}) {
  const file = await uploaded(u, opts);
  const r = await post(u, body, [file.id], opts.node ?? OPS, opts.nest ?? nestId);
  expect(r.status, JSON.stringify(r.data)).toBe(201);
  return { file, threadId: r.data.thread.id as string, messageId: r.data.comment_id as string, response: r.data };
}

const channel = (u: Who, name = "ops", qs = "", nest = nestId) => jsonRequest(app, "GET", `/nests/${nest}/channels/${name}${qs}`, undefined, u.apiKey);
const del = (u: Who, messageId: string, name = "ops") => jsonRequest(app, "DELETE", `/nests/${nestId}/channels/${name}/messages/${messageId}`, undefined, u.apiKey);
const postCount = async (u: Who, name = "ops") => (await must(channel(u, name))).pagination.total as number;

async function mintKey(u: User, label: string, extra: Record<string, unknown>): Promise<Who> {
  const d = await must(jsonRequest(app, "POST", "/auth/keys", { label, ...extra }, u.apiKey));
  return { apiKey: d.api_key };
}

async function callTool(u: Who, name: string, args: Record<string, unknown>) {
  const res: Response = await app.request(`/nests/${nestId}/mcp`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...authed(u.apiKey) },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const raw = await res.text();
  const line = raw.split("\n").find((l) => l.startsWith("data: "));
  const body = JSON.parse(line ? line.slice(6) : raw);
  return {
    text: (body?.result?.content ?? []).map((c: any) => String(c.text ?? "")).join("\n") || String(body?.error?.message ?? ""),
    data: body?.result?.structuredContent,
    isError: body?.result?.isError === true || !!body?.error,
  };
}

async function addPerson(u: User, permission: string, nest = nestId, by: User = olivia) {
  await must(jsonRequest(app, "POST", `/nests/${nest}/collaborators`, { email: u.email, permission }, by.apiKey));
}

async function storedFiles(nest = nestId): Promise<string[]> {
  const { resolveNestPath } = await import("../src/shared/paths.js");
  const dir = join(resolveNestPath(nest), ".chat-files");
  return existsSync(dir) ? readdirSync(dir) : [];
}
const isStored = async (id: string) => (await storedFiles()).some((f) => f.startsWith(`${id}.`));
const row = (id: string) => db.get("SELECT * FROM message_attachments WHERE id = ?", [id]) as Promise<Record<string, any> | undefined>;

/** Move a file's upload time back, in whatever form the row stores it. */
async function backdate(id: string, hours: number) {
  const at = (await row(id))!.created_at;
  let next: unknown;
  if (typeof at === "number") next = at - hours * 3_600_000;
  else {
    const stored = at instanceof Date ? at.toISOString() : String(at);
    const zoned = stored.includes("T");
    const iso = new Date(Date.parse(zoned ? stored : `${stored.replace(" ", "T")}Z`) - hours * 3_600_000).toISOString();
    next = zoned ? iso : iso.replace("T", " ").slice(0, stored.length);
  }
  await db.run("UPDATE message_attachments SET created_at = ? WHERE id = ?", [next, id]);
}

// ─── fixture ────────────────────────────────────────────────────────────

beforeAll(async () => {
  env = setupTestEnv();
  delete process.env.EXPERIMENTAL_AGENT_STREAM;
  process.env.TEAM_CHAT_ENABLED = "true";
  app = await createTestApp("key", { ownerEmail: "sadie@po2017.test" });
  db = (await import("../src/db/client.js")).getDb();
  const people: User[] = [];
  for (const name of ["sadie", "olivia", "adam", "dana", "wes", "vic", "gina", "carl", "stranger"]) {
    await resetAuthRateLimit();
    people.push(await registerUser(app, `${name}@po2017.test`, name[0].toUpperCase() + name.slice(1)));
  }
  [sadie, olivia, adam, dana, wes, vic, gina, carl, stranger] = people;
  await resetAuthRateLimit();

  nestId = (await must(jsonRequest(app, "POST", "/nests", { name: "Team" }, olivia.apiKey))).nest.id;
  pubNestId = (await must(jsonRequest(app, "POST", "/nests", { name: "Open" }, olivia.apiKey))).nest.id;
  otherNestId = (await must(jsonRequest(app, "POST", "/nests", { name: "Elsewhere" }, stranger.apiKey))).nest.id;
  await addPerson(adam, "admin");
  await addPerson(dana, "read");
  await addPerson(wes, "write");
  await addPerson(vic, "read");
  await addPerson(dana, "read", otherNestId, stranger);

  for (const [nest, by] of [[nestId, olivia], [pubNestId, olivia], [otherNestId, stranger]] as const) {
    await must(jsonRequest(app, "POST", `/nests/${nest}/channels`, { name: "ops" }, by.apiKey));
  }
  await must(jsonRequest(app, "POST", `/nests/${nestId}/channels`, { name: "leads", private: true }, olivia.apiKey));
  for (const u of [dana, wes]) await must(jsonRequest(app, "POST", `/nests/${nestId}/channels/leads/members`, { member: u.email }, olivia.apiKey));

  await must(jsonRequest(app, "POST", `/nests/${nestId}/nodes`, { title: "Launch Plan", content: "# Plan" }, olivia.apiKey));
  for (const [u, target] of [[gina, "nodes/launch-plan"], [carl, OPS]] as const) {
    await must(jsonRequest(app, "POST", `/nests/${nestId}/grants`, { target_type: "document", target, email: u.email, role: "write" }, olivia.apiKey));
  }
}, 240_000);

// Uploads are limited per person per minute; no test may use up another's.
beforeEach(() => resetAuthRateLimit());

afterAll(async () => {
  delete process.env.TEAM_CHAT_ENABLED;
  // On Windows a scanner can hold a new file for up to 90 s. env.cleanup()
  // deletes synchronously and would block the worker for that long.
  await rm(join(env.dataDir, "nests"), { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
  await env.cleanup();
}, 240_000);

// ═══════════════════════════════════════════════════════════════════════════

describe("PO-2017 EX-1: a member attaches a file and the channel shows it", () => {
  it("EX-1 Dana, with read access, attaches a PNG and sends: #ops shows it under the message", async () => {
    const file = await uploaded(dana, { name: "chart.png" });
    expect(file).toEqual({ id: expect.any(String), name: "chart.png", type: "image/png", size: PNG.length });
    const sent = await post(dana, "The numbers for today", [file.id]);
    expect(sent.status, JSON.stringify(sent.data)).toBe(201);
    expect(JSON.stringify(sent.data)).toContain(file.id);
    // Another member sees it under that message, and opens the same bytes.
    const p = (await must(channel(vic))).posts.find((x: any) => x.id === sent.data.thread.id);
    expect(p.body).toBe("The numbers for today");
    expect(p.attachments).toEqual([file]);
    const opened = await get(vic, file.id);
    expect(opened.status, opened.text).toBe(200);
    expect(opened.bytes).toEqual(PNG);
  });

  it("EX-1 a message without a file has an empty attachments list", async () => {
    const sent = await must(post(dana, "No file here"));
    const p = (await must(channel(vic))).posts.find((x: any) => x.id === sent.thread.id);
    expect(p.attachments).toEqual([]);
  });

  it("EX-1b a post and a reply may be a file alone; an empty message with no file is refused", async () => {
    const { file, threadId } = await sendFile(dana, "");
    const p = (await must(channel(vic))).posts.find((x: any) => x.id === threadId);
    expect(p.body).toBe("");
    expect(p.attachments).toEqual([file]);

    const second = await uploaded(dana, { name: "reply.png" });
    await must(replyTo(dana, threadId, "", [second.id]));
    const thread = (await must(channel(vic, "ops", `?thread=${threadId}`))).thread;
    expect(thread.replies.map((r: any) => r.attachments)).toEqual([[second]]);

    const before = await postCount(vic);
    for (const attachments of [undefined, []]) {
      expect((await post(dana, "  ", attachments)).status, JSON.stringify(attachments)).toBe(400);
      expect((await replyTo(dana, threadId, "", attachments)).status, JSON.stringify(attachments)).toBe(400);
    }
    expect(await postCount(vic)).toBe(before);
    expect((await must(channel(vic, "ops", `?thread=${threadId}`))).thread.replies).toHaveLength(1);
  });

  it("EX-1b a comment on a document takes no attachment: 400, no comment written, the file stays unsent", async () => {
    const file = await uploaded(dana);
    const doc = "nodes/launch-plan";
    const comment = await must(post(dana, "A plain comment", undefined, doc));
    const comments = async () => (await must(jsonRequest(app, "GET", `/nests/${nestId}/nodes/${enc(doc)}/annotations`, undefined, dana.apiKey))).threads;
    const before = JSON.stringify(await comments());
    for (const body of ["See the file", ""]) {
      expect((await post(dana, body, [file.id], doc)).status, `post "${body}"`).toBe(400);
      expect((await replyTo(dana, comment.thread.id, body, [file.id], doc)).status, `reply "${body}"`).toBe(400);
    }
    expect(JSON.stringify(await comments())).toBe(before);
    await must(post(dana, "Sent where files go", [file.id]));
    expect((await get(vic, file.id)).status).toBe(200);
  });
});

describe("PO-2017 EX-2: a file is its channel's or conversation's, nobody else's", () => {
  it('EX-2 a nest member outside the private channel opens its address: "not found", the same as an unknown id; nor may they upload there', async () => {
    const { file } = await sendFile(dana, "For leadership", { node: LEADS });
    for (const u of [dana, wes, olivia]) expect((await get(u, file.id)).status, "a member opens it").toBe(200);
    const answer = await get(vic, file.id);
    expect(answer.status).toBe(404);
    expect(JSON.parse(answer.text).error).toBe("Attachment not found");
    await expectHidden(vic, file.id, "a reader outside");
    await expectHidden(adam, file.id, "a nest admin outside");
    // The address of the file inside another nest the caller is in opens nothing either.
    await expectHidden(dana, file.id, "through another nest", otherNestId);
    for (const u of [vic, adam]) expect((await upload(u, { node: LEADS })).status).toBe(404);
  });

  it("EX-2b a file in a direct message opens for its two people, not for another member or the nest owner", async () => {
    const dm = (await must(jsonRequest(app, "POST", `/nests/${nestId}/conversations`, { members: [wes.email] }, dana.apiKey))).conversation.id as string;
    const { file } = await sendFile(dana, "Between us", { node: dm });
    expect((await get(wes, file.id)).status).toBe(200);
    for (const [u, label] of [[vic, "another member"], [olivia, "the nest owner"], [adam, "a nest admin"]] as const) {
      await expectHidden(u, file.id, label);
      expect((await upload(u, { node: dm })).status, `${label} uploads`).toBe(404);
    }
  });
});

describe("PO-2017 EX-3: a file that is not allowed is refused with the reason", () => {
  it("EX-3 an SVG, an image over 10 MB, a video over 30 MB, a PDF over 25 MB: refused, saying why; nothing is stored", async () => {
    const before = (await storedFiles()).length;
    const svg = await upload(dana, { name: "logo.svg", type: "image/svg+xml", bytes: new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'/>") });
    expect(svg.status, JSON.stringify(svg.data)).toBe(400);
    expect(svg.data.error).toMatch(/SVG is not accepted/i);
    const image = await upload(dana, { name: "huge.png", bytes: bigFile(10 * MB + 1, PNG) });
    expect(image.status, JSON.stringify(image.data)).toBe(400);
    expect(image.data.error).toMatch(/image too large.*max 10 MB/i);
    const video = await upload(dana, { name: "huge.mp4", type: "video/mp4", bytes: new Uint8Array(30 * MB + 1) });
    expect(video.status, JSON.stringify(video.data)).toBe(400);
    expect(video.data.error).toMatch(/video too large.*max 30 MB/i);
    const pdf = await upload(dana, { name: "huge.pdf", type: "application/pdf", bytes: bigFile(25 * MB + 1, PDF) });
    expect(pdf.status, JSON.stringify(pdf.data)).toBe(413);
    expect(pdf.data.error).toMatch(/PDF too large.*max 25 MB/i);
    expect((await storedFiles()).length).toBe(before);
  }, 60_000);

  it("EX-3 a PDF that is not a PDF, another file type, and a request with no file: 400", async () => {
    const fake = await upload(dana, { name: "fake.pdf", type: "application/pdf", bytes: new TextEncoder().encode("<html>hello</html>") });
    expect(fake.status, JSON.stringify(fake.data)).toBe(400);
    for (const name of ["notes.html", "run.sh", "deck.pptx", "noextension"]) {
      const r = await upload(dana, { name });
      expect(r.status, `${name}: ${JSON.stringify(r.data)}`).toBe(400);
      expect(r.data.error, name).toMatch(/unsupported file type/i);
    }
    const none = await app.request(`/nests/${nestId}/chat/attachments?conversation=${enc(OPS)}`, { method: "POST", headers: authed(dana.apiKey), body: new FormData() });
    expect(none.status).toBe(400);
  });

  it("EX-3 a file under its own limit is accepted although it is over the server's general body limit", async () => {
    const bytes = bigFile(12 * MB, PDF);
    // A real client declares its length; the general limit is checked on that header.
    const file = await uploaded(dana, { name: "handbook.pdf", type: "application/pdf", bytes, headers: { "Content-Length": String(bytes.length + 300) } });
    expect(file).toMatchObject({ type: "application/pdf", size: bytes.length });
  }, 30_000);

  it("EX-3 past 30 uploads a minute a person is told to wait (429); someone else is not", async () => {
    for (let i = 0; i < 30; i++) await uploaded(dana);
    expect((await upload(dana)).status).toBe(429);
    await uploaded(wes);
  });
});

describe("PO-2017 EX-4: a deleted message takes its file with it", () => {
  it("EX-4 its author deletes the message: the file can't be opened any more, a cached copy included, and its bytes are gone", async () => {
    const { file, threadId, messageId } = await sendFile(dana, "Oops, wrong file");
    const etag = (await get(vic, file.id)).headers.get("etag")!;
    expect(etag).toBeTruthy();
    expect((await get(vic, file.id, { "If-None-Match": etag })).status).toBe(304);
    expect(await isStored(file.id)).toBe(true);

    const gone = await must(del(dana, messageId));
    expect(gone.message).toMatchObject({ deleted: true, attachments: [] });

    for (const u of [dana, vic]) {
      expect((await get(u, file.id, { "If-None-Match": etag })).status, "a cached copy").toBe(404);
      await expectHidden(u, file.id, "after the delete");
    }
    await expect.poll(() => isStored(file.id)).toBe(false);
    const p = (await must(channel(vic))).posts.find((x: any) => x.id === threadId);
    expect(p).toMatchObject({ deleted: true, attachments: [] });
  });

  it("EX-4b a moderator deletes someone else's message: the file is gone as well", async () => {
    const { file, messageId } = await sendFile(dana, "Not for this channel");
    expect((await get(vic, file.id)).status).toBe(200);
    expect((await must(del(adam, messageId))).message).toMatchObject({ deleted_by: "moderator", attachments: [] });
    await expectHidden(dana, file.id, "its author");
    await expectHidden(vic, file.id, "a member");
    await expect.poll(() => isStored(file.id)).toBe(false);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// The access table
// ═══════════════════════════════════════════════════════════════════════════

describe("PO-2017 access: who may upload, see and open", () => {
  it("AC-1 a person removed from the channel, then from the nest, can't open its files or upload any more", async () => {
    await resetAuthRateLimit();
    const zed = await registerUser(app, "zed@po2017.test", "Zed");
    await addPerson(zed, "read");
    await must(jsonRequest(app, "POST", `/nests/${nestId}/channels/leads/members`, { member: zed.email }, olivia.apiKey));
    const inLeads = await sendFile(zed, "Zed was here", { node: LEADS });
    const inOps = await sendFile(zed, "And here");
    expect((await get(zed, inLeads.file.id)).status).toBe(200);

    await must(jsonRequest(app, "POST", `/nests/${nestId}/channels/leads/remove`, { member: zed.email }, olivia.apiKey));
    await expectHidden(zed, inLeads.file.id, "removed from the channel");
    expect((await upload(zed, { node: LEADS })).status).toBe(404);
    expect((await get(zed, inOps.file.id)).status, "still a nest member").toBe(200);

    const people = await must(jsonRequest(app, "GET", `/nests/${nestId}/collaborators`, undefined, olivia.apiKey));
    const person = (people.collaborators ?? people).find((x: any) => x.email === zed.email);
    await must(jsonRequest(app, "DELETE", `/nests/${nestId}/collaborators/${person.id}`, undefined, olivia.apiKey));
    await expectHidden(zed, inOps.file.id, "removed from the nest");
    expect((await upload(zed)).status).toBe(404);
    // The people who stay keep the file.
    expect((await get(vic, inOps.file.id)).status).toBe(200);
  });

  it("AC-2 someone who only reads a public or an org-visible nest: no upload, no file", async () => {
    const { file } = await sendFile(olivia, "Members only", { nest: pubNestId });
    expect((await get(olivia, file.id, {}, pubNestId)).status).toBe(200);
    for (const visibility of ["public", "org"]) {
      await must(jsonRequest(app, "PATCH", `/nests/${pubNestId}/visibility`, { visibility, acknowledge_public: true }, olivia.apiKey));
      expect((await jsonRequest(app, "GET", `/nests/${pubNestId}`, undefined, vic.apiKey)).status, `${visibility}: the nest itself opens`).toBe(200);
      await expectHidden(vic, file.id, `${visibility} reader`, pubNestId);
      expect((await upload(vic, { nest: pubNestId })).status, `${visibility} reader uploads`).toBe(404);
    }
  });

  it("AC-2 a share-only guest, a guest with a share on the channel itself, a stranger and a server admin nobody added: no upload, no file", async () => {
    const { file } = await sendFile(dana, "For the team");
    expect((await get(vic, file.id)).status).toBe(200);
    for (const [u, label] of [
      [gina, "document share"],
      [carl, "channel-node share"],
      [stranger, "stranger"],
      [sadie, "server admin"],
    ] as const) {
      await expectHidden(u, file.id, label);
      expect((await upload(u)).status, `${label} uploads`).toBe(404);
    }
  });

  it("AC-3 a person holding only a share on the channel node reads the messages without any attachment; a member sees it", async () => {
    const { file, messageId } = await sendFile(dana, "Text a guest may read", { name: "guest-hidden.png" });
    const read = (u: Who) => jsonRequest(app, "GET", `/nests/${nestId}/nodes/${enc(OPS)}/annotations`, undefined, u.apiKey);
    const memberSees = (await must(read(vic))).threads.flatMap((t: any) => t.comments).find((c: any) => c.id === messageId);
    expect(memberSees.attachments).toEqual([file]);
    const guest = JSON.stringify(await must(read(carl)));
    expect(guest).toContain("Text a guest may read");
    expect(guest).not.toContain(file.id);
    expect(guest).not.toContain("guest-hidden.png");
  });

  it("AC-4 a read-only key opens what its person may and uploads nothing (403)", async () => {
    const ro = await mintKey(dana, "ro", { capability: "read", nest_id: nestId });
    const { file } = await sendFile(dana, "Read me with a key");
    expect((await get(ro, file.id)).status).toBe(200);
    expect((await must(channel(ro))).posts.some((p: any) => p.attachments.some((a: any) => a.id === file.id))).toBe(true);
    expect((await upload(ro)).status).toBe(403);
    // As its person: Vic's key sees nothing of #leads.
    const leads = await sendFile(dana, "Not with this key", { node: LEADS });
    await expectHidden(await mintKey(vic, "ro-vic", { capability: "read", nest_id: nestId }), leads.file.id, "Vic's read-only key");
  });

  it("AC-4 a key scoped to another nest is refused here", async () => {
    const scoped = await mintKey(dana, "elsewhere", { nest_id: otherNestId });
    const { file } = await sendFile(dana, "Only in this nest");
    expect((await get(dana, file.id)).status).toBe(200);
    // The existing key guard's answer, for the read and the upload alike.
    for (const r of [await get(scoped, file.id), await get(scoped, UNKNOWN_ID)]) {
      expect(r.status).toBe(403);
      expect(JSON.parse(r.text).code).toBe("nest_scoped_key");
    }
    const up = await upload(scoped);
    expect(up.status).toBe(403);
    expect(up.data.code).toBe("nest_scoped_key");
  });

  it("AC-4 a headless key gets no file and uploads none; a real id reads like an unknown one", async () => {
    const { file } = await sendFile(olivia, "Not published", { nest: pubNestId });
    expect((await get(olivia, file.id, {}, pubNestId)).status).toBe(200);
    await must(jsonRequest(app, "PATCH", `/nests/${pubNestId}/visibility`, { visibility: "private" }, olivia.apiKey));
    await must(jsonRequest(app, "PUT", `/nests/${pubNestId}/headless`, { enabled: true }, olivia.apiKey));
    const headless: Who = { apiKey: (await must(jsonRequest(app, "POST", `/nests/${pubNestId}/headless/keys`, { label: "Partner" }, olivia.apiKey))).api_key };
    expect((await jsonRequest(app, "GET", `/nests/${pubNestId}/nodes`, undefined, headless.apiKey)).status, "the key works").toBe(200);
    // The access table says 404. The headless guard in front of every route
    // answers 403 for a route outside its allowlist. Both hide the file.
    const real = await get(headless, file.id, {}, pubNestId);
    const unknown = await get(headless, UNKNOWN_ID, {}, pubNestId);
    expect([403, 404]).toContain(real.status);
    expect([unknown.status, unknown.text]).toEqual([real.status, real.text]);
    expect([403, 404]).toContain((await upload(headless, { nest: pubNestId })).status);
  });

  it("AC-4b a hired agent uploads, sees and opens as a member of its home nest, and not outside its channels", async () => {
    const hired = await must(jsonRequest(app, "POST", `/nests/${nestId}/hire`, { kind: "key", handle: "scout" }, wes.apiKey));
    const scout: Who = { apiKey: hired.api_key };
    const { file, threadId } = await sendFile(scout, "The report you asked for", { name: "report.pdf", type: "application/pdf", bytes: PDF });
    expect((await must(channel(vic))).posts.find((p: any) => p.id === threadId).attachments).toEqual([file]);
    expect((await get(vic, file.id)).status).toBe(200);
    const fromDana = await sendFile(dana, "For the agent");
    expect((await get(scout, fromDana.file.id)).status).toBe(200);
    const leads = await sendFile(dana, "Not for the agent", { node: LEADS });
    await expectHidden(scout, leads.file.id, "the agent outside #leads");
    expect((await upload(scout, { node: LEADS })).status).toBe(404);
  });

  it("AC-5 an archived channel refuses an upload (409) and still shows and opens its files", async () => {
    await must(jsonRequest(app, "POST", `/nests/${nestId}/channels`, { name: "retired" }, olivia.apiKey));
    const { file } = await sendFile(dana, "Before the archive", { node: "nodes/channels/retired" });
    await must(jsonRequest(app, "POST", `/nests/${nestId}/channels/retired/archive`, { archived: true }, olivia.apiKey));
    expect((await upload(dana, { node: "nodes/channels/retired" })).status).toBe(409);
    expect((await must(channel(vic, "retired"))).posts[0].attachments).toEqual([file]);
    expect((await get(vic, file.id)).status).toBe(200);
  });

  it("AC-5 an archived nest refuses an upload (403) and still shows and opens its files", async () => {
    const old = (await must(jsonRequest(app, "POST", "/nests", { name: "Wound down" }, olivia.apiKey))).nest.id as string;
    await must(jsonRequest(app, "POST", `/nests/${old}/channels`, { name: "ops" }, olivia.apiKey));
    await addPerson(dana, "read", old);
    const { file } = await sendFile(dana, "Before the archive", { nest: old });
    await must(jsonRequest(app, "POST", `/nests/${old}/archive`, {}, olivia.apiKey));
    for (const u of [dana, olivia]) {
      expect((await upload(u, { nest: old })).status).toBe(403);
      expect((await must(channel(u, "ops", "", old))).posts[0].attachments).toEqual([file]);
      expect((await get(u, file.id, {}, old)).status).toBe(200);
    }
  });

  it("AC-6 with chat off, for the nest or the server, there is no upload and no file; with chat on again the file is back", async () => {
    const { file } = await sendFile(dana, "While chat is on");
    const setChat = (chat: boolean) => must(jsonRequest(app, "PATCH", `/nests/${nestId}/chat/settings`, { chat }, olivia.apiKey));
    await setChat(false);
    try {
      await expectHidden(dana, file.id, "chat off for the nest");
      expect((await upload(dana)).status).toBe(404);
    } finally {
      await setChat(true);
    }
    process.env.TEAM_CHAT_ENABLED = "false";
    try {
      await expectHidden(dana, file.id, "chat off for the server");
      expect((await upload(dana)).status).toBe(404);
    } finally {
      process.env.TEAM_CHAT_ENABLED = "true";
    }
    expect((await get(dana, file.id)).status).toBe(200);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// Binding, life cycle, leaks, reads, serving
// ═══════════════════════════════════════════════════════════════════════════

describe("PO-2017 BIND: a message takes only its author's own unsent files, from the same conversation", () => {
  it("BIND another person's file, a file already sent, one from another conversation or nest, an unknown id: 400 and no message", async () => {
    const mine = await uploaded(dana);
    const wess = await uploaded(wes);
    const used = await sendFile(dana, "Already sent");
    const fromLeads = await uploaded(dana, { node: LEADS });
    const elsewhere = await uploaded(dana, { nest: otherNestId });
    const posts = await postCount(vic);
    for (const [label, id] of [
      ["another person's", wess.id],
      ["already sent", used.file.id],
      ["another conversation's", fromLeads.id],
      ["another nest's", elsewhere.id],
      ["unknown", UNKNOWN_ID],
    ] as const) {
      // Beside a good one: the message is refused whole.
      expect((await post(dana, `Refused: ${label}`, [mine.id, id])).status, `post, ${label}`).toBe(400);
      expect((await replyTo(dana, used.threadId, `Refused: ${label}`, [mine.id, id])).status, `reply, ${label}`).toBe(400);
    }
    expect(await postCount(vic)).toBe(posts);
    expect((await must(channel(vic, "ops", `?thread=${used.threadId}`))).thread.replies).toEqual([]);
    // Nothing was used up: each file still goes where it belongs.
    await must(post(dana, "Mine", [mine.id]));
    await must(post(wes, "Wes's", [wess.id]));
    await must(post(dana, "Leads", [fromLeads.id], LEADS));
    await must(post(dana, "Elsewhere", [elsewhere.id], OPS, otherNestId));
  });

  it("BIND at most 10 files on a message, in the order given; more, or a list that is not one, is 400", async () => {
    const files: Attachment[] = [];
    for (let i = 0; i < 11; i++) files.push(await uploaded(dana, { name: `f${i}.png` }));
    const ids = files.map((f) => f.id);
    const posts = await postCount(vic);
    for (const bad of [ids, "nope", ids[0], [42], [null], { id: ids[0] }]) {
      expect((await post(dana, "Refused", bad)).status, JSON.stringify(bad).slice(0, 60)).toBe(400);
    }
    expect(await postCount(vic)).toBe(posts);
    const sent = await must(post(dana, "Ten files", ids.slice(0, 10)));
    const p = (await must(channel(vic))).posts.find((x: any) => x.id === sent.thread.id);
    expect(p.attachments).toEqual(files.slice(0, 10));
  });

  it("BIND one file sent in two messages at the same moment lands on one of them", async () => {
    const file = await uploaded(dana);
    const results = await Promise.all([post(dana, "Race one", [file.id]), post(dana, "Race two", [file.id])]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 400]);
    const holders = (await must(channel(vic))).posts.filter((p: any) => p.attachments.some((a: any) => a.id === file.id));
    expect(holders).toHaveLength(1);
  });
});

describe("PO-2017 LIFE: a file that was never sent", () => {
  it("LIFE an unsent file is not found for anyone, its uploader included; sent, it opens", async () => {
    const file = await uploaded(dana);
    await expectHidden(dana, file.id, "the uploader");
    await expectHidden(vic, file.id, "another member");
    await must(post(dana, "Now sent", [file.id]));
    expect((await get(dana, file.id)).status).toBe(200);
  });

  it("LIFE the next upload in the nest removes files unsent for more than 24 hours, row and bytes; younger and sent files stay", async () => {
    const stale = await uploaded(dana);
    const fresh = await uploaded(dana);
    const sent = await sendFile(dana, "Sent long ago");
    await backdate(stale.id, 25);
    await backdate(fresh.id, 23);
    await backdate(sent.file.id, 25);
    expect(await isStored(stale.id)).toBe(true);
    await uploaded(wes);
    await expect.poll(() => row(stale.id)).toBeFalsy();
    await expect.poll(() => isStored(stale.id)).toBe(false);
    expect((await post(dana, "Too late", [stale.id])).status).toBe(400);
    for (const id of [fresh.id, sent.file.id]) {
      expect(await row(id), id).toBeTruthy();
      expect(await isStored(id), id).toBe(true);
    }
    expect((await get(vic, sent.file.id)).status).toBe(200);
  });
});

describe("PO-2017 LEAK: a chat file is reachable only through its own address", () => {
  it("LEAK it is not a nest asset, not in the export, the folder tree, the document list or the activity a member outside can read", async () => {
    const { file } = await sendFile(dana, "Quiet", { node: LEADS, name: "zanzibar-budget.png" });
    const [stored] = (await storedFiles()).filter((f) => f.startsWith(file.id));
    expect(stored).toBe(`${file.id}.png`);
    for (const u of [dana, vic]) {
      for (const name of [stored, `..%2F.chat-files%2F${stored}`, `.chat-files%2F${stored}`]) {
        const r = await app.request(`/nests/${nestId}/assets/${name}`, { headers: authed(u.apiKey) });
        expect([400, 404], `assets/${name}`).toContain(r.status);
      }
      for (const path of ["export?format=markdown", "folders", "nodes", "feed", "search?q=zanzibar"]) {
        const r: Response = await app.request(`/nests/${nestId}/${path}`, { headers: authed(u.apiKey) });
        const text = await r.text();
        expect(r.status, `${path}: ${text.slice(0, 200)}`).toBe(200);
        expect(text, path).not.toContain(".chat-files");
        if (u === vic) for (const secret of [file.id, "zanzibar-budget"]) expect(text, path).not.toContain(secret);
      }
    }
  });

  it("LEAK an id that is a path opens nothing", async () => {
    const { file } = await sendFile(dana, "Paths");
    expect((await get(dana, file.id)).status).toBe(200);
    for (const id of [`${file.id}.png`, `..%2F.chat-files%2F${file.id}.png`, "..%2F..%2F..%2Ftest.db", "%00"]) {
      expect((await get(dana, id)).status, id).toBe(404);
    }
  });
});

describe("PO-2017 READ: every read of a message names its files", () => {
  it("READ the timeline, a thread, ?since=, the permalink, pins, saved and search carry attachments, on a post and a reply", async () => {
    const anchor = await must(post(wes, "Before"));
    await tick();
    const top = await sendFile(dana, "Quokka census", { name: "census.png" });
    const replyFile = await uploaded(dana, { name: "census-reply.png" });
    const reply = await must(replyTo(dana, top.threadId, "Quokka reply", [replyFile.id]));
    expect(JSON.stringify(reply)).toContain(replyFile.id);
    await tick();

    expect((await must(channel(vic))).posts.find((p: any) => p.id === top.threadId).attachments, "timeline").toEqual([top.file]);
    const thread = (await must(channel(vic, "ops", `?thread=${top.threadId}`))).thread;
    expect(thread.post.attachments, "thread post").toEqual([top.file]);
    expect(thread.replies[0].attachments, "thread reply").toEqual([replyFile]);
    const since = (await must(channel(vic, "ops", `?since=${anchor.comment_id}`))).messages;
    expect(since.find((m: any) => m.id === top.messageId).attachments, "since, post").toEqual([top.file]);
    expect(since.find((m: any) => m.id === reply.comment_id).attachments, "since, reply").toEqual([replyFile]);
    const link = await must(jsonRequest(app, "GET", `/nests/${nestId}/messages/${reply.comment_id}`, undefined, vic.apiKey));
    expect(link.message.attachments, "permalink").toEqual([replyFile]);

    for (const act of ["pin", "save"]) await must(jsonRequest(app, "POST", `/nests/${nestId}/channels/ops/messages/${top.messageId}/${act}`, {}, vic.apiKey));
    const pins = (await must(jsonRequest(app, "GET", `/nests/${nestId}/channels/ops/pins`, undefined, vic.apiKey))).pins;
    expect(pins.find((p: any) => p.message.id === top.messageId || p.message.thread_id === top.threadId).message.attachments, "pins").toEqual([top.file]);
    const saved = (await must(jsonRequest(app, "GET", "/me/saved", undefined, vic.apiKey))).saved;
    expect(saved.find((s: any) => s.thread_id === top.threadId).message.attachments, "saved").toEqual([top.file]);
    for (const path of [`/nests/${nestId}/channels/search?q=quokka`, "/me/chat/search?q=quokka"]) {
      const hits = (await must(jsonRequest(app, "GET", path, undefined, vic.apiKey))).results;
      expect(hits.find((h: any) => h.message_id === top.messageId).attachments, path).toEqual([top.file]);
      expect(hits.find((h: any) => h.message_id === reply.comment_id).attachments, path).toEqual([replyFile]);
    }
  });

  it("READ a conversation's timeline and thread carry attachments", async () => {
    const dm = (await must(jsonRequest(app, "POST", `/nests/${nestId}/conversations`, { members: [vic.email] }, dana.apiKey))).conversation.id as string;
    const top = await sendFile(dana, "Just for Vic", { node: dm });
    const read = (qs = "") => must(jsonRequest(app, "GET", `/nests/${nestId}/conversations/${enc(dm)}${qs}`, undefined, vic.apiKey));
    expect((await read()).posts[0].attachments).toEqual([top.file]);
    expect((await read(`?thread=${top.threadId}`)).thread.post.attachments).toEqual([top.file]);
  });

  it("READ over MCP: channel, conversation, message and search reads carry attachments, and the text names the file", async () => {
    const top = await sendFile(dana, "Wombat survey", { name: "wombat-map.png" });
    const dm = (await must(jsonRequest(app, "POST", `/nests/${nestId}/conversations`, { members: [vic.email, wes.email] }, dana.apiKey))).conversation.id as string;
    const inDm = await sendFile(dana, "In the group", { node: dm, name: "group-map.png" });

    const read = await callTool(vic, "context_channel_read", { channel: "ops" });
    expect(read.isError, read.text).toBe(false);
    expect(read.data.posts.find((p: any) => p.id === top.threadId).attachments).toEqual([top.file]);
    expect(read.text).toContain("wombat-map.png");
    const conversation = await callTool(vic, "context_conversation_read", { conversation: dm });
    expect(conversation.isError, conversation.text).toBe(false);
    expect(conversation.data.posts[0].attachments).toEqual([inDm.file]);
    expect(conversation.text).toContain("group-map.png");
    const message = await callTool(vic, "context_message_read", { message: top.messageId });
    expect(message.isError, message.text).toBe(false);
    expect(message.data.message.attachments).toEqual([top.file]);
    expect(message.text).toContain("wombat-map.png");
    const search = await callTool(vic, "context_channel_search", { q: "wombat survey" });
    expect(search.isError, search.text).toBe(false);
    expect(search.data.results.find((h: any) => h.message_id === top.messageId).attachments).toEqual([top.file]);
    expect(search.text).toContain("wombat-map.png");

    // Someone outside the private channel reads nothing of its files over MCP.
    const leads = await sendFile(dana, "Wombat secret", { node: LEADS, name: "leads-map.png" });
    for (const [tool, args] of [
      ["context_channel_read", { channel: "leads" }],
      ["context_message_read", { message: leads.messageId }],
      ["context_channel_search", { q: "wombat" }],
    ] as const) {
      const r = await callTool(vic, tool, args);
      expect(r.text + JSON.stringify(r.data ?? {}), tool).not.toContain("leads-map.png");
      expect(r.text + JSON.stringify(r.data ?? {}), tool).not.toContain(leads.file.id);
    }
  });
});

describe("PO-2017 SERVE: how a file is sent to the browser", () => {
  it("SERVE the type, nosniff, a sandbox, inline, and no caching past the access check", async () => {
    for (const [name, type, bytes] of [
      ["photo.png", "image/png", PNG],
      ["clip.mp4", "video/mp4", new Uint8Array(64)],
      ["brief.pdf", "application/pdf", PDF],
    ] as const) {
      const { file } = await sendFile(dana, name, { name, type, bytes });
      expect(file.type).toBe(type);
      const r = await get(vic, file.id);
      expect(r.status, name).toBe(200);
      expect(r.bytes, name).toEqual(new Uint8Array(bytes));
      expect(r.headers.get("content-type"), name).toBe(type);
      expect(r.headers.get("x-content-type-options")).toBe("nosniff");
      expect(r.headers.get("content-security-policy")).toMatch(/(^|;)\s*sandbox\s*(;|$)/);
      expect(r.headers.get("content-disposition")).toMatch(/^inline;/);
      const caching = r.headers.get("cache-control")!;
      expect(caching).toMatch(/private/);
      expect(caching).toMatch(/no-cache/);
      expect(caching).not.toMatch(/immutable|public|max-age=[1-9]/);
      const head = await get(vic, file.id, {}, nestId, "HEAD");
      expect(head.status).toBe(200);
      expect(head.headers.get("content-type")).toBe(type);
      expect(head.bytes.length).toBe(0);
    }
  });

  it("SERVE the type comes from the file's own kind, not from what the uploader declared", async () => {
    const { file } = await sendFile(dana, "Declared as a page", { name: "page.png", type: "text/html" });
    expect(file.type).toBe("image/png");
    expect((await get(vic, file.id)).headers.get("content-type")).toBe("image/png");
  });

  it("SERVE a byte range is 206, one past the end is 416, and neither reaches someone outside", async () => {
    const bytes = new Uint8Array(1000).map((_, i) => i % 251);
    const { file } = await sendFile(dana, "Seekable", { node: LEADS, name: "clip.mp4", type: "video/mp4", bytes });
    const part = await get(wes, file.id, { Range: "bytes=100-199" });
    expect(part.status).toBe(206);
    expect(part.headers.get("content-range")).toBe("bytes 100-199/1000");
    expect(part.bytes).toEqual(bytes.slice(100, 200));
    const past = await get(wes, file.id, { Range: "bytes=1000-" });
    expect(past.status).toBe(416);
    expect(past.headers.get("content-range")).toBe("bytes */1000");
    const etag = (await get(wes, file.id)).headers.get("etag")!;
    expect((await get(wes, file.id, { "If-None-Match": etag })).status).toBe(304);
    for (const headers of [{ Range: "bytes=0-1" }, { Range: "bytes=1000-" }, { "If-None-Match": etag }, { "If-None-Match": "*" }]) {
      expect((await get(vic, file.id, headers as Record<string, string>)).status, JSON.stringify(headers)).toBe(404);
    }
  });

  it("SERVE a name that is not ASCII, or has quotes and line breaks, is sent safely", async () => {
    const name = "Résumé 日本.png";
    const { file } = await sendFile(dana, "Names", { name });
    expect(file.name).toBe(name);
    const disposition = (await get(vic, file.id)).headers.get("content-disposition")!;
    expect(disposition).toMatch(/^inline; filename="[\x20-\x7e]*"; filename\*=UTF-8''[\x21-\x7e]+$/);
    expect(decodeURIComponent(disposition.split("UTF-8''")[1])).toBe(name);

    // The JSON form of the upload, where a name can carry anything.
    const json = await jsonRequest(
      app, "POST", `/nests/${nestId}/chat/attachments?conversation=${enc(OPS)}`,
      { filename: 'a"; x="\r\nSet-Cookie: b.png', content_base64: Buffer.from(PNG).toString("base64") },
      dana.apiKey,
    );
    expect(json.status, JSON.stringify(json.data)).toBe(201);
    await must(post(dana, "Odd name", [json.data.attachment.id]));
    const odd = await get(vic, json.data.attachment.id);
    expect(odd.status).toBe(200);
    expect(odd.headers.get("set-cookie")).toBeNull();
    expect(odd.headers.get("content-disposition")).toMatch(/^inline; filename="(?:[^"\\\r\n]|\\.)*"; filename\*=UTF-8''[^\s"]+$/);
  });
});
