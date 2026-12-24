/**
 * Apps as folders (PO-1653): the four app primitives, file by file in
 * `apps/<name>/` (data = table, page = HTML, view = binds them, view:app).
 * Names, descriptions and schemas are tool documents
 * (seeds/_hootie-system/tools/); docs/hootie-harness.md has the map.
 *
 * No new write path: reads are context_get / context_list as the person, a
 * write is context_create / context_update as the person, run only on
 * Confirm of the turn's one card. An app this person can't read answers like
 * one that doesn't exist; a reader gets the read-only answer before anything
 * is proposed.
 */
import { isStewardshipEnabled } from "../nests/service.js";
import * as versions from "../governance/version-service.js";
import type { ToolOutput } from "./agent.js";
import type { Primitive } from "./tool-docs.js";
import type { ConfirmAction } from "./cards.js";
import type { ReadableNest } from "./principal.js";
import { callAs, CHANGED_SINCE, headsOf, NO_SUCH_NEST, type RegistryContext } from "./mcp-provider.js";
import { propose as proposeWrite, readOnlyHere, registerExecutor } from "./confirm.js";
import { resolvePrincipal } from "./principal.js";
import { TurnContext } from "./turn.js";
import { HOOTIE_CLIENT } from "./context.js";
import { appFileTitle, appFolder, appPreviewHtml, appSlug, appViewLayout, exactReplace, tableRowsOf, type AppFile } from "../views/app-recipe.js";
import { parseTable } from "../tables/service.js";
import { appFiles, FILE_WORD, isFile, NO_SUCH_APP, type App } from "./app-files.js";

const MAX_FILE = 60_000;

/** What each card already creates, by nest and action title. */
const cardTitles = new WeakMap<object, Set<string>>();

