/**
 * What a confirm card says (FU-3): one presentation layer between a proposed
 * action and the one card renderer (HootieCard.tsx), so the person reads
 * "Reassign task · Assign to Dana Okafor", not "Update document · Assignee
 * dana@…", and "Pin for everyone · App Launch board", not "Pin app ·
 * Node · Target nest · Pinned true".
 *
 * Generic first: the title is the tool's own title from the MCP annotations
 * table (TOOL_CLASSIFICATION, the registry every tool is in); a field is its
 * argument with a human label; a node id reads as the title the person was
 * shown, an email as the person's name, a nest id as the nest's name;
 * every argument that runs has a row (a boolean reads Yes or No). A short map
 * (OPS) gives the ops people meet most a verb phrase and labels of their
 * own. A new MCP tool needs nothing here to read sensibly.
 *
 * Presentation only: what runs on Confirm is the action's arguments,
 * untouched (confirm.ts). Which fields a person may edit is decided here
 * from the same rule as before — free text, never what the change is aimed
 * at — and a field that names a person is aimed at them, so it is fixed.
 */
import { actionTitle, changesAccess, toolTitle, TOOL_CLASSIFICATION } from "../mcp/annotations.js";
import type { ConfirmAction } from "./cards.js";
import { PIN_WORDS, ROLE_WORDS } from "../shared/glossary-words.js";

type Field = ConfirmAction["fields"][number];
type Args = Record<string, unknown>;

export interface PresentInput {
  tool: string;
  args: Args;
  nestName: string | null;
  /** A node id → the title this person was shown this turn, else null. */
  titleOf: (id: string) => string | null;
  /** A node id (or the title that selects it) → its type as shown this
   *  turn ("task", "view", …), else null. */
  typeOf: (id: string) => string | null;
  /** An email → that person's name, from the people this person can
   *  @mention; null keeps the email (never an invented name). */
  personOf: (email: string) => string | null;
  /** The rows for arguments that hold the tool's own ids (`ownIds`), by argument. */
  own?: Record<string, Array<Pick<Field, "key" | "label" | "value">>>;
  /** A tool on an outside server: its arguments are its own, so none is
   *  hidden and no product tool's wording applies, whatever its name. */
  outside?: boolean;
}

export interface Presented {
  title: string;
  fields: Field[];
  /** An access change: the line that says who it changes (FU-5). */
  caution?: string;
}

/** Arguments that pick the target or steer the op: never free text. */
// What a change is aimed at: never editable on the card (selector, system_id, template_id: #773 red team RT-F4).
const FIXED = new Set(["mode", "scope", "nest", "id", "node_id", "node", "ids", "parent", "thread", "channel", "action", "members", "to", "conversation", "message", "target", "assignee", "email", "user", "visibility", "decision", "selector", "system_id", "template_id"]);
/** Not rows of their own: the nest is the card's nest line, and the client
 *  stamp is Hootie's, not the model's. Every other argument that runs is
 *  shown, so nobody confirms something the card did not say. */
const HIDDEN = new Set(["nest", "client"]);
const LONG = new Set(["content", "body", "description", "note", "text", "instructions", "append"]);
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** A value that names a node (`nodes/…`): shown as its title, fixed on the card. */
export const isNodeId = (v: unknown): v is string => typeof v === "string" && v.startsWith("nodes/");

/** "change_note" → "Change note". */
export const humanLabel = (k: string): string =>
  k
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/_/g, " ")
    .toLowerCase()
    .replace(/^./, (c) => c.toUpperCase());

/** What a document-ish node is called on the card. */
const kindOf = (type: string | null): string => (type === "task" ? "Task" : type === "view" ? "View" : type === "artifact" ? "Page" : "Document");

interface OpPresentation {
  /** The card's verb phrase for these arguments; undefined: the registry title. */
  title?: (a: Args, p: PresentInput) => string | undefined;
  /** Labels of this op's own arguments. */
  labels?: Record<string, string | ((a: Args, p: PresentInput) => string)>;
  /** Arguments not worth a row for this op. */
  hide?: string[];
  /** For an access change: who it changes. */
  caution?: (a: Args, p: PresentInput, where: string) => string;
}

const TASK_FIELDS = ["assignee", "due", "priority", "parent", "status", "tags", "content", "append", "description", "fields", "type"];
const changed = (a: Args) => TASK_FIELDS.filter((k) => a[k] !== undefined);
/** The node an op is aimed at: by id, else by the title that selects it. */
const targetKind = (a: Args, p: PresentInput) => {
  const ref = typeof a.id === "string" ? a.id : typeof a.title === "string" ? a.title : null;
  return kindOf(ref ? p.typeOf(ref) : null);
};

const VISIBILITY: Record<string, string> = {
  private: "only the people added to it could open it",
  org: "anyone signed in to this server could open it",
  public: "anyone on the internet could open it",
};

