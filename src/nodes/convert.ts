/**
 * Make tasks and documents from a selection (PO-1854).
 *
 * One operation, shared by the document page (POST …/nodes/:id/convert) and
 * MCP (`context_convert`): it makes the nodes through the same create path as
 * the Board's "+ Add task" (createNode: folder, task rules, review rules,
 * unassigned) and rewrites the source lines in ONE write to the document.
 * If any part fails, the nodes it made are removed again and the document is
 * not touched.
 *
 * A converted line keeps its own prefix and becomes `[[<id>|<title>]]`
 * (approved decision 1). The new nodes go in the source document's folder.
 *
 * Undo puts each converted line (or section) back and removes the nodes made,
 * except one somebody changed since: that one stays linked, and the caller is
 * told who changed it.
 */
import MarkdownIt from "markdown-it";
import type { ContextNode } from "@promptowl/contextnest-engine";
import { engineCache } from "./engine.js";
import { createNode, deleteNodeIfUnchanged, deleteRefusal, derivedNodeId, updateNode } from "./service.js";
import * as versions from "../governance/version-service.js";
import * as stewardship from "../governance/stewardship-service.js";
import { canReadNode } from "../governance/access-guard.js";
import { displayNames } from "../channels/message-meta.js";
import { assertSafeNodeId } from "../shared/node-id.js";
import { LINK_ONLY, linkNodeId } from "../shared/linked-lines.js";
import { AppError, ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../shared/errors.js";
import type { ClientMetadata } from "../shared/client-metadata.js";
import { isPushAllowlisted } from "../nests/push-confirmation-service.js";
import { nestRequiresPushConfirmation } from "../nests/service.js";
import { htmlWriteGuard } from "./html-artifact.js";

export type ConvertTo = "task" | "document";

export interface ConvertRequest {
  /** The selected source lines, as written (`- [ ] Book the venue`). */
  lines?: string[];
  /** The heading text of the section to turn into a document. */
  heading?: string;
  /** Which occurrence (1 = the first) of each line, or of the heading, is meant
   *  when its text repeats in the document. */
  nth?: number[];
  to: ConvertTo;
}

/** One node a conversion made, and what it replaced, so Undo can put it back. */
export interface ConvertMade {
  id: string;
  title: string;
  /** The node's version when it was made: Undo removes it only if still there. */
  version: number;
  /** The source text the link replaced (one line, or a whole section). */
  source: string;
  /** The line that now links it. */
  link: string;
}

export interface Caller {
  userId: string;
  userEmail: string;
  /** "read" for a read-only key: never allowed to convert. */
  capability?: "read" | "write";
  client?: ClientMetadata;
  /** An agent surface (an API key on REST; MCP always): the agent-write gate
   *  and the HTML guard apply, as on POST /nodes and context_create. */
  agent?: { keyId: string | null; keyLabel: string | null } | null;
}


/** `- [ ] text` (any bullet, any indent, ticked or not): prefix and text. */
const CHECKLIST = /^(\s*[-*+]\s+\[[ xX]\]\s+)(.*?)\s*$/;
const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
const FENCE = /^\s*(```|~~~)/;

const md = new MarkdownIt({ html: true });
const squash = (s: string) => s.replace(/\s+/g, " ").trim();

/** A line's text as a person reads it: links by their label, no markdown or HTML marks. */
function plain(s: string): string {
  const labelled = s.replace(/\[\[([^\]|\n]+)(?:\|([^\]\n]*))?\]\]/g, (_m, t: string, a?: string) => a ?? t);
  const tokens = md.parseInline(labelled, {})[0]?.children ?? [];
  return squash(tokens.map((t) => (t.type === "html_inline" ? "" : t.content)).join(""));
}

/** Is `want` this source text? The page sends it as read, an agent as written. */
const same = (source: string, want: string) => plain(source) === squash(want) || plain(source) === plain(want);

/** A title inside `[[id|…]]`, where a bracket or a bar would end the link. */
const linkLabel = (title: string) => title.replace(/\[/g, "(").replace(/\]/g, ")").replace(/\|/g, "/");

/** The lines outside fenced code, blank where a line is code. */
function outsideCode(lines: string[]): string[] {
  let fenced = false;
  return lines.map((l) => {
    const fence = FENCE.test(l);
    if (fence) fenced = !fenced;
    return fence || fenced ? "" : l;
  });
}

/** The line that is only a link to `id` (whatever its label or list mark now), or -1. */
const linkLine = (lines: string[], id: string) =>
  lines.findIndex((l) => {
    const m = LINK_ONLY.exec(CHECKLIST.exec(l)?.[2] ?? l);
    return !!m && linkNodeId(m[1]) === id;
  });

/** Refused: the text repeats and the request doesn't say which one. */
const ambiguous = (text: string, docTitle: string) =>
  new ValidationError(`"${text}" is in ${docTitle} more than once. Say which with nth (1 is the first).`);

/** A checklist line that can become a task: not a bullet, not empty, not already a link. */
export function taskLine(line: string): { prefix: string; text: string } | null {
  const m = CHECKLIST.exec(line);
  if (!m || !m[2].trim() || LINK_ONLY.test(m[2].trim())) return null;
  return { prefix: m[1], text: m[2] };
}

/** The document that holds the lines, if the caller may change it. */
export async function editableSource(nestId: string, docId: string, caller: Caller): Promise<ContextNode> {
  assertSafeNodeId(docId);
  const { storage } = await engineCache.get(nestId);
  const node = await storage.readDocument(docId).catch(() => null);
  // A document the caller can't read is, to them, not there.
  if (!node || !(await canReadNode(nestId, docId, caller.userId, caller.userEmail))) {
    throw new NotFoundError(`Node not found: ${docId}`);
  }
  const mayEdit =
    caller.capability !== "read" &&
    (await stewardship.canUserEdit(nestId, docId, caller.userEmail)).allowed &&
    (await stewardship.canCreateInNest(nestId, caller.userEmail));
  if (!mayEdit) throw new ForbiddenError(`You can't edit ${node.frontmatter.title}.`);
  return node;
}

/** The folder a document is in, as createNode takes it (`plans`, or "" at the root). */
const folderOf = (docId: string) => docId.slice("nodes/".length, Math.max(docId.lastIndexOf("/"), "nodes".length));

/** A free id for `title` in `docId`'s folder, or undefined to let create pick one. */
async function freeIdNextTo(nestId: string, docId: string, title: string): Promise<string | undefined> {
  const base = derivedNodeId(title, folderOf(docId));
  if (!base) return undefined;
  const { storage } = await engineCache.get(nestId);
  for (let n = 1; ; n++) {
    const id = n === 1 ? base : `${base}-${n}`;
    if (!(await storage.readDocument(id).catch(() => null))) return id;
  }
}

interface Planned {
  /** Line index range [from, to] in the source the link replaces. */
  from: number;
  to: number;
  prefix: string;
  title: string;
  content: string;
}

function planTasks(lines: string[], wanted: string[], nth: number[], docTitle: string): Planned[] {
  const used = new Set<number>();
  const out: Planned[] = [];
  const have = outsideCode(lines).map(taskLine);
  for (const [k, w] of wanted.entries()) {
    const want = taskLine(w);
    if (!want) continue; // a bullet, an empty line or a line already linked
    const matches = have.flatMap((h, i) => (h && same(h.text, want.text) ? [i] : []));
    // Without nth, repeated text is only clear when every copy was picked.
    if (!nth[k] && matches.length > wanted.filter((x) => same(taskLine(x)?.text ?? "", want.text)).length) {
      throw ambiguous(plain(want.text), docTitle);
    }
    const i = nth[k] ? matches[nth[k] - 1] : matches.find((m) => !used.has(m));
    if (i === undefined || used.has(i)) throw new ValidationError(`"${plain(want.text)}" isn't in ${docTitle} any more. Reload it and try again.`);
    used.add(i);
    const { prefix, text } = have[i]!;
    out.push({ from: i, to: i, prefix, title: plain(text), content: "\n" });
  }
  if (out.length === 0) throw new ValidationError("Nothing selected can become a task: pick checklist lines that are not tasks yet.");
  return out;
}

function planDocument(lines: string[], heading: string, nth: number | undefined, docTitle: string): Planned[] {
  const headings = outsideCode(lines).flatMap((l, i) => {
    const m = HEADING.exec(l);
    return m ? [{ i, level: m[1].length, text: m[2] }] : [];
  });
  const matches = headings.filter((h) => same(h.text, heading));
  if (!nth && matches.length > 1) throw ambiguous(plain(heading), docTitle);
  const at = matches[(nth || 1) - 1];
  if (!at) throw new ValidationError(`There is no heading "${plain(heading)}" in ${docTitle}.`);
  const start = at.i;
  const end = headings.find((h) => h.i > start && h.level <= at.level)?.i ?? lines.length;
  let last = end - 1;
  while (last > start && !lines[last].trim()) last--;
  let first = start + 1;
  while (first <= last && !lines[first].trim()) first++;
  const body = lines.slice(first, last + 1).join("\n");
  return [{ from: start, to: last, prefix: "", title: plain(at.text), content: body || "\n" }];
}

/**
 * The agent-write gate: a conversion (and its Undo) is several writes, which a
 * held push can't replay, so on a gated nest an agent is refused before
 * anything is written. A person runs it from the page.
 */
async function refuseGatedAgent(nestId: string, caller: Caller): Promise<void> {
  if (
    caller.agent &&
    (await nestRequiresPushConfirmation(nestId)) &&
    !(await isPushAllowlisted(nestId, caller.userId, caller.agent.keyId))
  ) {
    throw new ConflictError(
      "This nest holds agent writes for review, and a conversion can't wait for one. Nothing was changed: a person can run Make tasks, Make document or Undo on the document page.",
    );
  }
}

/** `nth` as sent: whole numbers from 1, or nothing. */
function occurrences(nth: unknown): number[] {
  if (nth === undefined) return [];
  if (!Array.isArray(nth) || !nth.every((n) => Number.isInteger(n) && n >= 1)) {
    throw new ValidationError("nth must be a list of whole numbers, where 1 is the first.");
  }
  return nth;
}

/**
 * Make the tasks (or the document) and rewrite the source in one write.
 * Returns what was made, for the reply and for Undo.
 */
export async function convertSelection(
  nestId: string,
  docId: string,
  req: ConvertRequest,
  caller: Caller,
): Promise<{ made: ConvertMade[]; version: number; content: string; status: string }> {
  await refuseGatedAgent(nestId, caller);
  const nth = occurrences(req.nth);
  // The head before the body is read: an edit landing after the read makes
  // the write below a 409, never an overwrite.
  const head = await versions.getCurrentVersion(nestId, docId);
  const doc = await editableSource(nestId, docId, caller);
  const title = doc.frontmatter.title;
  const lines = (doc.body || "").split("\n");
  const planned = (
    req.to === "document"
      ? planDocument(lines, String(req.heading ?? ""), nth[0], title)
      : planTasks(lines, Array.isArray(req.lines) ? req.lines.map(String) : [], nth, title)
  ).map((p) => {
    const type = req.to === "task" ? "task" : undefined;
    const html = caller.agent ? htmlWriteGuard({ type, content: p.content }) : null;
    return { ...p, type: html?.type ?? type, content: html?.content ?? p.content };
  });

  const made: ConvertMade[] = [];
  try {
    for (const p of planned) {
      const { node, version } = await createNode(
        nestId,
        {
          id: await freeIdNextTo(nestId, docId, p.title),
          folder: folderOf(docId),
          title: p.title,
          content: p.content,
          ...(p.type ? { type: p.type } : {}),
          client: caller.client,
        },
        caller.userEmail,
      );
      made.push({
        id: node.id,
        title: p.title,
        version,
        source: lines.slice(p.from, p.to + 1).join("\n"),
        link: `${p.prefix}[[${node.id}|${linkLabel(p.title)}]]`,
      });
    }
    // Back to front, so earlier ranges keep their line numbers.
    const next = [...lines];
    for (let i = planned.length - 1; i >= 0; i--) {
      next.splice(planned[i].from, planned[i].to - planned[i].from + 1, made[i].link);
    }
    const content = next.join("\n");
    const { node, version } = await updateNode(nestId, docId, { content, client: caller.client }, caller.userEmail, {
      expectHead: head,
    });
    // "draft" on a review-on nest: the page's new lines wait for review.
    return { made, version, content, status: String(node.frontmatter.status ?? "published") };
  } catch (err) {
    for (const m of made) {
      await deleteNodeIfUnchanged(nestId, m.id, caller.userEmail, m.version).catch((e) =>
        console.error("convert: could not remove a node it made", nestId, m.id, e),
      );
    }
    throw err;
  }
}

/**
 * Undo a conversion: put each line back and remove the nodes nobody changed.
 * A node somebody changed since stays, linked; `kept` names who changed it.
 */
export async function undoConvert(
  nestId: string,
  docId: string,
  made: ConvertMade[],
  caller: Caller,
): Promise<{ kept: Array<{ id: string; title: string; by: string }>; version: number; content: string }> {
  await refuseGatedAgent(nestId, caller);
  const head = await versions.getCurrentVersion(nestId, docId);
  const doc = await editableSource(nestId, docId, caller);
  const kept: Array<{ id: string; title: string; by: string }> = [];
  const restore: ConvertMade[] = [];
  const lines = (doc.body || "").split("\n");
  // Only what this document still links is undone: Undo can't name an
  // arbitrary node to remove. Matched by id: saving the page rewrites the
  // line's own text (its bullet, its indent).
  const linked = (m: ConvertMade) =>
    typeof m?.id === "string" && typeof m.source === "string" && linkLine(lines, m.id) >= 0;
  const keep = async (m: ConvertMade) =>
    kept.push({ id: m.id, title: m.title, by: (await versions.getVersionAttribution(nestId, m.id))?.editedBy ?? "" });
  for (const m of made.filter(linked)) {
    assertSafeNodeId(m.id);
    const now = await versions.getCurrentVersion(nestId, m.id);
    if (now !== 0 && now !== m.version) {
      await keep(m);
      continue;
    }
    // Every node is checked before anything is written: one that can't be
    // removed refuses the whole Undo, and nothing changes.
    if (now !== 0) {
      if (!(await stewardship.canUserEdit(nestId, m.id, caller.userEmail)).allowed) {
        throw new ForbiddenError(`You can't remove ${m.title}.`);
      }
      const refusal = await deleteRefusal(nestId, m.id, caller.userEmail);
      if (refusal) throw refusal;
    }
    restore.push(m);
  }
  for (const m of restore) {
    const i = linkLine(lines, m.id);
    if (i >= 0) lines.splice(i, 1, m.source);
  }
  const content = lines.join("\n");
  const { version } =
    content === (doc.body || "")
      ? { version: head }
      : await updateNode(nestId, docId, { content, client: caller.client }, caller.userEmail, { expectHead: head });
  // Only once the document is back: a 409 above leaves every node in place.
  for (const m of restore) {
    if ((await versions.getCurrentVersion(nestId, m.id)) === 0) continue; // already gone
    try {
      await deleteNodeIfUnchanged(nestId, m.id, caller.userEmail, Number(m.version), { client: caller.client });
    } catch (err) {
      // Changed or locked since the check above: it stays, and the rest still go.
      if (!(err instanceof AppError)) throw err;
      await keep(m);
    }
  }
  const names = await displayNames(kept.map((k) => k.by));
  return {
    kept: kept.map((k) => ({ ...k, by: names.get(k.by.toLowerCase()) ?? k.by })),
    version,
    content,
  };
}