/** The app primitives for one turn, by the name their tool documents bind (`primitive:<name>`). */
export function appPrimitives(ctx: RegistryContext): Record<string, Primitive> {
  const { resolve, nestOf, appArg, primitives: reads } = appFiles(ctx);
  /** What this turn proposed, per app: a page preview uses the table drafted with it.
   *  A round's calls run at once (agent.ts), so each table write claims its
   *  slot before its first await and a page's preview waits for it. */
  const drafted = new Map<string, Promise<string | undefined>>();
  const draftKey = (nest: ReadableNest, name: string) => `${nest.id}\u0000${appSlug(name)}`;
  /** Claim an app's drafted table now; settle it with the new text, or with nothing to keep the one before. */
  const drafting = (nest: ReadableNest, name: string): ((data?: string) => void) => {
    const key = draftKey(nest, name);
    const before = drafted.get(key) ?? Promise.resolve(undefined);
    let settle!: (data: string | undefined | Promise<string | undefined>) => void;
    drafted.set(key, new Promise((r) => (settle = r)));
    return (data) => settle(data ?? before);
  };

  /** Checks every write shares: the nest, that the person may change it, a name. */
  const admitWrite = (input: unknown): { refused: string } | { nest: ReadableNest; name: string; file: AppFile } => {
    const nest = nestOf(input);
    if (!nest) return { refused: NO_SUCH_NEST };
    const name = appArg(input);
    if (!name || !appSlug(name)) return { refused: "app must be the app's name, with letters or digits in it." };
    const file = (input as { file?: unknown }).file;
    if (!isFile(file)) return { refused: "file must be data, page or view." };
    return { nest, name, file };
  };

  /** The one write gate (before any read): writes go to a card, and only for someone who may change the nest. */
  const gate = (nest: ReadableNest): ToolOutput | null =>
    !ctx.proposals ? { content: "Changes can't be made from here.", isError: true } : nest.permission === "read" ? { content: readOnlyHere(nest), isError: true } : null;

  const waitingOn = (nest: ReadableNest, f: { id: string; title: string }) => waitingOnReview(nest, f);

  /** The one propose step every app write takes: one action on the turn's card. */
  const propose = (nest: ReadableNest, action: Omit<ConfirmAction, "id" | "tool" | "nest_id" | "nest_name">, tool: string, args: Record<string, unknown>, ref: AppRef): ToolOutput => {
    const refused = gate(nest);
    if (refused) return refused;
    // One card, one copy of each whole file: a helper's turn shares the card.
    const onCard = cardTitles.get(ctx.proposals!) ?? new Set<string>();
    const key = `${nest.id}\n${action.title}`;
    if (tool === "context_create" && onCard.has(key)) return { content: `"${action.title}" is already on the card.`, isError: true };
    // The confirm card's one gate (confirm.ts); Confirm runs confirmApp.
    const out = proposeWrite(ctx, { tool, args, nest, ...action, run: "app", ref: ref as unknown as Record<string, unknown> });
    if (!out.isError) cardTitles.set(ctx.proposals!, onCard.add(key));
    return out;
  };

  /** A page preview: with the table drafted this turn, else the app's table now. */
  const previewOf = async (nest: ReadableNest, name: string, app: App, html: string) => {
    const draft = await (drafted.get(draftKey(nest, app.name)) ?? drafted.get(draftKey(nest, name)));
    return { html: appPreviewHtml(html, draft ?? app.data?.body ?? null) };
  };

  const write: Primitive = {
    writes: true,
    kind: "read",
    validate: (input) => {
      const a = admitWrite(input);
      if ("refused" in a) return a.refused;
      const content = (input as { content?: unknown }).content;
      if (a.file !== "view" && (typeof content !== "string" || !content.trim())) return `content must be the ${FILE_WORD[a.file]}'s full text.`;
      if (typeof content === "string" && content.length > MAX_FILE) return `content is at most ${MAX_FILE} characters.`;
      return null;
    },
    status: (input) => {
      const a = admitWrite(input);
      return "refused" in a ? "Drafted an app" : gate(a.nest) ? `Can't change ${a.nest.name} from here` : `Proposed: the ${FILE_WORD[a.file]} of ${a.name} · ${a.nest.name}`;
    },
    run: async (input) => {
      const a = admitWrite(input);
      if ("refused" in a) return { content: a.refused, isError: true };
      const { nest, name, file } = a;
      const refused = gate(nest);
      if (refused) return refused;
      const content = typeof (input as { content?: unknown }).content === "string" ? ((input as { content: string }).content as string) : "";
      const settle = file === "data" ? drafting(nest, name) : null;
      let out: ToolOutput | undefined;
      try {
        out = await writeFile(nest, name, file, content);
      } finally {
        settle?.(out && !out.isError ? content : undefined);
      }
      return out;
    },
  };

  /** app_write after its checks: one proposal for the data, page or view. */
  const writeFile = async (nest: ReadableNest, name: string, file: AppFile, content: string): Promise<ToolOutput> => {
    const app = await resolve(nest, name);
    const existing = app[file];
    const appName = app.view?.title ?? name;
    if (file === "data") {
      let header: string[];
      try {
        const t = parseTable(content);
        if (!t.columns[0]?.key) return { content: "The table's first column must be the row key, ending in :key (e.g. id:key).", isError: true };
        header = t.columns.map((c) => c.name);
      } catch (err) {
        return { content: `That isn't a table this nest can read: ${(err as Error).message}`, isError: true };
      }
      if (existing && tableRowsOf(existing.body).rows.length > 0) {
        return { content: `${appName}'s table already has rows. Change its columns with app_edit on the header line, so the rows stay.`, isError: true };
      }
      const blocked = existing && (await waitingOn(nest, existing));
      if (blocked) return { content: blocked, isError: true };
      return propose(
        nest,
        {
          title: existing ? "Replace the app's table" : `Create the table for ${appName}`,
          effect: existing ? "change" : "add",
          fields: [
            { key: "app", label: "App", value: appName, editable: false },
            { key: "columns", label: "Columns", value: header.join(", "), editable: false },
            { key: "content", label: "Table (CSV)", value: content, editable: true, long: true },
          ],
        },
        existing ? "context_update" : "context_create",
        { content },
        { op: "data", app: appName, existing: existing?.id ?? null, ...(existing ? { heads: await headsOf(nest.id, [existing.id]) } : {}) },
      );
    }
    if (file === "page") {
      const blocked = existing && (await waitingOn(nest, existing));
      if (blocked) return { content: blocked, isError: true };
      return propose(
        nest,
        {
          title: existing ? `Replace the page of ${appName}` : `Create the page for ${appName}`,
          effect: existing ? "change" : "add",
          fields: [
            { key: "app", label: "App", value: appName, editable: false },
            { key: "size", label: "Page", value: `${content.length.toLocaleString("en-US")} characters of HTML`, editable: false },
          ],
          preview: await previewOf(nest, name, app, content),
        },
        existing ? "context_update" : "context_create",
        { content },
        { op: "page", app: appName, existing: existing?.id ?? null, ...(existing ? { heads: await headsOf(nest.id, [existing.id]) } : {}) },
      );
    }
    // The view: binds the files as they stand when the person confirms,
    // so a table and page proposed on the same card are there by then.
    return propose(
      nest,
      {
        title: existing ? `Rebind the view of ${appName}` : `Create the app ${appName}`,
        effect: existing ? "change" : "add",
        fields: [
          { key: "app", label: "App", value: appName, editable: false },
          { key: "opens", label: "Opens as", value: "the app, over its table", editable: false },
        ],
      },
      existing ? "context_update" : "context_create",
      {},
      { op: "view", app: appName },
    );
  };

  const edit: Primitive = {
    writes: true,
    kind: "read",
    validate: (input) => {
      const a = admitWrite(input);
      if ("refused" in a) return a.refused;
      if (a.file === "view") return "The view is rebuilt with app_write, not edited.";
      const i = input as { old_string?: unknown; new_string?: unknown };
      if (typeof i.old_string !== "string" || !i.old_string || typeof i.new_string !== "string") return "old_string and new_string must be text.";
      if (i.old_string.length + i.new_string.length > MAX_FILE) return `An edit is at most ${MAX_FILE} characters.`;
      return null;
    },
    status: (input) => {
      const a = admitWrite(input);
      return "refused" in a ? "Drafted a change" : gate(a.nest) ? `Can't change ${a.nest.name} from here` : `Proposed: a change to ${a.name} · ${a.nest.name}`;
    },
    run: async (input) => {
      const a = admitWrite(input);
      if ("refused" in a) return { content: a.refused, isError: true };
      const { nest, name, file } = a;
      const refused = gate(nest);
      if (refused) return refused;
      const i = input as { old_string: string; new_string: string; replace_all?: unknown };
      const all = i.replace_all === true;
      const app = await resolve(nest, name);
      const f = app[file];
      if (!f) return { content: app.view || app.data || app.page ? `This app has no ${file} file yet.` : NO_SUCH_APP, isError: true };
      const blocked = await waitingOn(nest, f);
      if (blocked) return { content: blocked, isError: true };
      const next = exactReplace(f.body, i.old_string, i.new_string, all);
      if (!next.ok) return { content: next.error, isError: true };
      if (file === "data") {
        try {
          if (!parseTable(next.text).columns[0]?.key) return { content: "The table's first column must stay the row key (ending in :key).", isError: true };
        } catch (err) {
          return { content: `After that edit the table wouldn't read: ${(err as Error).message}`, isError: true };
        }
        drafting(nest, app.name)(next.text);
      }
      const before = tableRowsOf(f.body).columns;
      const after = tableRowsOf(next.text).columns;
      const added = file === "data" ? after.filter((c) => !before.includes(c)) : [];
      return propose(
        nest,
        {
          title: added.length === 1 && after.length === before.length + 1 ? `Add the column ${added[0]} to ${app.name}` : `Change the ${FILE_WORD[file]} of ${app.name}`,
          effect: "change",
          fields: [{ key: "app", label: "App", value: app.name, editable: false }],
          diff: { before: i.old_string, after: i.new_string },
          ...(file === "page" ? { preview: await previewOf(nest, name, app, next.text) } : {}),
        },
        "context_update",
        { old_string: i.old_string, new_string: i.new_string },
        { op: "edit", app: app.name, file, fileId: f.id, all },
      );
    },
  };

  return { ...reads, app_write: write, app_edit: edit };
}

