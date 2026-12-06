/**
 * guardedFetch: a response body the reader cancels while the server is still
 * sending (an MCP client closing its event stream, a run ending mid-read)
 * must stop quietly. It used to take the whole process down: the Node stream
 * kept pushing into a web stream that was already closed
 * ("Invalid state: Controller is already closed"), outside any try.
 */
import { describe, it, expect, afterEach } from "vitest";
import http from "node:http";
import { guardedFetch } from "../src/metacognition/net.js";

afterEach(() => {
  delete process.env.METACOGNITION_ALLOW_PRIVATE_URLS;
});

describe("guardedFetch: cancel mid-stream", () => {
  it("a cancelled body stops reading; nothing throws afterwards", async () => {
    process.env.METACOGNITION_ALLOW_PRIVATE_URLS = "true"; // a local server, for the test
    const thrown: unknown[] = [];
    const onUncaught = (e: unknown) => thrown.push(e);
    process.on("uncaughtException", onUncaught);
    let closedByClient = false;
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      const t = setInterval(() => res.write(`data: ${"x".repeat(2048)}\n\n`), 2);
      res.on("close", () => {
        closedByClient = true;
        clearInterval(t);
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    const port = (server.address() as any).port;
    try {
      const fetchIt = guardedFetch({ maxBytes: 10_000_000, timeoutMs: 5000 });
      const res = await fetchIt(`http://127.0.0.1:${port}/events`);
      const reader = res.body!.getReader();
      await reader.read();
      await reader.cancel();
      await new Promise((r) => setTimeout(r, 300));
      expect(thrown).toEqual([]);
      // Cancelling hangs up: the server stops sending.
      expect(closedByClient).toBe(true);
    } finally {
      process.off("uncaughtException", onUncaught);
      server.close();
    }
  });
});
