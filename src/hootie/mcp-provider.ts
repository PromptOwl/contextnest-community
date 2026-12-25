/**
 * The MCP registry as Hootie's tools on Home — a thin adapter, not a second
 * tool layer.
 *
 * The list is GENERATED from the MCP registry: the server-level tools
 * (SERVER_TOOL_DEFINITIONS, `nest` argument included) and every per-nest
 * tool (nestToolDefinitions, given a required `nest` the same way the
 * server-level endpoint does it, withNestArg). A tool added to MCP shows up
 * here by itself: the parity rule in reverse. A call runs through
 * `handleServerToolCall` — the dispatcher the server-level MCP endpoint uses
 * — as the signed-in person, so it gets the same permission checks, the same
 * result and the same activity-log row an MCP client gets (attributed to
 * Hootie).
 *
 * Reads run at once, with the read-only capability (the read-only-key gate),
 * so a read can never write. A write — any tool the MCP allowlists don't
 * call a read, or a dual tool's writing action — never runs here: it becomes
 * a proposal (confirm.ts) and runs, with the write capability, only when the
 * person confirms it.
 *
 * Must-never 4, generalised: the `nest` a call names must be one the turn's
 * principal holds (principal.ts), and any node id it names (`id`, `node_id`, `ids`,
 * `parent`) must be one the server handed this person this turn, in that
 * nest. The allowlist grows only from what these calls return.
 *
 * Twenty-odd thousand tokens of tool schemas on every round would be the
 * whole budget, so the model gets the common reads as tools of their own and
 * the rest through `find_tools` / `call_tool` — the same entries, the same
 * executor.
 */
import { createHash } from "crypto";
import { config } from "../config.js";
import { MCP_ADMIN_TOOLS, MCP_READ_TOOLS, handleToolCall, type ToolResult } from "../mcp/tools.js";
import { parseDocument } from "@promptowl/contextnest-engine";
import { engineCache } from "../nodes/engine.js";
import { hasUnsealedDraft } from "../governance/version-service.js";
import { assertSafeNodeId } from "../shared/node-id.js";
import { openNestName } from "../nests/service.js";
import { nestToolDefinitions } from "../mcp/routes.js";
import {
  SERVER_TOOL_DEFINITIONS,
  handleServerToolCall,
  serverToolNeedsWrite,
  withNestArg,
} from "../mcp/server-routes.js";
import { READ_KEY_TOOL_VIEWS } from "../mcp/channel-tools.js";
import { CHAT_READ_KEY_TOOL_VIEWS } from "../mcp/chat-tools.js";
import { HIRE_READ_KEY_TOOL_VIEWS } from "../mcp/hire-tools.js";
import { NEST_EMAIL_READ_KEY_VIEWS } from "../mcp/nest-email-tool.js";
import { SERVICE_DESK_READ_KEY_VIEWS } from "../mcp/service-desk-tools.js";
import { STREAM_TOOL, streamToolEnabled } from "../mcp/stream-tool.js";
import { isAgentOrgTool } from "../mcp/agent-tools.js";
import { isMyWorkTool, runMyWorkTool } from "../mcp/my-work-tools.js";
import { TOOL_CLASSIFICATION, isReadCall, reachesOutside, toolTitle } from "../mcp/annotations.js";
import type { ClientMetadata } from "../shared/client-metadata.js";
import type { ContextNodeSummary } from "../nodes/context-service.js";
import { kindOf, type HootieTool, type ToolOutput } from "./agent.js";
import type { Principal, ReadableNest } from "./principal.js";
import { citationKey } from "./citations.js";
import { admitInNest, nestNodeKey, type TurnContext } from "./turn.js";
import { READ_ONLY_KEY_REFUSAL } from "../mcp/channel-tools.js";
import { effectOf, manages, ownerOnlyHere, propose, registerExecutor, type Proposals } from "./confirm.js";
import { HOOTIE_CLIENT } from "./context.js";
import { isNodeId, presentAction, type PresentInput } from "./present.js";
import type { Colleague } from "./people.js";
import type { Provider } from "./providers/index.js";
import { defuseFence, type Gathered } from "./retrieval.js";
import { ChannelAudience } from "./audience.js";
import { resolveContext } from "../nodes/context-service.js";

/** One MCP tool as Hootie sees it. */
export interface RegistryEntry {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
  /** Reads run at once; a write never runs on the model's say-so. */
  effect: "read" | "write";
  /** Whether the tool takes a nest, and must. */
  nest: "required" | "optional" | "none";
  /** A read with writing actions too: the full schema, for proposing them. */
  write_schema?: Record<string, unknown>;
  /** A tool document said this op writes: it is proposed, even where the
   *  server's table calls it a read (tool-docs.ts). */
  asks?: true;
}

const VIEWS = { ...READ_KEY_TOOL_VIEWS, ...CHAT_READ_KEY_TOOL_VIEWS, ...HIRE_READ_KEY_TOOL_VIEWS, ...NEST_EMAIL_READ_KEY_VIEWS, ...SERVICE_DESK_READ_KEY_VIEWS };

/** Reads by the same two allowlists the MCP endpoints keep (fail-safe: a new
 *  tool nobody classified is a write). A tool whose row declares its read
 *  actions is a write: `runsNow` lets those actions through. */
const isRead = (name: string) => !TOOL_CLASSIFICATION[name]?.readActions && (MCP_READ_TOOLS.has(name) || !serverToolNeedsWrite(name));

