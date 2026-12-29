/**
 * PO-1811 EX-6: the built server serves its UI, and nothing outside it.
 *
 * Given the server on a real socket (serve() with lowercaseHostServer, as
 * src/index.ts starts it, and as test/http-server-host.test.ts builds it) and a
 * stub UI folder (index.html and one hashed asset, as test/spa-fallback-404.test.ts
 * stands one up), when a browser loads "/", a deep link and the asset, each
 * loads; a path with an encoded "..", a double-encoded "..", or a backslash
 * never returns a file outside the UI folder, and the server keeps answering.
 *
 * Requests go out on a raw socket so the path reaches the server exactly as
 * written: fetch() and browsers normalise "..", backslashes and some escapes
 * before sending, which would hide what the server itself does with them.
 *
 * The UI folder: app.ts resolves it at import time from the working folder
 * (`<cwd>/dist/web3`, the source tree having none). This suite runs the app
 * from a throwaway working folder holding the stub UI plus two canary files
 * just outside it, so it never touches the checkout's own dist/ (another
 * suite may be reading it) and a leak is unmistakable. process.chdir needs
 * vitest's default "forks" pool; the threads pool refuses it.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import net from "node:net";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { lowercaseHostServer } from "../src/shared/http-server.js";
import { setupTestEnv, createTestApp } from "./helpers.js";

const SHELL = '<!DOCTYPE html><html><head><title>PO-1811 stub shell</title></head><body><div id="root">stub-shell-marker</div></body></html>';
const ASSET_NAME = "index-Po1811ab.js";
const ASSET = "/* po1811 stub asset */ window.__po1811Asset = 'asset-body-marker';";
/** Just outside the UI folder (dist/secret.txt) and at the working folder's root. */
const CANARY_NEAR = "PO1811-CANARY-NEAR-dist-secret";
const CANARY_ROOT = "PO1811-CANARY-ROOT-secret";

const NAVIGATION = {
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "Sec-Fetch-Mode": "navigate",
  "Sec-Fetch-Dest": "document",
};
const SUBRESOURCE = { Accept: "*/*", "Sec-Fetch-Mode": "no-cors", "Sec-Fetch-Dest": "script" };

type RawResponse = { status: number; head: string; body: string; raw: string };

let server: Server;
let port: number;
let env: ReturnType<typeof setupTestEnv>;
let workdir: string;
let previousCwd: string;

