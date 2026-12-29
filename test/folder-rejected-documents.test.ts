/**
 * PO-2024 — a folder delete or move must reach every document under the
 * folder, a rejected one included. "Rejected" is the file's status: the one
 * the engine's default listing leaves out. A review rejection alone leaves the
 * file a draft, so the document is written rejected through the create route
 * (as an import or an agent write lands it), with no file patching.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, settleSeals } from "./helpers.js";

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let owner: { apiKey: string };
let nestId: string;

beforeAll(async () => {
  env = setupTestEnv();
  app = await createTestApp("key");
  owner = await registerUser(app, "owner@acme.com", "Owner");
  nestId = (await jsonRequest(app, "POST", "/nests", { name: "Folder Rejects" }, owner.apiKey)).data.nest.id;
}, 90_000);

afterAll(() => env?.cleanup?.());

const req = (method: string, path: string, body?: unknown, key = owner.apiKey) =>
  jsonRequest(app, method, `/nests/${nestId}${path}`, body, key);

/** Given: a folder with one live and one rejected document. */
async function folderWithLiveAndRejected(folder: string, word: string) {
  const live = await req("POST", "/nodes", { title: `${word} Live`, content: `# ${word} Live\n\n${word}live text`, folder });
  expect(live.status, JSON.stringify(live.data)).toBeLessThan(300);
  const liveId = live.data.node.id as string;

  const rej = await req("POST", "/nodes", { title: `${word} Rejected`, content: `# ${word} Rejected\n\n${word}rejected text`, folder, status: "rejected" });
  expect(rej.status, JSON.stringify(rej.data)).toBeLessThan(300);
  const rejectedId = rej.data.node.id as string;
  await settleSeals();

  // The precondition must hold, or the test proves nothing.
  const read = await req("GET", `/nodes/${rejectedId}`);
  expect(read.status).toBe(200);
  const file = readFileSync(join(env.dataDir, "nests", nestId, `${rejectedId}.md`), "utf-8");
  expect(file).toMatch(/^status: rejected$/m);
  expect(await listIds()).toContain(rejectedId);
  return { liveId, rejectedId };
}

const listIds = async () => {
  const r = await req("GET", "/nodes");
  expect(r.status).toBe(200);
  return (r.data.nodes as Array<{ id: string }>).map((n) => n.id);
};
const searchIds = async (q: string) => {
  const r = await req("GET", `/search?q=${encodeURIComponent(q)}`);
  expect(r.status).toBe(200);
  return (r.data.nodes as Array<{ id: string }>).map((n) => n.id);
};