function nestMode(schema: Record<string, unknown>): RegistryEntry["nest"] {
  const props = (schema.properties ?? {}) as Record<string, unknown>;
  if (!("nest" in props)) return "none";
  return ((schema.required as string[] | undefined) ?? []).includes("nest") ? "required" : "optional";
}

/**
 * Every MCP tool this server defines right now, once, as the endpoints
 * would offer it to a person on a full session: the same feature switches.
 * A tool that also writes is offered as its read view (the narrower schema a
 * read-only key gets).
 */
export function mcpRegistry(): RegistryEntry[] {
  const out = new Map<string, RegistryEntry>();
  const add = (t: { name: string; description: string; inputSchema: unknown }) => {
    if (out.has(t.name)) return;
    if (t.name === STREAM_TOOL && !streamToolEnabled()) return;
    if (isAgentOrgTool(t.name) && !config.FEATURE_WORKFLOW_PLANE) return;
    const view = VIEWS[t.name];
    const schema = (view ? { ...(t.inputSchema as object), properties: { ...((t.inputSchema as any).properties?.nest ? { nest: (t.inputSchema as any).properties.nest } : {}), ...view.schema.properties } } : t.inputSchema) as Record<string, unknown>;
    out.set(t.name, {
      name: t.name,
      description: view?.description ?? t.description,
      input_schema: schema,
      // A tool with read actions writes; only those actions run at once (runsNow).
      effect: isRead(t.name) && !TOOL_CLASSIFICATION[t.name]?.readActions ? "read" : "write",
      nest: nestMode(schema),
      ...(view ? { write_schema: t.inputSchema as Record<string, unknown> } : {}),
    });
  };
  // My Work is also a server tool on /mcp; here it comes from the nest list
  // below, wrapped with an optional nest, so a nest's own turn keeps it.
  for (const t of SERVER_TOOL_DEFINITIONS) if (!isMyWorkTool(t.name)) add(t);
  for (const t of nestToolDefinitions()) {
    if (out.has(t.name)) continue;
    // My Work spans every nest the person reads when no nest is named, as
    // GET /me/work does: the nest is optional for it.
    const wrapped = withNestArg(t as { name: string; description: string; inputSchema: unknown });
    if (isMyWorkTool(t.name)) (wrapped.inputSchema as { required: string[] }).required = [];
    add(wrapped);
  }
  return [...out.values()];
}

