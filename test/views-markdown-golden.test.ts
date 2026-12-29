/**
 * PO-1811 EX-4 and EX-5: the view renderer (src/views/render.ts, markdown-it
 * with raw HTML off and linkify on) behind a view's hosted page and its /p
 * page.
 *
 * EX-4: the corpus in tests/src/lib/markdown_corpus.js renders, as a view's
 * intro and as an md block, to the same HTML as the golden recorded before
 * the dependency upgrade (test/characterization/__golden__/po-1811-views-markdown.json),
 * and raw HTML stays escaped.
 *
 * EX-5: the pathological corpus renders within a fixed limit.
 *
 * Recording the golden: CAPTURE_GOLDEN=1 npx vitest run test/views-markdown-golden.test.ts
 * on the tree before an upgrade. After an upgrade a difference is a behaviour
 * change to report, never a fixture to refresh.
 */
import { describe, it, expect, afterAll } from "vitest";
import { renderPublicViewPage, renderViewPage } from "../src/views/render.js";
import { Golden } from "./characterization/golden.js";
import { EX4_CASES, EX5_CASES, EX4_VISIBLE } from "../tests/src/lib/markdown_corpus.js";

/** EX-5's limit for one render. The fixed renderer takes tens of milliseconds. */
const RENDER_LIMIT_MS = 1000;

const golden = new Golden("po-1811-views-markdown");
afterAll(() => golden.flush());

/** In-app links for a member: one known document. */
const resolveLink = (target: string) => (target === "Other doc" ? "/nest/n1?doc=nodes%2Fother-doc" : null);

/** The member page with the body as its intro and as one md block. */
const memberPage = (body: string) =>
  renderViewPage({
    title: "Golden view",
    intro: body,
    blocks: [{ index: 0, id: "b1", kind: "md", ok: true, text: body }],
    frameUrl: (id) => `/frame/${id}`,
    resolveLink,
  });

/** The public /p page of the view: the body as its intro. */
const publicPage = (body: string) => renderPublicViewPage({ title: "Golden view", intro: body, blockCount: 1 });

/** The page's <main>: everything the markdown renders into (the shell around it is fixed CSS). */
function mainOf(page: string): string {
  const m = /<main[^>]*>([\s\S]*)<\/main>/.exec(page);
  if (!m) throw new Error(`no <main> in the page: ${page.slice(0, 200)}`);
  return m[1];
}

/** Markup that would run: a script element, an inline handler, a script URL. */
function runnableMarkup(html: string): string[] {
  const found: string[] = [];
  if (/<script[\s>]/i.test(html)) found.push("a <script> element");
  const handler = html.match(/<[a-z][^>]*\son[a-z]+\s*=/i);
  if (handler) found.push(`an event handler: ${handler[0]}`);
  const scheme = html.match(/\s(?:href|src)\s*=\s*"\s*(?:javascript|vbscript|data:text\/html)[^"]*"/i);
  if (scheme) found.push(`a script URL: ${scheme[0]}`);
  for (const tag of ["iframe", "svg", "object", "embed"]) {
    if (new RegExp(`<${tag}[\\s>]`, "i").test(html)) found.push(`a <${tag}> element`);
  }
  return found;
}

describe("PO-1811 view markdown renderer", () => {
  it("EX-4 the view renderer output is unchanged and raw HTML stays escaped", () => {
    // Given the EX-4 corpus. When each document is a view's intro and md block.
    for (const [name, body] of Object.entries(EX4_CASES)) {
      const member = memberPage(body);
      const pub = publicPage(body);
      // Then both pages are the HTML recorded before the upgrade.
      golden.check(name, { member: mainOf(member), public: mainOf(pub) });
      // And raw HTML in the body stays text.
      expect(runnableMarkup(member), `${name} member: runnable markup`).toEqual([]);
      expect(runnableMarkup(pub), `${name} public: runnable markup`).toEqual([]);
    }
    const page = publicPage(EX4_CASES["raw-html"]);
    expect(page).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(page).toContain("&lt;img src=x onerror=alert(1)&gt;");
    // And the EX-4 document's links work.
    const doc = publicPage(EX4_CASES["ex4-document"]);
    expect(doc).toContain(`<a href="${EX4_VISIBLE.bareUrl}">${EX4_VISIBLE.bareUrl}</a>`);
    expect(doc).toContain(`<a href="${EX4_VISIBLE.mailtoHref}">${EX4_VISIBLE.mailtoText}</a>`);
    expect(memberPage(EX4_CASES["wiki-links"])).toContain('<a href="/nest/n1?doc=nodes%2Fother-doc" target="_top">the label</a>');
  });

  it("EX-5 the pathological corpus renders within the limit", () => {
    // Given each pathological input. When it is a view's intro.
    const slow: string[] = [];
    for (const [name, body] of Object.entries(EX5_CASES)) {
      const started = performance.now();
      const html = publicPage(body);
      const ms = Math.round(performance.now() - started);
      if (ms >= RENDER_LIMIT_MS) slow.push(`${name}: ${body.length} characters took ${ms} ms`);
      expect(runnableMarkup(html), `${name}: runnable markup`).toEqual([]);
    }
    // Then every page renders within the limit.
    expect(slow, `renders over ${RENDER_LIMIT_MS} ms: ${slow.join("; ")}`).toEqual([]);
  });
});
