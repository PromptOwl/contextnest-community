import { it, expect, beforeAll, afterAll } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";
const enc = encodeURIComponent;
let env: any, app: any, priya: any, dana: any, vic: any, nestId: string;
beforeAll(async () => {
  env = setupTestEnv();
  process.env.EXPERIMENTAL_AGENT_STREAM = "true";
  process.env.TEAM_CHAT_ENABLED = "true";
  app = await createTestApp("key", {});
  priya = await registerUser(app, "priya@fernhill.test", "Priya");
  await resetAuthRateLimit();
  dana = await registerUser(app, "dana@fernhill.test", "Dana");
  await resetAuthRateLimit();
  vic = await registerUser(app, "vic@fernhill.test", "Vic");
  await resetAuthRateLimit();
  nestId = (await jsonRequest(app, "POST", "/nests", { name: "J" }, priya.apiKey)).data.nest.id;
  await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: dana.email, permission: "write" }, priya.apiKey);
  await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: vic.email, permission: "read" }, priya.apiKey);
  await jsonRequest(app, "POST", `/nests/${nestId}/channels`, { name: "leadership", private: true }, priya.apiKey);
  const pp = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${enc("nodes/channels/leadership")}/annotations`, { body: "The acquisition code is ZEBRAFORTYTWO, keep it quiet." }, priya.apiKey);
  console.log("POST", pp.status);
}, 60_000);
afterAll(async () => { await env.cleanup(); });
it("baseline: REST and MCP for a writer / reader outside a private channel", async () => {
  const out: Record<string, boolean> = {};
  for (const [who, u] of [["priya-owner", priya], ["dana-writer", dana], ["vic-reader", vic]] as const) {
    const { handleServerToolCall } = await import("../src/mcp/server-routes.js");
    for (const cap of ["read", "write"] as const) for (const cc of [true, false]) {
      const r: any = await handleServerToolCall("context_search", { nest: nestId, query: "acquisition" }, u.userId, u.email, null, "http://localhost", null, null, { agent: "hootie" }, false, cap, cc);
      out[`${who} direct ${cap} cc=${cc}`] = JSON.stringify(r).includes("keep it quiet");
    }
    out[`${who} REST channel search`] = JSON.stringify((await jsonRequest(app, "GET", `/nests/${nestId}/channels/search?q=acquisition`, undefined, u.apiKey)).data).includes("keep it quiet");
    out[`${who} REST doc search`] = JSON.stringify((await jsonRequest(app, "GET", `/nests/${nestId}/search?q=acquisition`, undefined, u.apiKey)).data).includes("keep it quiet");
    out[`${who} REST channel read`] = JSON.stringify((await jsonRequest(app, "GET", `/nests/${nestId}/channels/leadership`, undefined, u.apiKey)).data).includes("keep it quiet");
    const mcp = await app.request(`/nests/${nestId}/mcp`, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: `Bearer ${u.apiKey}` }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "context_search", arguments: { query: "acquisition" } } }) });
    out[`${who} MCP context_search`] = (await mcp.text()).includes("keep it quiet");
  }
  console.log("BASELINE", JSON.stringify(out, null, 1));
  expect(out).toBeTruthy();
});