const personOrEmail = (v: unknown, p: PresentInput) => (typeof v === "string" ? (p.personOf(v) ?? v) : "someone");

const OPS: Record<string, OpPresentation> = {
  context_update: {
    title: (a, p) => {
      const kind = targetKind(a, p).toLowerCase();
      const c = changed(a);
      if (c.length === 1 && c[0] === "assignee") return a.assignee ? `Reassign ${kind}` : `Unassign ${kind}`;
      if (c.length === 1 && c[0] === "due") return a.due ? "Change due date" : "Clear due date";
      if (c.length === 1 && c[0] === "priority") return "Change priority";
      if (c.length === 1 && c[0] === "tags") return "Change tags";
      if (c.length === 1 && c[0] === "status") return String(a.status).trim().toLowerCase() === "archived" ? `Archive ${kind}` : `Move ${kind} to ${String(a.status).trim().replace(/_/g, " ")}`;
      if (c.every((k) => k === "content" || k === "append")) return `Edit ${kind}`;
      return `Update ${kind}`;
    },
    labels: { id: (a, p) => targetKind(a, p), title: (a, p) => targetKind(a, p), assignee: "Assign to", content: "New text", append: "Add to the end", change_note: "Note", changeNote: "Note" },
  },
  context_create: {
    title: (a) => `Create ${kindOf(typeof a.type === "string" ? a.type : null).toLowerCase()}`,
    labels: { content: "Text", parent: "Under", assignee: "Assign to", folder: "Folder" },
  },
  send_message: { labels: { body: "Message" } },
  context_comment: {
    title: (a) => (a.channel ? "Post in a channel" : a.thread ? "Reply in a thread" : "Comment"),
    labels: { id: "On", body: "Comment" },
  },
  context_app_pin: {
    // The pin menus' words (glossary-words.ts), never a second set.
    title: (a) => {
      const off = a.pinned === false;
      if (a.target === "nest") return off ? PIN_WORDS.unpinEveryone : PIN_WORDS.everyone;
      if (a.target === "home") return off ? PIN_WORDS.unpinMe : PIN_WORDS.me;
      return off ? "Unpin" : "Pin";
    },
    labels: { node: "App" },
    hide: ["target", "pinned"],
  },
  nest_pin: {
    title: (a) => (a.pinned === false ? "Unpin nest" : "Pin nest"),
    hide: ["pinned"],
  },
  context_delete: { title: (a, p) => `Delete ${targetKind(a, p).toLowerCase()}`, labels: { id: (a, p) => targetKind(a, p) } },
  context_archive: { title: (a, p) => `Archive ${targetKind(a, p).toLowerCase()}`, labels: { id: (a, p) => targetKind(a, p) } },
  context_set_visibility: {
    title: (_a, p) => `Change who can see ${p.nestName ?? "this nest"}`,
    labels: { visibility: "Who can open it" },
    caution: (a, _p, where) => `This changes who can see ${where}: ${VISIBILITY[String(a.visibility)] ?? "a different set of people could open it"}.`,
  },
  context_share_nest: {
    title: (a, p) => `Share ${p.nestName ?? "this nest"} with ${personOrEmail(a.email, p)}`,
    labels: { email: "With", permission: "As" },
    caution: (a, p, where) => `This changes who can see ${where}: ${personOrEmail(a.email, p)} could open it.`,
  },
  context_grant: {
    caution: (a, p, where) => `This changes who can see ${typeof a.id === "string" ? (p.titleOf(a.id) ?? "a document") : where}: ${personOrEmail(a.email, p)} could open it.`,
  },
  context_public_link_create: {
    caution: (a, p) => `This changes who can see ${typeof a.id === "string" ? (p.titleOf(a.id) ?? "this document") : "this document"}: anyone with the link, on the internet, could open it.`,
  },
};

/** Values worth words of their own, by argument name. */
const OPS_VALUES: Record<string, Record<string, string>> = {
  visibility: { private: "Only the people added to it", org: "Anyone signed in to this server", public: "Anyone on the internet" },
  permission: ROLE_WORDS,
};

/** Generic access line for an access change no op above describes. */
const ACCESS_FALLBACK = (where: string) => `This changes who can see something in ${where}.`;

/** An id with no words in it (a board's or view's uuid). */
const OPAQUE = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{20,})$/i;

function valueOf(v: unknown, p: PresentInput, key = ""): string {
  if (isNodeId(v)) return p.titleOf(v) ?? "a document you were shown";
  if (typeof v === "string") {
    const value = OPS_VALUES[key]?.[v];
    if (value) return value;
    if (EMAIL.test(v)) return p.personOf(v) ?? v;
    if (OPAQUE.test(v)) return p.titleOf(v) ?? "the one you were shown";
    return v;
  }
  if (Array.isArray(v)) return v.map((x) => valueOf(x, p)).join(", ");
  if (v && typeof v === "object") {
    return Object.entries(v as Args)
      .filter(([, x]) => x !== undefined && x !== null)
      .map(([k, x]) => `${humanLabel(k)}: ${valueOf(x, p)}`)
      .join(" · ");
  }
  if (typeof v === "boolean") return v ? "Yes" : "No";
  return String(v);
}

