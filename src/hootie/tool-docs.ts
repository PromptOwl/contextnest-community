/**
 * Tools, helpers and prompt lines as documents (PO-1653), not code.
 *
 * A thin, TEMPORARY loader: it reads the Hootie system nest's first-run
 * defaults from `seeds/_hootie-system/` (tools/, agents/, prompts/). When the
 * system nest and its loader land, those documents live in that nest and
 * this module is replaced by it; the document format stays.
 *
 * A tool document names the tool, says what it does (its body is the
 * description the model reads) and `binds_to` one primitive the code
 * provides:
 *   mcp:<op>          an MCP op from the registry, run as the person through
 *                     the same admission and confirm path as every MCP call
 *   primitive:<name>  an executor a provider exports (the app file ops)
 * `writes: true` sends it through the confirm card. A document can never
 * widen anything: permission is the person's on the bound op, an op the
 * server's annotations call a write stays a write whatever the document
 * says, and an op the server doesn't offer (a feature switched off) makes
 * no tool.
 */
import { systemFolder } from "./system-nest.js";
import type { HootieTool } from "./agent.js";
import { TOOL_CLASSIFICATION } from "../mcp/annotations.js";
import { mcpEntryTool, offered, type RegistryContext, type RegistryEntry } from "./mcp-provider.js";

export interface ToolDoc {
  name: string;
  binds_to: string;
  writes: boolean;
  input_schema?: Record<string, unknown>;
  description: string;
}

export interface HelperDoc {
  title: string;
  description: string | null;
  tools: string[];
  steps: number | null;
  body: string;
}

export interface PromptDoc {
  requires: string[];
  lines: string[];
}

/** What a primitive executor is: a tool without the words, which come from its document. */
export type Primitive = Pick<HootieTool, "kind" | "validate" | "status" | "run"> & { writes: boolean };

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

export interface SystemDocs {
  tools: ToolDoc[];
  helpers: HelperDoc[];
  prompts: PromptDoc[];
}

type Doc = { meta: Record<string, unknown>; body: string; title?: string };

/** The system documents, parsed: tools, helpers, prompt lines. */
export function readSystemDocs(folders: { tools: Doc[]; agents: Doc[]; prompts: Doc[] }): SystemDocs {
  const tools = folders.tools.flatMap(({ meta, body }) =>
    typeof meta.name === "string" && typeof meta.binds_to === "string" && (body || meta.binds_to.startsWith("mcp:"))
      ? [{ name: meta.name, binds_to: meta.binds_to, writes: meta.writes === true, description: body, ...(meta.input_schema && typeof meta.input_schema === "object" ? { input_schema: meta.input_schema as Record<string, unknown> } : {}) }]
      : [],
  );
  const helpers = folders.agents.flatMap(({ meta, body, title = meta.title }) =>
    typeof title === "string" && body
      ? [{ title, description: typeof meta.description === "string" ? meta.description : null, tools: strings(meta.tools), steps: typeof meta.steps === "number" ? meta.steps : null, body }]
      : [],
  );
  // A prompt without `requires` is read by name (the rules), not added here.
  const prompts = folders.prompts.filter(({ meta }) => strings(meta.requires).length > 0).map(({ meta, body }) => ({ requires: strings(meta.requires), lines: body.split(/\r?\n/).filter((l) => l.trim()) }));
  return { tools, helpers, prompts };
}

/** This turn's system documents (system-nest.ts: approved, else the seed). */
export async function systemDocs(): Promise<SystemDocs> {
  const [tools, agents, prompts] = await Promise.all([systemFolder("tools"), systemFolder("agents"), systemFolder("prompts")]);
  return readSystemDocs({ tools, agents, prompts });
}

/**
 * The tools the documents define, for one turn: each bound to its MCP op or
 * primitive. A document whose binding is missing makes no tool.
 */
export function docTools(docs: ToolDoc[], ctx: RegistryContext, registry: RegistryEntry[], primitives: Record<string, Primitive>): HootieTool[] {
  const byOp = new Map(registry.map((e) => [e.name, e]));
  const out: HootieTool[] = [];
  for (const d of docs) {
    const [kind, target] = [d.binds_to.slice(0, d.binds_to.indexOf(":")), d.binds_to.slice(d.binds_to.indexOf(":") + 1)];
    if (kind === "mcp") {
      const entry = byOp.get(target);
      if (!entry || !offered(entry, ctx)) continue;
      // Never wider than the server says: a document can make a read
      // propose; a read-only document on a write-scoped op runs it now only
      // when the server's own annotations call it a read (an owner-only
      // list; the op still checks owner or admin). Anything else proposes.
      const bound: RegistryEntry =
        d.writes && entry.effect === "read" ? { ...entry, effect: "write" }
        : !d.writes && entry.effect === "write" && TOOL_CLASSIFICATION[target]?.readOnlyHint ? { ...entry, lists: true }
        : entry;
      if (bound.effect === "write" && !bound.lists && !ctx.proposals) continue;
      const tool = mcpEntryTool(bound, ctx);
      // A document's own schema is also what reaches the op: anything else the model adds is dropped.
      const keys = d.input_schema && Object.keys((d.input_schema.properties ?? {}) as object);
      const only = (input: unknown) =>
        keys && input && typeof input === "object" ? Object.fromEntries(Object.entries(input).filter(([k]) => keys.includes(k))) : input;
      out.push({
        ...tool,
        name: d.name === target ? target : d.name,
        ...(d.description ? { description: d.description } : {}),
        ...(d.input_schema ? { input_schema: d.input_schema } : {}),
        validate: (input) => tool.validate?.(only(input)) ?? null,
        status: (input) => tool.status(only(input)),
        run: (input, signal) => tool.run(only(input), signal),
      });
    } else if (kind === "primitive") {
      const p = primitives[target];
      if (!p) continue;
      if (p.writes !== d.writes) {
        console.error(`[hootie] tool ${d.name}: writes must match its primitive ${target}`);
        continue;
      }
      if (p.writes && !ctx.proposals) continue;
      out.push({ name: d.name, description: d.description, input_schema: d.input_schema ?? { type: "object", properties: {} }, ...p });
    }
  }
  return out;
}

/** The prompt lines whose tools this turn has, `{placeholders}` filled. */
export function docPromptLines(prompts: PromptDoc[], tools: HootieTool[], vars: Record<string, string | number> = {}): string[] {
  const have = new Set(tools.map((t) => t.name));
  return prompts.filter((p) => p.requires.every((r) => have.has(r))).flatMap((p) => p.lines.map((l) => l.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m))));
}
