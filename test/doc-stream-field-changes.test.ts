/**
 * PO-1648: a task field change reads as what it is in the Stream.
 *
 * A reassignment (or a due date or priority change) is saved as a new
 * version of the task. The stream used to call that version "published";
 * now an item whose body and title are unchanged but whose task fields moved
 * is `kind: "fields"` and says what changed, the assignee by display name.
 *
 *   EX-1 reassigned → kind fields, assignee → Dana Okafor
 *   EX-2 unassigned → assignee → null
 *   EX-3 due date, EX-4 priority
 *   EX-5 a content edit in the same save stays a content change
 *   EX-6 no display name → the email's local part
 *   EX-7 a stranger learns nothing about the task
 *   EX-8 a public reader gets no assignee name
 *   MCP parity: context_stream returns the same kind and change
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, authed, resetAuthRateLimit } from "./helpers.js";

describe("doc stream: task field changes (PO-1648)", () => {
  let env: ReturnType<typeof setupTestEnv>;
  let app: any;
  let priya: { apiKey: string; userId: string; email: string };
  let dana: { apiKey: string; userId: string; email: string };
  let noName: { apiKey: string; userId: string; email: string };
  let stranger: { apiKey: string; userId: string; email: string };
  let nest: string;
  let task: string;
  let edited: string;
  let nameless: string;

  const stream = (who: { apiKey: string } = priya) =>
    jsonRequest(app, "GET", `/me/stream?limit=100`, undefined, who.apiKey);
  const patch = (id: string, body: Record<string, unknown>) =>
    jsonRequest(app, "PATCH", `/nests/${nest}/nodes/${id}`, body, priya.apiKey);
  const item = async (id: string, version: number, who: { apiKey: string } = priya) =>
    (await stream(who)).data.items.find((i: any) => i.nodeId === id && i.version === version);

  beforeAll(async () => {
    env = setupTestEnv();
    process.env.EXPERIMENTAL_DOC_STREAM = "true";
    app = await createTestApp("key");
    priya = await registerUser(app, "priya@fernhill.test", "Priya Raman");
    dana = await registerUser(app, "dana@fernhill.test", "Dana Okafor");
    await resetAuthRateLimit();
    noName = await registerUser(app, "sam@fernhill.test");
    stranger = await registerUser(app, "eve@elsewhere.test", "Eve Outsider");
    nest = (await jsonRequest(app, "POST", "/nests", { name: "Fernhill" }, priya.apiKey)).data.nest.id;
    for (const who of [dana, noName]) {
      const r = await jsonRequest(app, "POST", `/nests/${nest}/collaborators`, { user_id: who.userId, permission: "write" }, priya.apiKey);
      expect(r.status).toBe(201);
    }
    const mk = async (title: string) =>
      (await jsonRequest(app, "POST", `/nests/${nest}/nodes`, { title, type: "task", content: `# ${title}\n\nSteps.` }, priya.apiKey)).data.node.id;
    task = await mk("Update the incident escalation SOP");
    edited = await mk("Rotate the on-call pager");
    nameless = await mk("Renew the status page domain");

    // v2: assigned to Dana. v3: unassigned. v4: due. v5: priority.
    expect((await patch(task, { assignee: dana.email })).status).toBe(200);
    expect((await patch(task, { assignee: null })).status).toBe(200);
    expect((await patch(task, { due: "2026-12-10" })).status).toBe(200);
    expect((await patch(task, { priority: "high" })).status).toBe(200);
    // A content edit and an assignee change in one save.
    expect((await patch(edited, { content: "# Rotate the on-call pager\n\nNew steps.", assignee: dana.email })).status).toBe(200);
    expect((await patch(nameless, { assignee: noName.email })).status).toBe(200);
    // A save that changes nothing (the same assignee again).
    expect((await patch(nameless, { assignee: noName.email })).status).toBe(200);
  });

  afterAll(async () => {
    delete process.env.EXPERIMENTAL_DOC_STREAM;
    await env.cleanup();
  });

  it("EX-1: Given a task assigned to Dana, Then its version is kind fields with the assignee by name, never the email", async () => {
    const v2 = await item(task, 2);
    expect(v2.kind).toBe("fields");
    expect(v2.fields).toEqual([{ field: "assignee", from: null, to: "Dana Okafor" }]);
    expect(JSON.stringify(v2.fields)).not.toContain("@");
  });

  it("EX-2: Given the assignee cleared, Then the change says to: null", async () => {
    const v3 = await item(task, 3);
    expect(v3.kind).toBe("fields");
    expect(v3.fields).toEqual([{ field: "assignee", from: "Dana Okafor", to: null }]);
  });

  it("EX-3 / EX-4: Given a due date, then a priority, Then each version names its field", async () => {
    expect((await item(task, 4)).fields).toEqual([{ field: "due", from: null, to: "2026-12-10" }]);
    const v5 = await item(task, 5);
    expect(v5.kind).toBe("fields");
    expect(v5.fields).toEqual([{ field: "priority", from: null, to: "high" }]);
  });

  it("EX-5: Given the body changed in the same save, Then it stays a content change", async () => {
    const v2 = await item(edited, 2);
    expect(v2.kind).not.toBe("fields");
    expect(v2.fields ?? null).toBeNull();
  });

  it("EX-6: Given an assignee with no display name, Then the email's local part stands in", async () => {
    expect((await item(nameless, 2)).fields).toEqual([{ field: "assignee", from: null, to: "sam" }]);
  });

  it("EX-9: Given a save that changed nothing, Then it reads updated, never published", async () => {
    const v3 = await item(nameless, 3);
    expect(v3).toBeTruthy();
    expect(v3.kind).toBe("fields");
    expect(v3.fields).toEqual([]);
  });

  it("EX-7: Given someone outside the nest, Then the stream says nothing about the task", async () => {
    const { data } = await stream(stranger);
    expect(data.items.some((i: any) => i.nodeId === task)).toBe(false);
    expect(JSON.stringify(data)).not.toContain("incident escalation");
  });

  it("EX-8: Given a public reader, Then no assignee name reaches them", async () => {
    const r = await jsonRequest(app, "PATCH", `/nests/${nest}/visibility`, { visibility: "public", acknowledge_public: true }, priya.apiKey);
    expect(r.status).toBe(200);
    try {
      const { data } = await stream(stranger);
      const v2 = data.items.find((i: any) => i.nodeId === task && i.version === 2);
      if (v2) {
        expect(JSON.stringify(v2)).not.toContain("Dana");
        expect(v2.fields ?? []).toEqual([]);
      }
    } finally {
      await jsonRequest(app, "PATCH", `/nests/${nest}/visibility`, { visibility: "private" }, priya.apiKey);
    }
  });

  it("MCP parity: context_stream returns the same kind and change", async () => {
    const res = await app.request(`/nests/${nest}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...authed(priya.apiKey) },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "context_stream", arguments: { limit: 100 } } }),
    });
    const raw = await res.text();
    const body = raw.trim().startsWith("{") ? JSON.parse(raw) : JSON.parse(raw.split("\n").find((l) => l.startsWith("data: "))!.slice(6));
    const text: string = body.result.content.map((c: any) => c.text).join("\n");
    expect(text).toContain('assigned "Update the incident escalation SOP" to Dana Okafor');
    expect(text).toContain('unassigned "Update the incident escalation SOP"');
    expect(text).not.toContain('published "Update the incident escalation SOP"');
  });
});
