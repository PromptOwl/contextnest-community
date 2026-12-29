/**
 * Document rendering (PO-1811) — CN-DOC-025, CN-DOC-026
 *
 * Under test: one document read in the reader (view mode, react-markdown) and
 * in the Rich editor (edit mode, TipTap fed by markdown-it with raw HTML on and
 * linkify off): ui/src/components/DocumentEditor.tsx and
 * ui/src/components/MarkdownEditor/MarkdownEditor.tsx.
 *
 * PO-1811 upgrades markdown-it and linkify-it. These tests hold what a person
 * sees before and after: the document opens formatted, its links go where they
 * say, none of its script runs (EX-4), and a document made of the inputs that
 * made markdown-it super-linear opens in the limit (EX-5). The documents come
 * from tests/src/lib/markdown_corpus.js, the same text the vitest goldens
 * (test/*-markdown-golden.test.ts) render.
 *
 * Conventions
 * -----------
 * - primary_user owns every nest and opens the document in the Rich editor
 *   (an owner lands in edit mode). secondary_user, shared the nest as a
 *   viewer, reads it in the reader (a viewer lands in view mode). Each test
 *   creates its own AUTO_ nest and seeds its document over REST; the UI is
 *   driven only to read it. Nests are deleted after each test, and the
 *   viewer's inbox is settled for that nest only.
 * - A payload that ran would set window.__cnPo1811Xss and open a dialog; the
 *   probe listens for both from before the page loads.
 * - Opening a document, in either view, must not rewrite it: the stored body
 *   is read back over REST at the end.
 */

import { test, expect } from '../../src/lib/base_test.js';
import { samples } from '../../src/lib/roles.js';
import DocumentRenderingPage from '../../src/page_factory/app/document_rendering_page.js';
import { EX4_DOCUMENT, EX4_VISIBLE, EX5_DOCUMENT } from '../../src/lib/markdown_corpus.js';
import { summarize, armXssProbe } from '../../src/lib/rendered_markup.js';

const primaryRole = samples.primary_user ?? null;
const secondaryRole = samples.secondary_user ?? null;

/** A write on a shared server can take a while to land. */
const WRITE = { timeout: 60_000 };

/**
 * EX-5: how long the pathological document (about 700 KB) may take to appear
 * in each view, from the navigation that opens it. Measured on the local
 * server before the upgrade: the reader about 4.5 to 4.9 s and the Rich editor
 * about 2.2 s, nearly all of it the browser laying the text out (the reader
 * does not use markdown-it; the editor's markdown-it parse, linkify off, takes
 * milliseconds). Each limit keeps a 10x margin over that, so this test catches
 * a view that hangs or goes super-linear, not a small slowdown: the unit tests
 * (test/editor-markdown-golden.test.ts) hold the parser to a tight limit.
 */
const READER_LIMIT_MS = 50_000;
const EDITOR_LIMIT_MS = 25_000;

const DOC_TITLE = 'PO1811 rendering probe';