/** The node-id arguments the allowlist checks. */
const NODE_ARGS = ["id", "node_id", "node", "ids", "parent", "target"];
/** The arguments a document may also be named in by its exact title. */
const TITLE_ARGS = new Set(["id", "node_id", "node"]);
const CHANNELS_FOLDER = "folder: channels is where channels live; put documents elsewhere.";
const isChannelsFolder = (folder: string): boolean => {
  const f = folder.trim().toLowerCase().replace(/^\/+/, "").replace(/^nodes\//, "");
  return f === "channels" || f.startsWith("channels/");
};
/** The tools whose `title` names something new. On every other tool a
 *  `title` finds a document, so it is checked (a new tool is, by default). */
const TITLE_IS_NEW = new Set(["context_create", "context_upload", "context_propose", "context_promote_thread", "context_remember"]);
/** The arguments that name a page an op opens. */
const PAGE_ARGS = ["id", "node_id", "node"];
/** Fixed copy for a page this person may not open now. */
const UNAVAILABLE = "That isn't available to this person.";
/** The board surface: closed to someone who reaches a nest only through
 *  shares, as over REST (security r1 F4). */
const BOARD_OPS = new Set(["context_boards", "context_board_items", "context_board_rank"]);

/** Whether this turn offers a registry tool at all. A channel answer keeps
 *  only the reads its audience narrows (audience.ts). */
export function offered(entry: RegistryEntry, ctx: Pick<RegistryContext, "principal" | "shared">): boolean {
  if (ctx.shared && TOOL_CLASSIFICATION[entry.name]?.personal) return false;
  // A nest's own turn is not offered the tools that reach every nest (F1).
  if (entry.nest === "none" && ctx.principal.nestId !== null) return false;
  if (!ChannelAudience.allows(ctx.principal.audience, entry.name, entry.effect === "write")) return false;
  return !(BOARD_OPS.has(entry.name) && ctx.principal.nestId !== null && ctx.principal.grantOnly(ctx.principal.nestId));
}

/** What the provider acts with: the turn's principal, never more. */
export interface RegistryContext {
  principal: Principal;
  turn: TurnContext;
  client: ClientMetadata;
  /** Nodes the calls handed this person, so an answer can cite them. */
  seen: Map<string, ContextNodeSummary & { nest_id: string; nest_name: string }>;
  /** Other things the calls named (boards, views, channels): id → name. */
  names?: Map<string, string>;
  /** Where this turn's writes go to wait for the person. Absent: no writes. */
  proposals?: Proposals;
  /** Only these writing tools are offered (a nest's panel); absent: every one. */
  writesOnly?: ReadonlySet<string>;
  /** The people this person can @mention (people.ts): a card names them. */
  people?: () => Promise<Colleague[]>;
  /** What the person asked this turn (and just before), for the checks
   *  that depend on it: an access change only when they asked for one. */
  request?: string;
  /** What was read before round one (context.ts): a search says what is new. */
  gathered?: Gathered;
  /** The answer is posted where others read it (a channel or a conversation):
   *  no tool result may carry what only the asker can see beyond this nest's
   *  documents, such as channel messages they alone can read (rollup 6 red team). */
  shared?: boolean;
}

/** An email → the person's name, from the people this person can @mention;
 *  themselves → "you". Null: keep the email. */
export async function nameOfPerson(ctx: Pick<RegistryContext, "people" | "principal">): Promise<(email: string) => string | null> {
  const people = (await ctx.people?.().catch(() => [])) ?? [];
  const names = new Map(people.filter((p) => p.name).map((p) => [p.email.toLowerCase(), p.name as string]));
  const me = ctx.principal.email.toLowerCase();
  return (email) => (email.toLowerCase() === me ? "you" : (names.get(email.toLowerCase()) ?? null));
}

/** Fixed copy: never echoes the nest or id that was asked for. */
export const NO_SUCH_NEST = "No nest you can read has that name or id. list_nests shows them.";
export const NOT_ALLOWED_NODE =
  "Not allowed: name a document only by an id or exact title a document or tool result gave you in this conversation, in the same nest.";
/** A title this turn hasn't been handed yet (PO-1674): nothing is read, and
 *  the turn keeps its tools so the model can search for it. The same words
 *  whether the title exists, is hidden from the person, or doesn't exist. An
 *  id nothing handed over is still NOT_ALLOWED_NODE, and ends the looking. */
export const SEARCH_FIRST =
  "Not read: a document is opened by a title only after a search or document in this conversation showed it. Search for it first, then open it by the id the result gives.";
/** The most of one tool result the model reads: our tools, outside tools and skills alike. */
export const MAX_RESULT_CHARS = 16_000;

/** One node a server read handed this person, in `nest`: the model may name
 *  it from now on and the answer may cite it. */
export function remember(
  ctx: Pick<RegistryContext, "turn" | "seen">,
  nest: { id: string; name: string },
  id: string,
  title: string,
  type?: unknown,
  tags: string[] = [],
): void {
  ctx.turn.allowInNest(nest.id, id, title);
  const key = nestNodeKey(nest.id, id);
  const had = ctx.seen.get(key);
  if (!had) {
    ctx.seen.set(key, { id, title, type: typeof type === "string" ? type : "document", tags, nest_id: nest.id, nest_name: nest.name });
  } else if (typeof type === "string" && type !== had.type && had.type === "document") {
    // A read that says what it is (a task, a view) beats an earlier one
    // that didn't: the card calls it by its kind.
    had.type = type;
  }
}

/** Let the model name, and the answer cite, what a call returned. */
function harvest(ctx: RegistryContext, data: unknown, nest: ReadableNest | null): void {
  const walk = (x: unknown, depth: number, inNest: ReadableNest | null) => {
    if (!x || typeof x !== "object" || depth > 6) return;
    if (Array.isArray(x)) {
      for (const v of x.slice(0, 500)) walk(v, depth + 1, inNest);
      return;
    }
    const o = x as Record<string, any>;
    const own =
      ctx.principal.nests.get(typeof o.nest?.id === "string" ? o.nest.id : typeof o.nest_id === "string" ? o.nest_id : "") ?? inNest;
    const title = typeof o.title === "string" ? o.title : typeof o.frontmatter?.title === "string" ? o.frontmatter.title : null;
    const id = isNodeId(o.id) ? o.id : isNodeId(o.node_id) ? o.node_id : null;
    if (own && id && title) {
      remember(ctx, own, id, title, typeof o.type === "string" ? o.type : o.frontmatter?.type, Array.isArray(o.tags) ? o.tags : []);
    } else if (typeof o.id === "string" && !isNodeId(o.id) && (typeof o.name === "string" || title)) {
      // A board, view, channel or thread: its name, so a card never shows
      // its id.
      if (ctx.names && !ctx.names.has(o.id)) ctx.names.set(o.id, (typeof o.name === "string" ? o.name : title) as string);
    }
    for (const v of Object.values(o)) walk(v, depth + 1, own);
  };
  walk(data, 0, nest);
}

/**
 * The checks before anything runs. Returns the call's arguments with the
 * nest resolved to its id, or fixed-copy refusal text.
 */
export function admitCall(
  entry: RegistryEntry,
  input: unknown,
  ctx: Pick<RegistryContext, "principal" | "turn">,
): { args: Record<string, unknown>; nest: ReadableNest | null } | { refused: string; soft?: true } {
  if (input !== undefined && (typeof input !== "object" || input === null || Array.isArray(input))) {
    return { refused: "Arguments must be an object." };
  }
  const args: Record<string, unknown> = { ...((input as Record<string, unknown>) ?? {}) };
  delete args.client;
  // The schema's own bounds, before anything runs. Only what the tool's
  // schema declares (H1): the handlers ignore a key they don't know, so an
  // undeclared one could only be there to steer something else — this
  // provider, a card, a later check. And a value from the allowed set where
  // the schema names one.
  const props = (entry.input_schema.properties ?? {}) as Record<string, { enum?: unknown[] } | undefined>;
  const declared = { ...props, ...((entry.write_schema?.properties ?? {}) as object) };
  if (Object.keys(args).some((key) => key === "__proto__" || key === "constructor" || key === "prototype")) return { refused: "Invalid input." };
  if (Object.keys(args).some((key) => key !== "nest" && !Object.hasOwn(declared, key))) {
    return { refused: `Not run: ${entry.name} takes only these arguments: ${Object.keys(declared).join(", ") || "none"}.`, soft: true };
  }
  for (const [key, value] of Object.entries(args)) {
    const allowed = Object.hasOwn(props, key) ? props[key]?.enum : undefined;
    if (Array.isArray(allowed) && !allowed.includes(value)) return { refused: `${key} must be one of: ${allowed.join(", ")}.` };
  }
  let nest: ReadableNest | null = null;
  // A nest's own turn (its panel, a channel, an agent's ask) stays in that
  // nest: a tool that takes no nest reaches all of the person's nests
  // (nest_index lists them), so it is not run there (rollup 6 red team, F1/F2).
  if (entry.nest === "none" && ctx.principal.nestId) return { refused: NEST_ONLY };
  if (entry.nest === "none") {
    delete args.nest;
  } else if (args.nest !== undefined && args.nest !== null && args.nest !== "") {
    nest = ctx.principal.resolveNest(args.nest);
    if (!nest) return { refused: NO_SUCH_NEST };
    args.nest = nest.id;
  } else if (ctx.principal.nestId) {
    // A nest's own Hootie: the nest is the turn's.
    nest = ctx.principal.resolveNest(undefined);
    if (!nest) return { refused: NO_SUCH_NEST };
    args.nest = nest.id;
  } else if (entry.nest === "required") {
    return { refused: `${entry.name} needs a nest: one list_nests returned.` };
  } else {
    delete args.nest;
  }
  if (nest && BOARD_OPS.has(entry.name) && ctx.principal.grantOnly(nest.id)) return { refused: UNAVAILABLE };
  // Channels live under nodes/channels/: Hootie never files a document there,
  // so nothing it writes can take a channel's name (SEC-C7-11).
  if (typeof args.folder === "string" && isChannelsFolder(args.folder)) return { refused: CHANNELS_FOLDER };
  // An op that finds its document by `title` — every op that takes one,
  // except the few whose title names something new: the title must name one
  // node this turn handed the person, in that nest. The op never looks a
  // title up on its own (PO-1737: also the ops with no `id`, like
  // context_approve).
  if ("title" in props && !TITLE_IS_NEW.has(entry.name) && args.title !== undefined && args.title !== "" && (args.id === undefined || args.id === "")) {
    const named = nest ? admitInNest(ctx.turn, nest.id, args.title) : null;
    if (!named) return { refused: SEARCH_FIRST, soft: true };
    if ("id" in props) {
      args.id = named.id;
      delete args.title;
    } else {
      // No `id` to put it in: the title, as the server gave it.
      args.title = named.title;
    }
  }
  // A write aimed by selector reaches documents this turn never showed (and
  // the card's changed-since check can't see them): name them by id instead
  // (#773 red team RT-F4).
  if (entry.effect === "write" && typeof args.selector === "string" && args.selector.trim()) {
    return { refused: "Not proposed: a change names its documents by id (ids), from what you were shown this turn, not by a selector." };
  }
  const ownIds = TOOL_CLASSIFICATION[entry.name]?.ownIds ?? {};
  for (const key of NODE_ARGS) {
    // The tool says this is an id of its own (a schedule): no title to look up.
    if (Object.hasOwn(ownIds, key) && !isNodeId(args[key])) continue;
    // A folder is a path, not a document the server hands over.
    if (key === "target" && args.target_type === "folder") continue;
    const v = args[key];
    // A document named by its exact title where an id goes, as a result
    // showed it: the one allowed node in that nest with that title.
    if (TITLE_ARGS.has(key) && typeof v === "string" && v !== "" && !isNodeId(v)) {
      const named = nest ? admitInNest(ctx.turn, nest.id, v) : null;
      if (!named) return { refused: SEARCH_FIRST, soft: true };
      args[key] = named.id;
      continue;
    }
    const values = Array.isArray(v) ? v : [v];
    for (const one of values) {
      if (!isNodeId(one)) continue;
      if (!nest || !ctx.turn.allowedInNest(nest.id, one)) return { refused: NOT_ALLOWED_NODE };
    }
  }
  return { args, nest };
}

/** One MCP op as the person: the server-level dispatcher, no key. */
export async function callAs(
  name: string,
  args: Record<string, unknown>,
  nest: ReadableNest | null,
  ctx: { principal: Pick<Principal, "userId" | "email" | "baseUrl"> & { nestId?: string | null; contributor?: boolean }; turn: { turnId: string }; client: RegistryContext["client"] },
  capability: "read" | "write",
): Promise<ToolResult> {
  const client = { ...ctx.client, turn_id: ctx.turn.turnId };
  if (nest && ctx.principal.nestId === nest.id) {
    // A nest's own Hootie: the op as that nest's MCP endpoint runs it. The
    // principal admitted this person (a member, or a document share) and
    // the loop re-checks it live; each op checks the rest.
    const engine = await engineCache.get(nest.id);
    return handleToolCall(name, args, {
      storage: engine.storage,
      queryEngine: engine.query,
      versionManager: engine.versions,
      nestId: nest.id,
      userId: ctx.principal.userId,
      userEmail: ctx.principal.email,
      baseUrl: ctx.principal.baseUrl,
      apiKeyId: null,
      client,
      capability,
      contributorCredential: ctx.principal.contributor !== false,
      ownCredential: ctx.principal.contributor !== false,
      surface: "hootie",
    });
  }
  if (isMyWorkTool(name) && !nest) {
    // Across every nest, as GET /me/work answers it.
    return runMyWorkTool(name, args, { userId: ctx.principal.userId, userEmail: ctx.principal.email, nestId: "", crossNest: true, client });
  }
  return handleServerToolCall(
      name,
      args,
      ctx.principal.userId,
      ctx.principal.email,
      null,
      ctx.principal.baseUrl,
      // A signed-in person, never a key: Hootie runs on no API key.
      null,
      null,
      client,
      false,
      capability,
      // The person's own session — the credential an org contributor may
      // contribute with (CU-wdqcq05rz6) — unless the turn came from a key.
      ctx.principal.contributor !== false,
    );
}

/** Run one registry tool as the person, after `admitCall`. */
async function runEntry(
  entry: RegistryEntry,
  args: Record<string, unknown>,
  nest: ReadableNest | null,
  ctx: RegistryContext,
  capability: "read" | "write" = "read",
): Promise<ToolOutput> {
  // A page the call names is checked right before it is read (principal.ts).
  if (nest) {
    for (const key of PAGE_ARGS) {
      if (isNodeId(args[key]) && !(await ctx.principal.mayOpen(nest.id, args[key] as string))) return { content: UNAVAILABLE, isError: true };
    }
  }
  const out = await callAs(entry.name, args, nest, ctx, capability);
  if (typeof out === "string") return { content: out.slice(0, MAX_RESULT_CHARS) };
  if (out.isError) return { content: out.text.slice(0, MAX_RESULT_CHARS), isError: true };
  harvest(ctx, out.data, nest);
  if (entry.name === "context_search" && nest && ctx.gathered) return searchBlocks(out, args, nest, ctx, ctx.gathered);
  return { content: out.text.slice(0, MAX_RESULT_CHARS) };
}

/** Tokens of documents one search hands the model. */
const SEARCH_BUDGET = 4000;
/** Hits one search reads in full. */
/** A tool that reaches beyond one nest, asked in a nest's own turn. */
const NEST_ONLY = "Not here: this conversation is about this one nest, and that tool reaches every nest the person has.";

const SEARCH_READS = 8;

/**
 * A search hands the model the documents it found, as the first look does
 * (the op's hits, read through `resolveContext` as the person), and only
 * what's new: a document the turn already has is named, not repeated.
 */
async function searchBlocks(out: Exclude<ToolResult, string>, args: Record<string, unknown>, nest: ReadableNest, ctx: RegistryContext, gathered: Gathered): Promise<ToolOutput> {
  const query = String(args.query ?? "");
  const ids = ((out.data as { results?: Array<{ id?: unknown }> } | undefined)?.results ?? [])
    .map((r) => r.id)
    .filter(isNodeId)
    .slice(0, SEARCH_READS);
  const at = out.text.indexOf("\n\nChannel messages matching");
  // A channel answer reads no channel's messages: they are the asker's (audience.ts).
  const audience = ctx.principal.audience;
  if (audience && at >= 0) audience.withheld();
  // Nor does any shared turn (channel or conversation): messages the asker can
  // read are not all readable by the people it is posted to (rollup 6 red team, F3).
  const messages = at < 0 || audience || ctx.shared ? "" : out.text.slice(at).split("\n\nTo link a person")[0];
  const none = { content: `No documents in ${nest.name} match "${query}".${messages}`.slice(0, MAX_RESULT_CHARS) };
  if (ids.length === 0) return none;
  const r = await resolveContext({
    nestId: nest.id,
    userId: ctx.principal.userId,
    baseUrl: ctx.principal.baseUrl,
    client: { ...ctx.client, turn_id: ctx.turn.turnId },
    body: { selector: ids.map((id) => `[[${id}]]`).join(" | "), hops: 0, max_tokens: SEARCH_BUDGET },
    audience: audience ?? undefined,
  });
  if (audience && r.nodes.length === 0) return none;
  const { added, repeated } = gathered.take(r, ctx.principal.nestId ? undefined : nest);
  const lines: string[] = [];
  if (added.length === 0) {
    lines.push(`Nothing new for "${query}": it only matched documents you already have.`);
  } else {
    lines.push(`${added.length} new document${added.length === 1 ? "" : "s"} for "${query}":`, "", "<documents>", defuseFence(added.map((a) => a.block).join("\n\n---\n\n")), "</documents>");
  }
  if (added.length && repeated.length) lines.push("", `Also matched, already above: ${repeated.map((n) => `[[${n.title}]]`).join(", ")}.`);
  return { content: (lines.join("\n") + messages).slice(0, MAX_RESULT_CHARS) };
}

/** A dual tool asked, as a read, for one of its writing actions. */
const refusedAsRead = (out: ToolOutput) =>
  out.content.includes(READ_ONLY_KEY_REFUSAL) || out.content.startsWith("This API key is read-only");

/** The things that a call names by the tool's own ids (`ownIds`), looked up as this person. */
const ownThings = (tool: string, args: Record<string, unknown>, userId: string) =>
  Promise.all(
    Object.entries(TOOL_CLASSIFICATION[tool]?.ownIds ?? {})
      .filter(([key]) => args[key] != null && args[key] !== "")
      .map(async ([key, { label, find }]) => ({ key, label, it: await find(String(args[key]).trim(), userId, args) })),
  );

/** How the removal of these things can be undone: only when each one can be. */
const undoOf = (own: Awaited<ReturnType<typeof ownThings>>): string | undefined => (own.every((o) => o.it?.undo) ? own[0]?.it?.undo : undefined);

/** A card's rows for them: the name instead of the id, and the nest when the card does not already say it. */
async function ownRows(own: Awaited<ReturnType<typeof ownThings>>, nest: ReadableNest | null, { principal }: RegistryContext) {
  const out: NonNullable<PresentInput["own"]> = {};
  for (const { key, label, it } of own) {
    if (!it) continue;
    const where = nest ? null : (principal.nests.get(it.nestId)?.name ?? (await openNestName(it.nestId, principal.userId)) ?? "one that you can't open");
    out[key] = [{ key, label, value: it.name }, ...(where ? [{ key: "nest", label: "Nest", value: where }] : [])];
  }
  return out;
}

/**
 * A write the model asked for, as a proposal: the card's rows come from its
 * arguments, a document's text change shows before and after, and Confirm
 * runs the same op with the write capability. Nothing runs now.
 */
async function proposeEntry(
  entry: RegistryEntry,
  args: Record<string, unknown>,
  nest: ReadableNest | null,
  ctx: RegistryContext,
): Promise<ToolOutput> {
  if (!ctx.proposals) return propose(ctx, { tool: entry.name, args, nest, title: "", fields: [] });
  // Not the person's, or in another nest than the call's: the call would not find it, so there is nothing to confirm.
  const own = await ownThings(entry.name, args, ctx.principal.userId);
  const missing = own.find(({ it }) => !it || (nest && it.nestId !== nest.id));
  if (missing) return { content: `${missing.label} not found.`, isError: true };
  const undo = undoOf(own);
  const titleOf = (id: string) =>
    (nest ? (ctx.seen.get(nestNodeKey(nest.id, id))?.title ?? null) : null) ?? ctx.names?.get(id) ?? ctx.principal.nests.get(id)?.name ?? null;
  const typeOf = (ref: string) => {
    if (!nest) return null;
    const byId = ctx.seen.get(nestNodeKey(nest.id, ref));
    if (byId) return byId.type ?? null;
    const key = citationKey(ref);
    const titled = [...ctx.seen.values()].filter((n) => n.nest_id === nest.id && citationKey(n.title) === key);
    return titled.length === 1 ? (titled[0].type ?? null) : null;
  };
  // An unpublished draft lives only in the working file, and Hootie reads the
  // approved text: a rewrite would replace the draft and nothing could bring
  // it back (#776 walk 2 P-1). The same rule other agent writes follow.
  if (entry.name === "context_update" && typeof args.content === "string" && nest && typeof args.id === "string" && (await hasUnsealedDraft(nest.id, args.id))) {
    return { content: UNPUBLISHED_DRAFT, isError: true };
  }
  let diff: { before: string; after: string } | undefined;
  if (entry.name === "context_update" && typeof args.content === "string" && nest && typeof args.id === "string") {
    const now = await callAs("context_get", { nest: nest.id, id: args.id }, nest, ctx, "read");
    const read = typeof now === "object" && !now.isError ? (now.data as { body?: unknown })?.body : undefined;
    // A governed read is the approved version whole: the card shows its body only (walk 1 W-8).
    const body = typeof read === "string" && read.startsWith("---\n") ? parseDocument(`${args.id}.md`, read, args.id).body : read;
    if (typeof body === "string") diff = { before: body, after: args.mode === "append" ? `${body}\n\n${args.content}` : args.content };
  }
  let effect = effectOf(entry.name, args);
  const shown = presentAction({
    tool: entry.name,
    args,
    nestName: nest?.name ?? null,
    titleOf,
    typeOf,
    personOf: await nameOfPerson(ctx),
    own: await ownRows(own, nest, ctx),
    removes: effect === "remove",
  });
  // Memory's lines (a Forget rule, a review_by change, a capture's date): memory-card.ts.
  const memory = nest ? await (await import("./memory-card.js")).memoryProposal(entry.name, args, nest, ctx, shown, titleOf) : null;
  if (memory && "refused" in memory) return { content: memory.refused, isError: true };
  if (memory) {
    shown.title = memory.title;
    shown.fields = memory.fields;
    if (memory.effect) effect = memory.effect;
    if (memory.args) args = memory.args;
  }
  const samples = memory && "samples" in memory ? memory.samples : undefined;
  // What a call that can overwrite or remove is aimed at, as it stands now:
  // Confirm refuses if it has changed by then (headsOf).
  const heads = nest && TOOL_CLASSIFICATION[entry.name]?.destructiveHint !== false ? await headsOf(nest.id, namedNodes(args)) : {};
  return propose(ctx, {
    tool: entry.name,
    args,
    nest,
    title: shown.title,
    fields: shown.fields,
    effect,
    ...(memory ? { run: memory.run, ref: { ...memory.ref, ...(Object.keys(heads).length ? { heads } : {}) } } : {}),
    ...(shown.caution ? { caution: shown.caution } : {}),
    ...(diff ? { diff } : {}),
    ...(samples ? { samples } : {}),
    ...(undo ? { undo } : {}),
    ...(!memory ? { ref: { ...(Object.keys(heads).length ? { heads } : {}), ...(undo ? { undo } : {}) } } : {}),
  });
}

/** The documents a call names by id. */
const namedNodes = (args: Record<string, unknown>): string[] => [
  ...new Set(["id", "node_id", "node", "ids"].flatMap((k) => (Array.isArray(args[k]) ? (args[k] as unknown[]) : [args[k]])).filter(isNodeId)),
];

/**
 * A fingerprint of each document as it stands: what a card that can
 * overwrite or remove was drawn against. One rule for every such op: the
 * proposal stores it, and Confirm runs only if it still matches, so a
 * Confirm never overwrites an edit the card did not show. Server-side only.
 */
export async function headsOf(nestId: string, ids: string[]): Promise<Record<string, string>> {
  const { storage } = await engineCache.get(nestId);
  const out: Record<string, string> = {};
  for (const id of ids) {
    const doc = await Promise.resolve()
      .then(() => storage.readDocument(assertSafeNodeId(id)))
      .catch(() => null);
    out[id] = doc ? createHash("sha256").update(JSON.stringify(doc.frontmatter)).update("\0").update(doc.body ?? "").digest("hex") : "";
  }
  return out;
}

/** What the model is told when a rewrite would replace someone's unpublished draft. */
const UNPUBLISHED_DRAFT =
  "Not proposed: this document has an unpublished draft, and you were shown only its approved text, so this change would replace that draft. Tell the person to publish or discard the draft first, or to make the change in the document.";

/** Fixed copy for a card that went stale. */
export const CHANGED_SINCE = "Not done: this was changed after this card was drawn, so the card no longer shows what it would replace. Ask again to see it as it is now.";

/** Confirm runs an MCP proposal as the same op, with the write capability. */
registerExecutor("mcp", async (args, at) => {
  const nest = at.nestId ? ({ id: at.nestId } as ReadableNest) : null;
  const heads = (at.ref.heads ?? {}) as Record<string, string>;
  // Documents this same Confirm already changed are its own doing.
  const mine = (id: string) => `${at.nestId}\u0000${id}`;
  const check = Object.keys(heads).filter((id) => !at.touched.has(mine(id)));
  if (nest && check.length) {
    const now = await headsOf(nest.id, check);
    if (check.some((id) => now[id] !== heads[id])) return { text: CHANGED_SINCE, isError: true };
  }
  // A removal that the card said can be undone never becomes one that can't.
  if (at.ref.undo && undoOf(await ownThings(at.tool, args, at.who.userId)) !== at.ref.undo) return { text: CHANGED_SINCE, isError: true };
  for (const id of namedNodes(args)) at.touched.add(mine(id));
  const out = await callAs(at.tool, args, nest, { principal: at.who, turn: { turnId: at.batch }, client: HOOTIE_CLIENT }, "write");
  // A refusal comes back as plain text too: never reported as done (W3).
  if (typeof out === "string") return /^(This API key|Nest not found or not accessible)/.test(out) ? { text: out, isError: true } : out;
  return out.isError ? { text: out.text, isError: true } : out.text;
});

/** Run a read now; send a write (or a dual tool's writing action) to the
 *  person for confirmation. */
async function readOrPropose(entry: RegistryEntry, args: Record<string, unknown>, nest: ReadableNest | null, ctx: RegistryContext): Promise<ToolOutput> {
  // A managing tool is the owner's or an admin's, whatever the call.
  if (nest && MCP_ADMIN_TOOLS.has(entry.name) && !manages(nest)) return { content: ownerOnlyHere(nest), isError: true };
  // A write-scoped op runs now only when the classification table calls
  // this call a read: a read-only op the read-only gate keeps from keys, or
  // a managing tool's declared read action (`list`). Its handler wants the
  // person's full credential, so it runs as their own call. An argument
  // alone never decides it (H1); every other call of a writing tool is a
  // proposal.
  // In a channel answer a write's read actions don't run either: they would read past the audience.
  if (entry.effect === "write") return runsNow(entry, args) && !ctx.principal.audience ? runEntry(entry, args, nest, ctx, "write") : proposeEntry(entry, args, nest, ctx);
  const out = await runEntry(entry, args, nest, ctx);
  if (entry.write_schema && refusedAsRead(out)) return proposeEntry(entry, args, nest, ctx);
  return out;
}

/** Runs without a card: a read by the server's allowlists, or a write-scoped
 *  op whose call the table calls a read and that stays inside the nest. */
export const runsNow = (entry: RegistryEntry, args: Record<string, unknown> = {}) =>
  !entry.asks && (entry.effect === "read" || (isReadCall(entry.name, args) && !reachesOutside(entry.name, args)));

/** The status line: server copy and names this person can read, nothing else. */
function statusOf(entry: RegistryEntry, nest: ReadableNest | null, args: Record<string, unknown> = {}): string {
  return `${runsNow(entry, args) ? "" : "Proposed: "}${toolTitle(entry.name)} · ${nest ? nest.name : "your nests"}`;
}

/** One registry entry as a tool the model calls directly (tool documents
 *  bound to an MCP op, tool-docs.ts). */
export function mcpEntryTool(entry: RegistryEntry, ctx: RegistryContext): HootieTool {
  return {
    name: entry.name,
    kind: entry.name === "context_search" || entry.name === "context_query" ? "search" : "read",
    description: entry.description,
    input_schema: entry.input_schema,
    validate: (input) => {
      const a = admitCall(entry, input, ctx);
      // A title not handed yet is refused in run(), as a result the model can
      // act on; anything else refused ends the looking (§3.1 degraded mode b).
      return "refused" in a && !a.soft ? a.refused : null;
    },
    status: (input) => {
      const a = admitCall(entry, input, ctx);
      return "refused" in a ? statusOf(entry, null) : statusOf(entry, a.nest, a.args);
    },
    run: async (input) => {
      const a = admitCall(entry, input, ctx);
      if ("refused" in a) return { content: a.refused, isError: true };
      return readOrPropose(entry, a.args, a.nest, ctx);
    },
  };
}

function listNestsTool(ctx: RegistryContext): HootieTool {
  return {
    name: "list_nests",
    kind: "read",
    description:
      "List the nests this person can read: id, name, their permission, whether they pinned it, how many documents. Use it to choose which nest(s) a question is about.",
    input_schema: { type: "object", properties: {} },
    validate: () => null,
    status: () => "Listed your nests",
    run: async () => {
      const rows = ctx.principal.ranked().map(
        (n) => `- ${n.name} (id ${n.id}) · ${n.permission}${n.pinned ? " · pinned" : ""}${n.document_count !== null ? ` · ${n.document_count} documents` : ""}`,
      );
      return { content: rows.length ? [`${rows.length} nest${rows.length === 1 ? "" : "s"}:`, ...rows].join("\n") : "This person can read no nests." };
    },
  };
}

function findToolsTool(entries: RegistryEntry[], canPropose: boolean): HootieTool {
  const MAX = 8;
  return {
    name: "find_tools",
    kind: "read",
    description:
      "Find more of the product's tools (the same tools an MCP client gets) by what you want to do: e.g. \"review queue\", \"versions\", \"channel messages\", \"fields\", \"relations\". Returns each match's name, what it does and its input schema; run one with call_tool.",
    input_schema: {
      type: "object",
      properties: { query: { type: "string", description: "What you want to do, in a few words" } },
      required: ["query"],
    },
    validate: (input) =>
      typeof (input as { query?: unknown } | null)?.query === "string" && (input as { query: string }).query.trim()
        ? null
        : "query must be a non-empty string.",
    status: () => "Looked through the tools",
    run: async (input) => {
      const words = citationKey(String((input as { query: string }).query)).split(/[^a-z0-9]+/).filter((w) => w.length > 2);
      const score = (e: RegistryEntry) => {
        const hay = citationKey(`${e.name} ${toolTitle(e.name)} ${e.description}`);
        return words.reduce((n, w) => n + (hay.includes(w) ? (e.name.includes(w) ? 3 : 1) : 0), 0);
      };
      const hits = entries
        .map((e) => ({ e, s: score(e) }))
        .filter((x) => x.s > 0)
        .sort((a, b) => b.s - a.s)
        .slice(0, MAX)
        .map(({ e }) => {
          const writes = e.effect === "write" ? (canPropose ? " (writes: proposed to the person, runs when they confirm)" : " (writes: not available to you here)") : "";
          const schema = canPropose && e.write_schema ? e.write_schema : e.input_schema;
          return `## ${e.name}${writes}\n${e.description}\nInput: ${JSON.stringify(schema)}`;
        });
      return { content: hits.length ? hits.join("\n\n") : "No tool matches that. Try other words." };
    },
  };
}

/**
 * call_tool: any registry op by name, on the same path as a tool of its own
 * (`mcpEntryTool`): the same admission, the same budget (a search through
 * it spends a search), the same read-or-propose.
 */
function callToolTool(entries: RegistryEntry[], ctx: RegistryContext): HootieTool {
  const byName = new Map(entries.map((e) => [e.name, { entry: e, tool: mcpEntryTool(e, ctx) }]));
  const pick = (input: unknown) => {
    const i = (input ?? {}) as { tool?: unknown; arguments?: unknown };
    return { op: typeof i.tool === "string" ? byName.get(i.tool) : undefined, args: i.arguments ?? {} };
  };
  return {
    name: "call_tool",
    kind: (input) => {
      const { op, args } = pick(input);
      return op ? kindOf(op.tool, args) : "read";
    },
    description: "Run one of the tools find_tools returned, by name, with its arguments.",
    input_schema: {
      type: "object",
      properties: {
        tool: { type: "string", description: "The tool's name, as find_tools gave it" },
        arguments: { type: "object", description: "The tool's input, matching its schema" },
      },
      required: ["tool"],
    },
    validate: (input) => {
      const { op, args } = pick(input);
      return op ? (op.tool.validate?.(args) ?? null) : "No such tool. find_tools lists them.";
    },
    status: (input) => {
      const { op, args } = pick(input);
      return op && !("refused" in admitCall(op.entry, args, ctx)) ? op.tool.status(args) : "Looked through the tools";
    },
    run: async (input, signal) => {
      const { op, args } = pick(input);
      return op ? op.tool.run(args, signal) : { content: "No such tool. find_tools lists them.", isError: true };
    },
  };
}

/** Whether a turn admits a registry op as a tool: offered here, and either it
 *  runs without a card or the turn can propose. One rule for tool documents
 *  (tool-docs.ts) and call_tool. */
export const admitted = (entry: RegistryEntry, ctx: Pick<RegistryContext, "principal" | "proposals" | "writesOnly" | "shared">): boolean =>
  offered(entry, ctx) && (runsNow(entry) || (!!ctx.proposals && (!ctx.writesOnly || ctx.writesOnly.has(entry.name))));

/** The provider: Home's MCP tools for one turn. With `ctx.proposals`, the
 *  writes too, each a proposal the person confirms. */
export function mcpTools(ctx: RegistryContext, entries: RegistryEntry[] = mcpRegistry()): HootieTool[] {
  // The ops offered as tools of their own are tool documents (tool-docs.ts).
  return [listNestsTool(ctx), findToolsTool(entries.filter((e) => offered(e, ctx)), !!ctx.proposals), callToolTool(entries.filter((e) => admitted(e, ctx)), ctx)];
}

/** Home's MCP reads and writes. */
export const provider: Provider = {
  id: "mcp",
  load: (ctx) => ({ tools: mcpTools(ctx) }),
};