describe("PO-2024 folder delete and move reach rejected documents", () => {
  it("EX-6 deleting a folder deletes its rejected document through the per-document path", async () => {
    // Given
    const { liveId, rejectedId } = await folderWithLiveAndRejected("gamma", "Zebrafish");
    const before = new Date(Date.now() - 60_000).toISOString();

    // When
    const del = await req("POST", "/delete-folder", { folder: "gamma" });
    await settleSeals();

    // Then: both documents are deleted through the per-document path.
    expect(del.status, JSON.stringify(del.data)).toBe(200);
    expect([...del.data.nodeIds].sort()).toEqual([liveId, rejectedId].sort());
    expect(del.data.deleted).toBe(2);

    // Neither shows in the list or in search.
    const ids = await listIds();
    expect(ids).not.toContain(liveId);
    expect(ids).not.toContain(rejectedId);
    expect(ids.some((id) => id.startsWith("nodes/gamma/"))).toBe(false);
    const hits = await searchIds("Zebrafish");
    expect(hits).not.toContain(liveId);
    expect(hits).not.toContain(rejectedId);
    expect((await req("GET", `/nodes/${rejectedId}`)).status).toBe(404);

    // The per-document path leaves a tombstone for the rejected id.
    const changes = await req("GET", `/changes?since=${encodeURIComponent(before)}`);
    expect(changes.status, JSON.stringify(changes.data)).toBe(200);
    const deleted = (changes.data.deleted as Array<{ id: string }>).map((d) => d.id);
    expect(deleted).toContain(rejectedId);
    expect(deleted).toContain(liveId);
  }, 60_000);

  it("EX-7 moving a folder to beta carries its rejected document and its history", async () => {
    // Given
    const { liveId, rejectedId } = await folderWithLiveAndRejected("alpha", "Quokka");
    const historyBefore = await req("GET", `/nodes/${rejectedId}/versions`);
    expect(historyBefore.status).toBe(200);
    const versionsBefore = (historyBefore.data.versions as Array<{ version: number }>).map((v) => v.version);
    expect(versionsBefore.length).toBeGreaterThan(0);

    // When
    const moved = await req("POST", "/folders/move", { folder: "alpha", to: "beta" });
    await settleSeals();

    // Then: both documents are under beta.
    expect(moved.status, JSON.stringify(moved.data)).toBe(200);
    const pairs = moved.data.moved as Array<{ id: string; previousId: string }>;
    expect(pairs.map((m) => m.previousId).sort()).toEqual([liveId, rejectedId].sort());
    for (const m of pairs) expect(m.id.startsWith("nodes/beta/")).toBe(true);
    const newRejectedId = pairs.find((m) => m.previousId === rejectedId)!.id;
    const newLiveId = pairs.find((m) => m.previousId === liveId)!.id;

    const rejRead = await req("GET", `/nodes/${newRejectedId}`);
    expect(rejRead.status).toBe(200);
    expect(rejRead.data.node.content).toContain("Quokkarejected text");
    expect((await req("GET", `/nodes/${newLiveId}`)).status).toBe(200);

    // With their history.
    const historyAfter = await req("GET", `/nodes/${newRejectedId}/versions`);
    expect(historyAfter.status).toBe(200);
    expect((historyAfter.data.versions as Array<{ version: number }>).map((v) => v.version)).toEqual(versionsBefore);

    // No document stays under the old path.
    expect((await req("GET", `/nodes/${rejectedId}`)).status).toBe(404);
    expect((await req("GET", `/nodes/${liveId}`)).status).toBe(404);
    const ids = await listIds();
    expect(ids.some((id) => id.startsWith("nodes/alpha/"))).toBe(false);
    expect(ids).toContain(newRejectedId);
  }, 60_000);
});