/** What Confirm needs to run one app write: the proposal is data (confirm.ts). */
type AppRef =
  | { op: "data" | "page"; app: string; existing: string | null; heads?: Record<string, string> }
  | { op: "view"; app: string }
  | { op: "edit"; app: string; file: AppFile; fileId: string; all: boolean };

/**
 * A file with a newer version waiting for review (rows the app added, say):
 * the served text is the approved one, so changing it now would drop that
 * version. Said, and nothing is proposed or written.
 */
async function waitingOnReview(nest: { id: string }, f: { id: string; title: string }): Promise<string | null> {
  const approved = await versions.getApprovedVersion(nest.id, f.id).catch(() => null);
  if (approved == null || !(await isStewardshipEnabled(nest.id).catch(() => false))) return null;
  const current = await versions.getCurrentVersion(nest.id, f.id).catch(() => approved);
  return current > approved
    ? `"${f.title}" has a newer version waiting for review. A reviewer approves or rejects it first; changing it now would drop that version.`
    : null;
}

/**
 * After a file was written: in a nest with review on, the new version is a
 * draft, so it goes to the reviewers (context_submit_review, as an MCP agent
 * would); then the result line, and the app inline when it was the view.
 */
async function written(ctx: RegistryContext, nest: ReadableNest, name: string, file: AppFile, out: Awaited<ReturnType<typeof callAs>>) {
  const { get, resolve } = appFiles(ctx);
  if (typeof out === "string" || out.isError) return { text: typeof out === "string" ? out : out.text, isError: true as const };
  const saved = await get(nest, { title: appFileTitle(name, file) });
  const review = saved && (saved.draft || (await isStewardshipEnabled(nest.id).catch(() => false)))
    ? await callAs("context_submit_review", { nest: nest.id, id: saved.id, note: `${name}: the ${FILE_WORD[file]} of an app, built with Hootie.` }, nest, ctx, "write").catch(() => null)
    : null;
  const sent = !!review && typeof review !== "string" && !review.isError;
  if (file !== "view") return `Saved the ${FILE_WORD[file]} of ${name}${sent ? ", sent for review" : ""}.`;
  if (!saved) return `Saved the view of ${name}.`;
  const app = await resolve(nest, saved.id);
  const waiting = [app.view, app.data, app.page].some((f) => f?.draft);
  return {
    text: waiting
      ? `Built ${name}. It's with the reviewers: the app shows its rows once they approve the view and the page.`
      : `Built ${name}. It's open below.`,
    card: { kind: "view" as const, nest_id: nest.id, nest_name: nest.name, node_id: saved.id, title: saved.title, app: true },
  };
}

