/**
 * PO-1811 EX-4 and EX-5: the Rich editor's markdown parser, the markdown-it
 * that the browser bundle runs when a document opens in the editor.
 *
 * The editor (ui/src/components/MarkdownEditor/MarkdownEditor.tsx) loads a
 * body through escapeUnknownInlineHtml and tiptap-markdown, which renders it
 * with markdown-it configured by the editor's `Markdown.configure({ … })` plus
 * each extension's parse setup: the task-list plugin and the `:::` containers
 * (callout, toggle, columns). This builds the same parser from the same modules,
 * with the options read from the editor's source (the component itself needs a
 * browser), so a markdown-it upgrade or an option change shows up here.
 *
 * EX-4: the corpus in tests/src/lib/markdown_corpus.js parses to the same HTML
 * as the golden recorded before the dependency upgrade
 * (test/characterization/__golden__/po-1811-editor-markdown.json). Raw HTML is
 * on in the editor, so its HTML is ProseMirror's input, not a page: that no
 * script runs in the editor is the browser spec's to prove (CN-DOC-025).
 *
 * EX-5: the pathological corpus parses within a fixed limit.
 *
 * Recording the golden: CAPTURE_GOLDEN=1 npx vitest run test/editor-markdown-golden.test.ts
 * on the tree before an upgrade. After an upgrade a difference is a behaviour
 * change to report, never a fixture to refresh.
 */
import { readFileSync } from "node:fs";
import { describe, it, expect, afterAll } from "vitest";
import MarkdownIt from "markdown-it";
import taskLists from "markdown-it-task-lists";
import { setupCalloutContainer } from "../ui/src/components/MarkdownEditor/extensions/Callout";
import { setupToggleContainer } from "../ui/src/components/MarkdownEditor/extensions/Toggle";
import { setupColumnsContainers } from "../ui/src/components/MarkdownEditor/extensions/Columns";
import { escapeUnknownInlineHtml } from "../ui/src/lib/html-tag-allowlist";
import { Golden } from "./characterization/golden.js";
import { EX4_CASES, EX5_CASES } from "../tests/src/lib/markdown_corpus.js";

/** EX-5's limit for one parse. The editor's parser takes milliseconds today. */
const RENDER_LIMIT_MS = 1000;

const golden = new Golden("po-1811-editor-markdown");
afterAll(() => golden.flush());

const EDITOR_SOURCE = new URL("../ui/src/components/MarkdownEditor/MarkdownEditor.tsx", import.meta.url);

/** One boolean option of the editor's Markdown.configure({ … }). */
function editorOption(name: string): boolean {
  const options = readFileSync(EDITOR_SOURCE, "utf8").match(/Markdown\.configure\(\{([^}]*)\}\)/)?.[1] ?? "";
  const value = options.match(new RegExp(`\\b${name}: (true|false)\\b`))?.[1];
  if (!value) throw new Error(`MarkdownEditor.tsx: Markdown.configure has no literal "${name}" option`);
  return value === "true";
}

/** The editor's parser: tiptap-markdown's options, then the extensions' setups. */
function editorParser(): MarkdownIt {
  const md = new MarkdownIt({ html: editorOption("html"), linkify: editorOption("linkify"), breaks: editorOption("breaks") });
  md.use(taskLists);
  setupCalloutContainer(md);
  setupToggleContainer(md);
  setupColumnsContainers(md);
  return md;
}

const md = editorParser();
const parse = (body: string) => md.render(escapeUnknownInlineHtml(body));

describe("PO-1811 Rich editor markdown parser", () => {
  it("EX-4 the Rich editor's markdown parser (raw HTML on, linkify off, container blocks, task lists) gives the same HTML", () => {
    // Given the EX-4 corpus. When each document is parsed for the Rich editor.
    for (const [name, body] of Object.entries(EX4_CASES)) {
      // Then it is the HTML recorded before the upgrade.
      golden.check(name, parse(body));
    }
    // And the editor-only shapes come out as the editor's nodes expect them.
    const blocks = parse(EX4_CASES["container-blocks"]);
    expect(blocks).toContain('data-callout="tip"');
    expect(blocks).toContain("<summary>Click me</summary>");
    expect((blocks.match(/data-column[^s]/g) || []).length).toBe(2);
    const lists = parse(EX4_CASES.lists);
    expect(lists).toContain('class="contains-task-list"');
    expect(lists).toMatch(/<input class="task-list-item-checkbox" checked="" disabled="" type="checkbox">\s*done task/);
    // And linkify is off: a bare URL stays text for the editor's own link mark.
    expect(parse(EX4_CASES["bare-urls"])).not.toContain("<a href=");
    // And a javascript: link is never a link, even with raw HTML on.
    expect(parse(EX4_CASES["unsafe-links"])).not.toMatch(/<a href="javascript:/i);
  });

  it("EX-5 the pathological corpus renders within the limit", () => {
    // Given each pathological input. When the editor parses it.
    const slow: string[] = [];
    for (const [name, body] of Object.entries(EX5_CASES)) {
      const started = performance.now();
      const html = parse(body);
      const ms = Math.round(performance.now() - started);
      if (ms >= RENDER_LIMIT_MS) slow.push(`${name}: ${body.length} characters took ${ms} ms`);
      expect(html.length, `${name}: parsed to something`).toBeGreaterThan(0);
    }
    // Then every parse finishes within the limit.
    expect(slow, `parses over ${RENDER_LIMIT_MS} ms: ${slow.join("; ")}`).toEqual([]);
  });
});
