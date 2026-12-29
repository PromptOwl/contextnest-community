/**
 * PO-1811 EX-4 and EX-5: the published-page renderer (src/site/markdown.ts,
 * markdown-it with raw HTML off and linkify on), used by public /p pages and
 * the docs site.
 *
 * EX-4: the corpus in tests/src/lib/markdown_corpus.js renders to the same
 * HTML as the golden recorded before the dependency upgrade
 * (test/characterization/__golden__/po-1811-publish-markdown.json), links stay
 * intact, and nothing that could run (a script tag, an event handler, a
 * javascript: link) reaches the page.
 *
 * EX-5: inputs that made markdown-it/linkify-it super-linear render within a
 * fixed limit, and a /p page with such a body does not stall the server.
 *
 * Recording the golden: CAPTURE_GOLDEN=1 npx vitest run test/publish-markdown-golden.test.ts
 * on the tree before an upgrade (see test/characterization/golden.ts). After an
 * upgrade a difference is a behaviour change to report, never a fixture to refresh.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { serve } from "@hono/node-server";
import { renderMarkdown } from "../src/site/markdown.js";
import { lowercaseHostServer } from "../src/shared/http-server.js";
import { Golden } from "./characterization/golden.js";
import { setupTestEnv, createTestApp, registerUser, jsonRequest } from "./helpers.js";
import { EX4_CASES, EX4_VISIBLE, EX5_CASES } from "../tests/src/lib/markdown_corpus.js";

/** EX-5's limit for one render. The fixed renderer takes tens of milliseconds. */
const RENDER_LIMIT_MS = 1000;
/** EX-5's limit for /health while a heavy /p page renders, as in the e2e twin
 *  (CN-SHARE-010). The old packages held it for 5.7 s; a busy CI runner can pass 500 ms. */
const HEALTH_LIMIT_MS = 2000;

const golden = new Golden("po-1811-publish-markdown");
afterAll(() => golden.flush());

/** The links a published page can resolve: one public document, nothing else. */
const OTHER = { href: "/p/other-doc-slug", nodeId: "nodes/other-doc" };
const resolve = (target: string) =>
  ["Other doc", "nodes/other-doc", "other-doc.md"].includes(target) ? OTHER : null;
const terms = [{ term: "Steward", href: "/d/glossary#steward" }];

const render = (body: string) => renderMarkdown(body, { resolve, terms, keepH1: true });

/** Markup that would run in a browser: a script element, an inline handler, or a script URL. */
function runnableMarkup(html: string): string[] {
  const found: string[] = [];
  if (/<script[\s>]/i.test(html)) found.push("a <script> element");
  const handler = html.match(/<[a-z][^>]*\son[a-z]+\s*=/i);
  if (handler) found.push(`an event handler: ${handler[0]}`);
  const scheme = html.match(/\s(?:href|src)\s*=\s*"\s*(?:javascript|vbscript|data:text\/html)[^"]*"/i);
  if (scheme) found.push(`a script URL: ${scheme[0]}`);
  for (const tag of ["iframe", "svg", "style", "object", "embed"]) {
    if (new RegExp(`<${tag}[\\s>]`, "i").test(html)) found.push(`a <${tag}> element`);
  }
  return found;
}

function timed<T>(fn: () => T): { ms: number; out: T } {
  const started = performance.now();
  const out = fn();
  return { ms: Math.round(performance.now() - started), out };
}