/**
 * The card's words for one action. An access change (the one confirm
 * classification table's `changesAccess`) gets the line that says who it
 * changes.
 */
export function presentAction(p: PresentInput & { removes?: boolean }): Presented {
  // Only our own tools get our wording and hide `nest`/`client`: on an outside
  // tool those are its arguments, and every argument that runs gets a row.
  const ours = !p.outside && (Object.hasOwn(OPS, p.tool) || Object.hasOwn(TOOL_CLASSIFICATION, p.tool) || p.tool === "send_message");
  const op = ours ? (OPS[p.tool] ?? {}) : {};
  // A title that names the action takes the place of the action's row.
  const byAction = ours ? actionTitle(p.tool, p.args) : undefined;
  const hide = new Set(ours ? [...HIDDEN, ...(op.hide ?? []), ...(byAction ? ["action"] : [])] : []);
  const fields: Field[] = [];
  const labelOf = (key: string) => {
    const l = op.labels?.[key];
    return typeof l === "function" ? l(p.args, p) : (l ?? humanLabel(key));
  };
  for (const [key, v] of Object.entries(p.args)) {
    if (hide.has(key) || v === undefined || v === "") continue;
    if (p.own && Object.hasOwn(p.own, key)) {
      fields.push(...p.own[key].map((row) => ({ ...row, editable: false })));
      continue;
    }
    const words = ours && Object.hasOwn(TOOL_CLASSIFICATION, p.tool) ? TOOL_CLASSIFICATION[p.tool].argWords?.[key] : undefined;
    if (words) {
      fields.push({ key, label: words.label, value: words.value ? words.value(v) : valueOf(v, p, key), editable: false });
      continue;
    }
    if (typeof v === "boolean") {
      fields.push({ key, label: labelOf(key), value: v ? "Yes" : "No", editable: false });
      continue;
    }
    if (v === null) {
      // Clearing a field is worth a row ("Assign to: nobody").
      fields.push({ key, label: labelOf(key), value: "nobody", editable: false });
      continue;
    }
    const l = op.labels?.[key] ?? (["id", "node", "node_id"].includes(key) && isNodeId(v) ? kindOf(p.typeOf(v)) : undefined);
    const value = valueOf(v, p, key);
    const aimed = FIXED.has(key) || isNodeId(v) || (typeof v === "string" && (EMAIL.test(v) || OPAQUE.test(v))) || (key === "title" && !/(^|_)create(_|$)/.test(p.tool));
    fields.push({
      key,
      label: typeof l === "function" ? l(p.args, p) : (l ?? humanLabel(key)),
      value,
      editable: typeof v === "string" && !aimed && !p.removes,
      ...(LONG.has(key) || value.length > 80 ? { long: true } : {}),
    });
  }
  // The target first, then what changes.
  const order = (f: Field) => (["id", "node", "node_id", "title"].includes(f.key) ? 0 : 1);
  fields.sort((a, b) => order(a) - order(b));
  const title = op.title?.(p.args, p) || byAction || toolTitle(p.tool);
  const where = p.nestName ?? "this nest";
  const caution = changesAccess(p.tool, p.args) ? (op.caution?.(p.args, p, where) ?? ACCESS_FALLBACK(where)) : undefined;
  return { title, fields, ...(caution ? { caution } : {}) };
}

/**
 * A tool call as "What shaped this answer" lists it (PO-1657): what Hootie
 * did, in plain words — never a tool's name, id or arguments. Hootie's own
 * tools have a phrase here; an MCP op reads as its annotations title.
 */
const USES: Record<string, string> = {
  search_nest: "Searched the nest",
  get_node: "Opened a document",
  list_nodes: "Listed documents",
  list_boards: "Read the boards",
  board_items: "Read a board",
  review_queue: "Read the review queue",
  node_fields: "Read custom fields",
  node_relations: "Read a task's relations",
  list_nests: "Listed your nests",
  my_plate: "Read your tasks and decisions",
  find_people: "Looked up a colleague",
  use_skill: "Followed a skill",
  show_view: "Showed a view",
  find_tools: "Looked for a tool",
  send_message: "Proposed a message",
  external_tools: "Listed outside tools",
  call_external: "Used an outside tool",
};

export function presentToolUse(tool: string, input: unknown): string {
  if (tool === "call_tool") {
    const inner = (input as { name?: unknown } | null)?.name;
    return typeof inner === "string" ? toolTitle(inner) : "Used a tool";
  }
  return USES[tool] ?? toolTitle(tool);
}
