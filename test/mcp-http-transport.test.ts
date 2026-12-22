/**
 * PO-1811 EX-8: MCP over HTTP on a real socket.
 *
 * Given a valid API key, an MCP client (the SDK's own Streamable HTTP client,
 * as an agent connects) lists the tools and calls context_search, and gets
 * results. A malformed or oversized JSON body gets a 4xx, and the server stays
 * up: the next call works.
 *
 * The server runs with serve() and lowercaseHostServer, as src/index.ts starts
 * it, so hono's and @hono/node-server's request and body handling are the ones
 * in play. MAX_BODY_BYTES is lowered for the suite so "oversized" needs only a
 * few megabytes; the chunked case has no Content-Length, so the server's own
 * cap does not see it and the MCP transport's limit (4 MB) answers.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import http from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { serve } from "@hono/node-server";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { lowercaseHostServer } from "../src/shared/http-server.js";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, settleSeals } from "./helpers.js";

const MAX_BODY_BYTES = 1024 * 1024;
const WORD = "zanzibarquokka";
const TITLE = "PO-1811 transport probe";

let env: ReturnType<typeof setupTestEnv>;
let server: Server;
let base: string;
let apiKey: string;
let nestId: string;
let previousMax: string | undefined;

type Raw = { status: number; body: string };

/** POST to the nest's MCP endpoint with node's http client; `chunked` omits Content-Length. */
function post(body: string | Buffer, opts: { chunked?: boolean } = {}): Promise<Raw> {
  return new Promise((resolve, reject) => {
    const url = new URL(`/nests/${nestId}/mcp`, base);
    const payload = typeof body === "string" ? Buffer.from(body) : body;
    const req = http.request(
      url,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          ...(opts.chunked ? {} : { "Content-Length": String(payload.length) }),
        },
      },
      (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (d) => (text += d));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: text }));
      },
    );
    // A server that answers before reading everything may reset the upload; the answer still counts.
    req.on("error", (err: NodeJS.ErrnoException) => (err.code === "EPIPE" || err.code === "ECONNRESET" ? undefined : reject(err)));
    if (opts.chunked) {
      const step = 64 * 1024;
      for (let i = 0; i < payload.length; i += step) req.write(payload.subarray(i, i + step));
      req.end();
    } else {
      req.end(payload);
    }
  });
}

async function connectAgent(): Promise<Client> {
  const agent = new Client({ name: "po1811-transport", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(`/nests/${nestId}/mcp`, base), {
    requestInit: { headers: { Authorization: `Bearer ${apiKey}` } },
  });
  await agent.connect(transport);
  return agent;
}

async function searchText(agent: Client): Promise<string> {
  const result = await agent.callTool({ name: "context_search", arguments: { query: WORD } });
  const text = ((result.content ?? []) as Array<{ text?: string }>).map((c) => c.text ?? "").join("\n");
  expect(result.isError, `context_search answered an error: ${text}`).toBeFalsy();
  return text;
}

beforeAll(async () => {
  previousMax = process.env.MAX_BODY_BYTES;
  process.env.MAX_BODY_BYTES = String(MAX_BODY_BYTES);
  env = setupTestEnv();
  const app = await createTestApp("key");
  const owner = await registerUser(app, "po1811-mcp-transport@example.com");
  apiKey = owner.apiKey;
  const { data } = await jsonRequest(app, "POST", "/nests", { name: "PO-1811 MCP transport" }, apiKey);
  nestId = data.nest.id;
  const doc = await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, { title: TITLE, content: `# ${TITLE}\n\nThe ${WORD} lives here.\n` }, apiKey);
  expect(doc.status, JSON.stringify(doc.data).slice(0, 200)).toBeLessThan(300);
  await settleSeals();
  server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1", createServer: lowercaseHostServer }) as Server;
  await new Promise<void>((r) => (server.listening ? r() : server.once("listening", () => r())));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
  if (previousMax === undefined) delete process.env.MAX_BODY_BYTES;
  else process.env.MAX_BODY_BYTES = previousMax;
  await env?.cleanup();
});

describe("PO-1811 MCP over HTTP", () => {
  it("EX-8 an SDK client with an API key lists tools and gets context_search results", async () => {
    // Given a valid API key. When an MCP client connects and lists the tools.
    const agent = await connectAgent();
    try {
      const { tools } = await agent.listTools();
      const names = tools.map((t) => t.name);
      // Then the tools are there.
      for (const tool of ["context_search", "context_get", "context_create", "context_update"]) expect(names).toContain(tool);
      // And context_search finds the document.
      expect(await searchText(agent)).toContain(TITLE);
    } finally {
      await agent.close();
    }
  });

  it("EX-8 malformed JSON → 400 -32700, a non-JSON-RPC body → 400, oversized with Content-Length → 413, oversized chunked → 413, and the next call works", async () => {
    const agent = await connectAgent();
    try {
      // Malformed JSON.
      const malformed = await post('{"jsonrpc":"2.0","id":1,"method":"tools/list",');
      expect(malformed.status, malformed.body).toBe(400);
      expect(JSON.parse(malformed.body)).toMatchObject({ jsonrpc: "2.0", error: { code: -32700 } });
      expect(await searchText(agent)).toContain(TITLE);

      // JSON that is not JSON-RPC.
      const notRpc = await post(JSON.stringify({ hello: "world" }));
      expect(notRpc.status, notRpc.body).toBe(400);
      expect(JSON.parse(notRpc.body)).toMatchObject({ jsonrpc: "2.0", error: { code: -32700 } });
      expect(await searchText(agent)).toContain(TITLE);

      // Oversized, declared with Content-Length: the server's own cap.
      const big = JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "context_search", arguments: { query: "x".repeat(MAX_BODY_BYTES * 2) } } });
      const declared = await post(big);
      expect(declared.status, declared.body.slice(0, 200)).toBe(413);
      expect(JSON.parse(declared.body).error).toMatch(/too large/i);
      expect(await searchText(agent)).toContain(TITLE);

      // Oversized and chunked (no Content-Length): the MCP transport's limit.
      const huge = JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "context_search", arguments: { query: "y".repeat(5 * 1024 * 1024) } } });
      const chunked = await post(huge, { chunked: true });
      expect(chunked.status, chunked.body.slice(0, 200)).toBe(413);
      expect(JSON.parse(chunked.body)).toMatchObject({ jsonrpc: "2.0", error: { code: -32000 } });

      // Then the server stays up: the next call works, and so does /health.
      expect(await searchText(agent)).toContain(TITLE);
      const health = await fetch(`${base}/health`);
      expect(health.status).toBe(200);
    } finally {
      await agent.close();
    }
  });
});