test.describe('Document rendering', { tag: ['@regression', '@area-content-documents-tables-and-views', '@area-nest-home-and-information-architecture', '@journey-invited-member', '@journey-nest-owner'] }, () => {
  test.skip(!primaryRole || !secondaryRole, 'primary_user and secondary_user are both needed. See tests/env.template.');

  const cleanups = [];
  test.afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()().catch(() => {});
    }
  });

  /**
   * An owner's AUTO_ nest holding one document with `content`, shared with
   * secondary_user as a viewer.
   */
  async function seededDocument({ primary_user, secondary_user }, commonFunction, suffix, content) {
    await primary_user.initialize();
    await secondary_user.initialize();
    const api = primary_user.newDocumentApi;
    test.skip(!(await api.canCreateNests()), 'This account may not create nests here.');
    const nest = await api.createNest(commonFunction.generateEntityName(suffix), 'Document rendering suite (safe to delete)');
    cleanups.push(() => api.deleteCreatedNests());
    const doc = await api.createDocument(nest.id, { title: DOC_TITLE, content });
    await api.addCollaborator(nest.id, secondaryRole.email, 'read');
    cleanups.push(() => secondary_user.newDocumentApi.settleNotificationsFor(nest.id));
    return { api, nest, doc };
  }

  /** The stored body, as written (GET …/nodes/:id?format=raw). */
  async function storedBody(api, nestId, nodeId) {
    const res = await api.page.request.get(`/nests/${nestId}/nodes/${encodeURIComponent(nodeId)}?format=raw`, WRITE);
    expect(res.status(), `GET the stored body of ${nodeId}`).toBe(200);
    return res.text();
  }

  /** EX-4's shared Then: what a reader of EX4_DOCUMENT sees, wherever it is rendered. */
  function expectFormatted(seen, where) {
    for (const heading of [EX4_VISIBLE.heading, ...EX4_VISIBLE.subheadings]) {
      expect(seen.headings, `${where}: the heading "${heading}"`).toContain(heading);
    }
    for (const item of EX4_VISIBLE.listItems) {
      expect(seen.items, `${where}: the list item "${item}"`).toContain(item);
    }
    for (const cell of EX4_VISIBLE.tableCells) {
      expect(seen.cells, `${where}: the table cell "${cell}"`).toContain(cell);
    }
    expect(seen.code.join('\n'), `${where}: the code block`).toContain(EX4_VISIBLE.code);
    expect(seen.quotes, `${where}: the quote`).toContain('Quoted guidance stays a quote.');
    expect(seen.text, `${where}: the last line`).toContain(EX4_VISIBLE.lastLine);
    // The mailto link keeps its address.
    expect(seen.links, `${where}: the mailto link`).toContainEqual({ text: EX4_VISIBLE.mailtoText, href: EX4_VISIBLE.mailtoHref });
    // Nothing executable made it into the page.
    expect(seen.scripts, `${where}: script elements`).toBe(0);
    expect(seen.handlers, `${where}: event-handler attributes`).toEqual([]);
    expect(seen.scriptHrefs, `${where}: javascript: links`).toEqual([]);
  }

  test('CN-DOC-025 EX-4 the document opens formatted in the reader and the Rich editor, links work, no script runs', { tag: ['@po-1811'] }, async ({
    primary_user,
    secondary_user,
    commonFunction,
  }) => {
    // Given a document holding headings, lists, a table, code, links and three script payloads.
    const { api, nest, doc } = await seededDocument({ primary_user, secondary_user }, commonFunction, 'po1811-render', EX4_DOCUMENT);
    const readerProbe = armXssProbe(secondary_user.page);
    const view = new DocumentRenderingPage(secondary_user.page, secondaryRole.alias);
    const ownerProbe = armXssProbe(primary_user.page);
    const edit = new DocumentRenderingPage(primary_user.page, primaryRole.alias);

    // When a viewer opens it in the reader.
    await view.open(nest.id, doc.id);
    await expect(view.readerSurface).toContainText(EX4_VISIBLE.lastLine, WRITE);

    // Then it is formatted, its links work and nothing in it is executable.
    const reader = await summarize(view.readerSurface);
    expectFormatted(reader, 'reader');
    // The bare URL is a link to itself.
    expect(reader.links, 'reader: the bare URL is a link').toContainEqual({ text: EX4_VISIBLE.bareUrl, href: EX4_VISIBLE.bareUrl });

    // When the owner opens it in the Rich editor.
    await edit.open(nest.id, doc.id);
    await edit.openRichEditor();
    await expect(edit.richEditor).toContainText(EX4_VISIBLE.lastLine, WRITE);

    // Then the editor shows the same document, formatted and inert.
    const editor = await summarize(edit.richEditor);
    expectFormatted(editor, 'Rich editor');
    expect(editor.text, 'Rich editor: the bare URL').toContain(EX4_VISIBLE.bareUrl);

    // And no payload ran in either view.
    expect(readerProbe.dialogs, 'dialogs the document opened in the reader').toEqual([]);
    expect(await readerProbe.sentinel(), 'the sentinel a payload sets, in the reader').toBeNull();
    expect(ownerProbe.dialogs, 'dialogs the document opened in the Rich editor').toEqual([]);
    expect(await ownerProbe.sentinel(), 'the sentinel a payload sets, in the Rich editor').toBeNull();

    // And opening it rewrote nothing: the stored body is as written.
    expect((await storedBody(api, nest.id, doc.id)).trim()).toBe(EX4_DOCUMENT.trim());
  });

  test('CN-DOC-026 EX-5 the pathological document opens in the reader and the Rich editor within the limit', { tag: ['@po-1811'] }, async ({
    primary_user,
    secondary_user,
    commonFunction,
  }) => {
    test.setTimeout(3 * 60_000);
    // Given a document of the inputs that made markdown-it super-linear.
    const { api, nest, doc } = await seededDocument({ primary_user, secondary_user }, commonFunction, 'po1811-slow', EX5_DOCUMENT);
    const view = new DocumentRenderingPage(secondary_user.page, secondaryRole.alias);
    const edit = new DocumentRenderingPage(primary_user.page, primaryRole.alias);

    // When a viewer opens it in the reader.
    const readerStarted = Date.now();
    await view.open(nest.id, doc.id);
    await expect(view.readerSurface).toContainText('Last readable line.', { timeout: READER_LIMIT_MS + 10_000 });
    const readerMs = Date.now() - readerStarted;

    // When the owner opens it in the Rich editor.
    const editorStarted = Date.now();
    await edit.open(nest.id, doc.id);
    await edit.openRichEditor();
    await expect(edit.richEditor).toContainText('Last readable line.', { timeout: EDITOR_LIMIT_MS + 10_000 });
    const editorMs = Date.now() - editorStarted;

    // Then both views showed the whole document within the limit.
    await expect(view.readerSurface).toContainText('First readable line.');
    await expect(edit.richEditor).toContainText('First readable line.');
    expect(readerMs, `the reader showed the document in ${readerMs} ms (limit ${READER_LIMIT_MS} ms)`).toBeLessThan(READER_LIMIT_MS);
    expect(editorMs, `the Rich editor showed the document in ${editorMs} ms (limit ${EDITOR_LIMIT_MS} ms)`).toBeLessThan(EDITOR_LIMIT_MS);

    // And the stored body is untouched.
    expect((await storedBody(api, nest.id, doc.id)).trim()).toBe(EX5_DOCUMENT.trim());
  });
});
