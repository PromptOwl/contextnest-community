/**
 * A suggestion id is one file name. The decide gate checks the document named
 * by `id`, so a suggestion id that climbs out of that document's staging
 * folder ("../…") would reach another document's outside edit: read its text,
 * accept it or reject it. REST and MCP both refuse it.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";

const MCP_HEADERS = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };
type User = { apiKey: string; userId: string; email: string };

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let priya: User; // owner, not in the DM
let dana: User;
let vic: User;
let nest: string;
let dmId: string;
let dmSuggestion: string;
const OPEN = "nodes/open-doc";
const SECRET = "dm-text-typed-on-disk-4410";

async function rpc(apiKey: string, name: string, args: Record<string, unknown>) {
  const res = await app.request(`/nests/${nest}/mcp`, {
    method: "POST",
    headers: { ...MCP_HEADERS, Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const text = await res.text();
  const line = text.split("\n").find((l: string) => l.startsWith("data: "));
  const body = line ? JSON.parse(line.slice(6)) : JSON.parse(text);
  return { isError: body?.result?.isError === true || !!body?.error, text: String(body?.result?.content?.[0]?.text ?? "") };
}
const fileOf = (node: string) => join(process.env.DATA_ROOT!, "nests", nest, `${node}.md`);
const dmPending = async () => (await jsonRequest(app, "GET", `/nests/${nest}/nodes/${dmId}/external-edits`, undefined, dana.apiKey)).data?.pending;

beforeAll(async () => {
  env = setupTestEnv();
  process.env.TEAM_CHAT_ENABLED = "true";
  app = await createTestApp("key", { ownerEmail: "priya@sid.test" });
  priya = await registerUser(app, "priya@sid.test", "Priya");
  dana = await registerUser(app, "dana@sid.test", "Dana");
  await resetAuthRateLimit();
  vic = await registerUser(app, "vic@sid.test", "Vic");
  nest = (await jsonRequest(app, "POST", "/nests", { name: "Sid" }, priya.apiKey)).data.nest.id;
  for (const u of [dana, vic]) {
    await jsonRequest(app, "POST", `/nests/${nest}/collaborators`, { email: u.email, permission: "write" }, priya.apiKey);
  }
  expect((await jsonRequest(app, "POST", `/nests/${nest}/nodes`, { title: "Open doc", content: "# Open doc\n\nx\n" }, priya.apiKey)).status).toBe(201);
  const dm = await jsonRequest(app, "POST", `/nests/${nest}/conversations`, { members: [vic.email] }, dana.apiKey);
  expect(dm.status, JSON.stringify(dm.data)).toBe(201);
  dmId = dm.data.conversation.id;
  writeFileSync(fileOf(dmId), `${readFileSync(fileOf(dmId), "utf-8")}\n${SECRET}\n`);
  expect((await jsonRequest(app, "POST", `/nests/${nest}/external-edits/scan`, {}, priya.apiKey)).status).toBeLessThan(300);
  dmSuggestion = (await dmPending())?.suggestion_id;
  expect(dmSuggestion, "the DM edit is staged").toBeTruthy();
}, 120_000);

afterAll(async () => {
  delete process.env.TEAM_CHAT_ENABLED;
  await env.cleanup();
});

describe("a suggestion id never leaves its document's staging folder", () => {
  // From nodes/_suggestions/open-doc/ to nodes/conversations/_suggestions/<uuid>/.
  const climb = () => `../../conversations/_suggestions/${dmId.split("/").pop()}/${dmSuggestion}`;

  it("MCP: the owner, not in the DM, cannot reject the DM's outside edit through another document", async () => {
    const r = await rpc(priya.apiKey, "context_external_edit_decide", { id: OPEN, suggestion_id: climb(), decision: "reject", reason: "x" });
    expect(r.isError, r.text).toBe(true);
    // The same answer as a made-up id: no server path, nothing about the DM's edit.
    expect(r.text).not.toContain(process.env.DATA_ROOT!);
    expect(r.text).not.toContain("ENOENT");
    expect((await dmPending())?.suggestion_id).toBe(dmSuggestion);
  });

  it("REST: the detail of another document's outside edit is not served through a readable document", async () => {
    const r = await jsonRequest(app, "GET", `/nests/${nest}/nodes/${OPEN}/external-edits/${encodeURIComponent(climb())}`, undefined, priya.apiKey);
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(r.data)).not.toContain(SECRET);
  });

  it("REST: the owner cannot reject the DM's outside edit through another document", async () => {
    const r = await jsonRequest(app, "POST", `/nests/${nest}/nodes/${OPEN}/external-edits/${encodeURIComponent(climb())}/reject`, { reason: "x" }, priya.apiKey);
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect((await dmPending())?.suggestion_id).toBe(dmSuggestion);
  });
});