/** Confirm runs an app write: against the files as they are now. */
async function confirmApp(ctx: RegistryContext, nest: ReadableNest, ref: AppRef, args: Record<string, unknown>) {
  const { get, resolve } = appFiles(ctx);
  const name = ref.app;
  if (ref.op === "data" || ref.op === "page") {
    const content = String(args.content ?? "");
    const existing = ref.existing ? await get(nest, { id: ref.existing }) : null;
    const blockedNow = existing && (await waitingOnReview(nest, existing));
    if (blockedNow) return { text: blockedNow, isError: true as const };
    // A whole-file replace runs only against the file the card was drawn on:
    // a page edited or rows added since would be overwritten without being
    // shown (rollup 6 red team, F4/F5). The same rule as every MCP write.
    if (existing && ref.heads) {
      const now = await headsOf(nest.id, [existing.id]);
      if (now[existing.id] !== ref.heads[existing.id]) return { text: CHANGED_SINCE, isError: true as const };
    }
    if (existing && ref.op === "data" && tableRowsOf(existing.body).rows.length > 0) {
      return { text: `${name}'s table has rows now. Change its columns with app_edit on the header line, so the rows stay.`, isError: true as const };
    }
    const out = existing
      ? await callAs("context_update", { nest: nest.id, id: existing.id, content }, nest, ctx, "write")
      : await callAs("context_create", { nest: nest.id, title: appFileTitle(name, ref.op), type: ref.op === "data" ? "table" : "artifact", content, folder: appFolder(name) }, nest, ctx, "write");
    return written(ctx, nest, name, ref.op, out);
  }
  if (ref.op === "view") {
    // Binds the files as they stand now, so a table and page proposed on the
    // same card are there by then.
    const now = await resolve(nest, name);
    if (!now.data || !now.page) return { text: `${name} needs its table and its page before the view.`, isError: true as const };
    const view = appViewLayout(now.data.id, now.page.id);
    const out = now.view
      ? await callAs("context_update", { nest: nest.id, id: now.view.id, view }, nest, ctx, "write")
      : await callAs("context_create", { nest: nest.id, title: appFileTitle(name, "view"), type: "view", content: `An app over [[${now.data.title}]].`, view, tags: ["view:app"], folder: appFolder(name) }, nest, ctx, "write");
    return written(ctx, nest, name, "view", out);
  }
  // An edit applies to the file as it is now: an edit made in between is
  // kept, and an edit that no longer fits fails instead of landing wrong.
  const e = ref as Extract<AppRef, { op: "edit" }>;
  const now = await get(nest, { id: e.fileId });
  if (!now) return { text: NO_SUCH_APP, isError: true as const };
  const blockedNow = await waitingOnReview(nest, now);
  if (blockedNow) return { text: blockedNow, isError: true as const };
  const applied = exactReplace(now.body, String(args.old_string), String(args.new_string), e.all);
  if (!applied.ok) return { text: `The ${FILE_WORD[e.file]} changed since: ${applied.error}`, isError: true as const };
  return written(ctx, nest, name, e.file, await callAs("context_update", { nest: nest.id, id: now.id, content: applied.text }, nest, ctx, "write"));
}

registerExecutor("app", async (args, at) => {
  const principal = await resolvePrincipal(at.who.userId, at.who.email, at.who.baseUrl, { nestId: at.nestId });
  const nest = principal.resolveNest(at.nestId);
  if (!nest) return { text: NO_SUCH_NEST, isError: true };
  const turn = new TurnContext({ nestId: null, turnId: at.batch, caller: { userId: at.who.userId, email: at.who.email }, userText: "" });
  const ctx: RegistryContext = { principal, turn, client: HOOTIE_CLIENT, seen: new Map(), names: new Map() } as RegistryContext;
  return confirmApp(ctx, nest, at.ref as unknown as AppRef, args);
});