describe("PO-1811 published-page markdown renderer", () => {
  it("EX-4 the published-page renderer gives the same HTML for the corpus, links intact, no script or event handler", () => {
    // Given the EX-4 corpus. When each document is rendered for a public page.
    for (const [name, body] of Object.entries(EX4_CASES)) {
      const { html, headings, linked } = render(body);
      // Then it is the HTML recorded before the upgrade.
      golden.check(name, { html, headings, linked: [...linked].sort() });
      // And nothing in it can run.
      expect(runnableMarkup(html), `${name}: runnable markup`).toEqual([]);
    }

    // And the links of the EX-4 document work: the bare URL is a link to itself,
    // the mailto link keeps its address, and the javascript: link is not a link.
    const { html } = render(EX4_CASES["ex4-document"]);
    const url = EX4_VISIBLE.bareUrl.replace(/&/g, "&amp;");
    expect(html).toMatch(new RegExp(`<a href="${url.replace(/[.?]/g, "\\$&")}"[^>]*>${url.replace(/[.?]/g, "\\$&")}</a>`));
    expect(html).toContain(`<a href="${EX4_VISIBLE.mailtoHref}">${EX4_VISIBLE.mailtoText}</a>`);
    expect(html).not.toMatch(/<a href="javascript:/i);
    // And it is formatted: a heading, a table, a code block, list items.
    expect(html).toContain(`>${EX4_VISIBLE.heading}</h1>`);
    expect(html).toMatch(/<table>[\s\S]*<td style="text-align:center">Ana<\/td>/);
    expect(html).toContain('<pre><code class="language-js">');
    expect(html).toContain("<li>Nested item</li>");
    // And a wiki link to a public document resolves while a missing one is plain text.
    const wiki = render(EX4_CASES["wiki-links"]);
    expect(wiki.html).toContain(`<a href="${OTHER.href}">the label</a>`);
    expect(wiki.html).toContain("Missing doc");
    expect(wiki.html).not.toMatch(/<a [^>]*>Missing doc<\/a>/);
  });

  it('EX-5 a long "mailto:" run renders within 1 s', () => {
    // Given a body that is one long mailto:-like string. When it renders.
    const { ms, out } = timed(() => render(EX5_CASES["mailto-run"]));
    // Then it finishes within the limit and the text is still there.
    expect(ms, `rendering ${EX5_CASES["mailto-run"].length} characters of "mailto:" took ${ms} ms`).toBeLessThan(RENDER_LIMIT_MS);
    expect(out.html).toContain("mailto:");
  });

  it("EX-5 unmatched quotes, a long inline HTML run and a multi-line link reference definition render within the limit", () => {
    // Given each guard input. When it renders. Then within the limit, as text.
    for (const name of ["unmatched-quotes", "inline-html-run", "multiline-reference-definition"] as const) {
      const body = EX5_CASES[name];
      const { ms, out } = timed(() => render(body));
      expect(ms, `${name}: rendering ${body.length} characters took ${ms} ms`).toBeLessThan(RENDER_LIMIT_MS);
      expect(out.html.length, `${name}: rendered something`).toBeGreaterThan(0);
      expect(runnableMarkup(out.html), `${name}: runnable markup`).toEqual([]);
    }
  });

  describe("on a real socket", () => {
    let env: ReturnType<typeof setupTestEnv>;
    let server: Server;
    let base: string;
    let link: string;

    beforeAll(async () => {
      env = setupTestEnv();
      const app = await createTestApp("key");
      const owner = await registerUser(app, "po1811-publisher@example.com");
      const { data: created } = await jsonRequest(app, "POST", "/nests", { name: "PO-1811 heavy page" }, owner.apiKey);
      const nestId = created.nest.id as string;
      const doc = await jsonRequest(
        app,
        "POST",
        `/nests/${nestId}/nodes`,
        { title: "Heavy page", content: `# Heavy page\n\n${EX5_CASES["mailto-run"]}\n` },
        owner.apiKey,
      );
      expect(doc.status, JSON.stringify(doc.data).slice(0, 200)).toBeLessThan(300);
      const pub = await jsonRequest(app, "POST", `/nests/${nestId}/publications`, { node_id: doc.data.node.id }, owner.apiKey);
      expect(pub.status, JSON.stringify(pub.data).slice(0, 200)).toBeLessThan(300);
      link = new URL(pub.data.link).pathname;
      server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1", createServer: lowercaseHostServer }) as Server;
      await new Promise<void>((r) => (server.listening ? r() : server.once("listening", () => r())));
      base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });

    afterAll(async () => {
      await new Promise<void>((r) => server?.close(() => r()));
      await env?.cleanup();
    });

    it("EX-5 /health answers within 2 s while a /p page with the payload renders", async () => {
      // Given a public page whose body is the mailto: run.
      // When a stranger opens it, and /health is asked again and again meanwhile.
      let pageDone = false;
      const page = fetch(`${base}${link}`).then(async (res) => {
        const body = await res.text();
        pageDone = true;
        return { status: res.status, body };
      });
      const waits: number[] = [];
      while (!pageDone) {
        const started = performance.now();
        const res = await fetch(`${base}/health`);
        await res.arrayBuffer();
        waits.push(Math.round(performance.now() - started));
        expect(res.status).toBe(200);
      }
      const { status, body } = await page;
      // Then the page is served, and /health never waited past the limit.
      expect(status).toBe(200);
      expect(body).toContain("Heavy page");
      expect(Math.max(...waits), `/health waits while the page rendered (ms): ${waits.join(", ")}`).toBeLessThan(HEALTH_LIMIT_MS);
    }, 60_000);
  });
});