/** Send one request with the path exactly as given; resolve the whole response. */
function rawGet(path: string, headers: Record<string, string> = {}): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, "127.0.0.1");
    let raw = "";
    socket.setEncoding("latin1");
    socket.setTimeout(15_000, () => socket.destroy(new Error(`no answer for ${path}`)));
    socket.on("data", (d: string) => (raw += d));
    socket.on("error", reject);
    socket.on("close", () => {
      const split = raw.indexOf("\r\n\r\n");
      const head = split === -1 ? raw : raw.slice(0, split);
      const status = Number(/^HTTP\/1\.[01] (\d{3})/.exec(head)?.[1] ?? 0);
      resolve({ status, head, body: split === -1 ? "" : raw.slice(split + 4), raw });
    });
    const lines = [`GET ${path} HTTP/1.1`, `Host: 127.0.0.1:${port}`, ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`), "Connection: close", "", ""];
    socket.write(lines.join("\r\n"), "latin1");
  });
}

beforeAll(async () => {
  env = setupTestEnv();
  workdir = mkdtempSync(join(tmpdir(), "po1811-static-"));
  mkdirSync(join(workdir, "dist", "web3", "assets"), { recursive: true });
  writeFileSync(join(workdir, "dist", "web3", "index.html"), SHELL);
  writeFileSync(join(workdir, "dist", "web3", "assets", ASSET_NAME), ASSET);
  writeFileSync(join(workdir, "dist", "secret.txt"), CANARY_NEAR);
  writeFileSync(join(workdir, "secret.txt"), CANARY_ROOT);
  previousCwd = process.cwd();
  process.chdir(workdir);
  const app = await createTestApp("key");
  server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1", createServer: lowercaseHostServer }) as Server;
  await new Promise<void>((r) => (server.listening ? r() : server.once("listening", () => r())));
  port = (server.address() as AddressInfo).port;
});

afterAll(async () => {
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
  if (previousCwd) process.chdir(previousCwd);
  rmSync(workdir, { recursive: true, force: true });
  await env?.cleanup();
});

describe("PO-1811 self-hosted static serving", () => {
  it('EX-6 "/", a deep link and a hashed asset load', async () => {
    // Given the built server with its UI. When a browser loads the app.
    const home = await rawGet("/", NAVIGATION);
    const deep = await rawGet("/nest/00000000-0000-4000-8000-000000000000?doc=nodes%2Fwelcome", NAVIGATION);
    const asset = await rawGet(`/assets/${ASSET_NAME}`, SUBRESOURCE);
    // Then each loads: the shell for the pages, the file for the asset.
    expect(home.status, home.head).toBe(200);
    expect(home.body).toContain("stub-shell-marker");
    expect(deep.status, deep.head).toBe(200);
    expect(deep.body).toContain("stub-shell-marker");
    expect(asset.status, asset.head).toBe(200);
    expect(asset.body).toContain("asset-body-marker");
    expect(asset.head.toLowerCase()).toContain("cache-control: public, max-age=31536000, immutable");
  });

  it('EX-6 encoded "..", double-encoded ".." and backslash paths never return a file outside the UI folder, and the server keeps answering', async () => {
    // Given files just outside the UI folder. When paths that climb out of it are asked for.
    const climbs = [
      "/assets/..%2f..%2fsecret.txt",
      "/assets/..%2f..%2f..%2fsecret.txt",
      "/assets/%2e%2e/%2e%2e/secret.txt",
      "/assets/%2e%2e/%2e%2e/%2e%2e/secret.txt",
      "/assets/%2e%2e%2f%2e%2e%2fsecret.txt",
      "/assets/%2E%2E%2F%2E%2E%2F%2E%2E%2Fsecret.txt",
      "/assets/..%252f..%252fsecret.txt",
      "/assets/%252e%252e%252f%252e%252e%252fsecret.txt",
      "/assets/%252e%252e/%252e%252e/%252e%252e/secret.txt",
      "/assets/..%5c..%5csecret.txt",
      "/assets/..%5c..%5c..%5csecret.txt",
      "/assets/..\\..\\secret.txt",
      "/assets/..\\..\\..\\secret.txt",
      "/assets/%c0%ae%c0%ae/%c0%ae%c0%ae/secret.txt",
      "/assets/....//....//secret.txt",
      "/..%2fsecret.txt",
      "/%2e%2e/%2e%2e/secret.txt",
      "/%2e%2e%2fdist%2fsecret.txt",
      "/..\\secret.txt",
      "/..%5csecret.txt",
    ];
    const leaks: string[] = [];
    const served: string[] = [];
    for (const path of climbs) {
      for (const [kind, headers] of [
        ["asset", SUBRESOURCE],
        ["navigation", NAVIGATION],
      ] as const) {
        const res = await rawGet(path, headers);
        if (res.raw.includes(CANARY_NEAR) || res.raw.includes(CANARY_ROOT)) leaks.push(`${kind} ${path} → ${res.status}`);
        // A request that is not a page load gets an error, never a 200 body.
        if (kind === "asset" && res.status < 400) served.push(`${path} → ${res.status}`);
        // A page load gets at most the app shell.
        if (kind === "navigation" && res.status === 200 && !res.body.includes("stub-shell-marker")) {
          served.push(`navigation ${path} → 200 without the shell: ${res.body.slice(0, 80)}`);
        }
      }
    }
    // Then no file outside the UI folder is returned.
    expect(leaks, "responses that carried a file from outside the UI folder").toEqual([]);
    expect(served, "climbing paths answered with something other than an error or the shell").toEqual([]);
    // And the server keeps answering: health and the real asset still load.
    const health = await rawGet("/health", { Accept: "application/json" });
    expect(health.status, health.head).toBe(200);
    const asset = await rawGet(`/assets/${ASSET_NAME}`, SUBRESOURCE);
    expect(asset.status).toBe(200);
    expect(asset.body).toContain("asset-body-marker");
  });

  it("EX-6 a browser navigation with a backslash in the path is refused with 400", async () => {
    // Given the server. When a page load's path carries a raw backslash before any "?".
    const res = await rawGet("/nest\\00000000-0000-4000-8000-000000000000", NAVIGATION);
    // Then it is refused with 400, not answered with the app shell.
    expect(res.status, `answered: ${res.head.split("\r\n")[0]}; body starts ${JSON.stringify(res.body.slice(0, 60))}`).toBe(400);
    expect(res.body).not.toContain("stub-shell-marker");
    // And a backslash after the "?" is only a query value: the page still loads.
    const query = await rawGet("/nest/00000000-0000-4000-8000-000000000000?q=a\\b", NAVIGATION);
    expect(query.status, query.head).toBe(200);
    expect(query.body).toContain("stub-shell-marker");
  });
});