/** One JSON-RPC tool call on a nest's MCP endpoint; returns the text. */
async function callTool(nest: string, name: string, args: Record<string, unknown>): Promise<string> {
  const res = await app.request(`/nests/${nest}/mcp`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: `Bearer ${owner.apiKey}`,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  expect(res.status).toBe(200);
  const body = await res.json();
  expect(body.error).toBeUndefined();
  return body.result.content.map((c: any) => c.text).join("");
}

describe("PO-2024 folder move carries archived documents; MCP deletion request reaches rejected-only folders", () => {
  it.each(["REST", "MCP"] as const)(
    "EX-12 moving a folder to beta carries its archived document, still archived, with its history (%s)",
    async (via) => {
      // Given: a folder with one live and one archived document (own nest, so "beta" is free).
      const nest = (await jsonRequest(app, "POST", "/nests", { name: `Archived Move ${via}` }, owner.apiKey)).data.nest.id as string;
      const r = (method: string, path: string, body?: unknown) => jsonRequest(app, method, `/nests/${nest}${path}`, body, owner.apiKey);
      const live = await r("POST", "/nodes", { title: "Otter Live", content: "# Otter Live\n\nOtterlive text", folder: "alpha" });
      const arch = await r("POST", "/nodes", { title: "Otter Archived", content: "# Otter Archived\n\nOtterarchived text", folder: "alpha" });
      expect(arch.status, JSON.stringify(arch.data)).toBeLessThan(300);
      const liveId = live.data.node.id as string;
      const archivedId = arch.data.node.id as string;
      const archived = await r("POST", `/nodes/${archivedId}/archive`, { reason: "old" });
      expect(archived.status, JSON.stringify(archived.data)).toBe(200);
      await settleSeals();
      const versionsOf = async (id: string) => {
        const v = await r("GET", `/nodes/${id}/versions`);
        expect(v.status, JSON.stringify(v.data)).toBe(200);
        return (v.data.versions as Array<{ version: number }>).map((x) => x.version);
      };
      const versionsBefore = await versionsOf(archivedId);
      expect(versionsBefore.length).toBeGreaterThan(0);
      const archivedIds = async () =>
        ((await r("GET", "/nodes?archived=1")).data.nodes as Array<{ id: string }>).map((n) => n.id);
      expect(await archivedIds()).toContain(archivedId);

      // When: a person moves the folder to beta.
      let said = "";
      if (via === "REST") {
        const moved = await r("POST", "/folders/move", { folder: "alpha", to: "beta" });
        expect(moved.status, JSON.stringify(moved.data)).toBe(200);
      } else {
        said = await callTool(nest, "context_move", { from_folder: "alpha", folder: "beta" });
      }
      await settleSeals();

      // Then: both documents are under beta.
      const newLiveId = "nodes/beta/otter-live";
      const newArchivedId = "nodes/beta/otter-archived";
      expect((await r("GET", `/nodes/${newLiveId}`)).status, `both documents are under beta ${said}`).toBe(200);
      const read = await r("GET", `/nodes/${newArchivedId}`);
      expect(read.status, "the archived document is under beta").toBe(200);
      expect(read.data.node.content).toContain("Otterarchived text");
      // The archived document stays archived and keeps its history.
      expect(read.data.node.archived ?? read.data.archived, "it stays archived").toBeTruthy();
      expect(await archivedIds()).toContain(newArchivedId);
      expect(await versionsOf(newArchivedId)).toEqual(versionsBefore);
      // Nothing stays under the old path.
      expect((await r("GET", `/nodes/${archivedId}`)).status).toBe(404);
      expect((await r("GET", `/nodes/${liveId}`)).status).toBe(404);
      const all = [
        ...((await r("GET", "/nodes")).data.nodes as Array<{ id: string }>).map((n) => n.id),
        ...(await archivedIds()),
      ];
      expect(all.some((id) => id.startsWith("nodes/alpha/"))).toBe(false);
    },
    60_000,
  );

  it("EX-15 an agent's deletion request for a folder of only rejected documents is filed, as through REST", async () => {
    // Given: a folder that holds only rejected documents.
    const nest = (await jsonRequest(app, "POST", "/nests", { name: "Rejected Only" }, owner.apiKey)).data.nest.id as string;
    const r = (method: string, path: string, body?: unknown) => jsonRequest(app, method, `/nests/${nest}${path}`, body, owner.apiKey);
    for (const folder of ["retired", "retired-rest"]) {
      const c = await r("POST", "/nodes", { title: `Old ${folder}`, content: "# Old\n\nold", folder, status: "rejected" });
      expect(c.status, JSON.stringify(c.data)).toBeLessThan(300);
      const file = readFileSync(join(env.dataDir, "nests", nest, `${c.data.node.id}.md`), "utf-8");
      expect(file).toMatch(/^status: rejected$/m);
    }
    await settleSeals();
    // The REST route is the reference: it files the request.
    const rest = await r("POST", "/request-deletion", { targetType: "folder", target: "retired-rest", reason: "obsolete" });
    expect(rest.status, JSON.stringify(rest.data)).toBeLessThan(300);

    // When: an agent asks to delete the folder through MCP.
    const out = await callTool(nest, "context_request_deletion", { folder: "retired", reason: "obsolete" });

    // Then: the request is filed, as through REST.
    expect(out, "the request is filed").not.toContain("No folder");
    const queue = await r("GET", "/deletion-requests");
    expect(queue.status).toBe(200);
    const rows = JSON.stringify(queue.data.requests);
    expect(rows).toContain("retired-rest");
    expect(queue.data.requests.some((q: any) => JSON.stringify(q).includes('"retired"')), rows).toBe(true);
  }, 60_000);
});
