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
 * widen anything (bindDoc): permission is the person's on the bound op, an
 * op the server's annotations call a write stays a write whatever the
 * document says, and an op the server doesn't offer (a feature switched off) makes
 * no tool.
 */
import { readdirSync, readFileSync } from "fs";
import { join } from "path";
import yaml from "js-yaml";
import type { HootieTool } from "./tools.js";
import { TOOL_CLASSIFICATION } from "../mcp/annotations.js";
import { mcpEntryTool, type RegistryContext, type RegistryEntry } from "./mcp-provider.js";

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

const FRONT = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/;

function parse(text: string): { meta: Record<string, unknown>; body: string } | null {
  const m = FRONT.exec(text);
  if (!m) return null;
  const meta = yaml.load(m[1], { schema: yaml.JSON_SCHEMA });
  return meta && typeof meta === "object" ? { meta: meta as Record<string, unknown>, body: m[2].trim() } : null;
}

function readFolder(root: string, folder: string): Array<{ meta: Record<string, unknown>; body: string }> {
  let names: string[] = [];
  try {
    names = readdirSync(join(root, folder)).filter((n) => n.endsWith(".md")).sort();
  } catch {
    return [];
  }
  return names.flatMap((n) => {
    try {
      const p = parse(readFileSync(join(root, folder, n), "utf8"));
      return p ? [p] : [];
    } catch (err) {
      console.error(`[hootie] ${folder}/${n} could not be read`, err);
      return [];
    }
  });
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

export interface SystemDocs {
  tools: ToolDoc[];
  helpers: HelperDoc[];
  prompts: PromptDoc[];
}

/** Read the system documents under `root` (the seed folder). */
export function readSystemDocs(root: string): SystemDocs {
  const tools = readFolder(root, "tools").flatMap(({ meta, body }) =>
    typeof meta.name === "string" && typeof meta.binds_to === "string" && body
      ? [{ name: meta.name, binds_to: meta.binds_to, writes: meta.writes === true, description: body, ...(meta.input_schema && typeof meta.input_schema === "object" ? { input_schema: meta.input_schema as Record<string, unknown> } : {}) }]
      : [],
  );
  const helpers = readFolder(root, "agents").flatMap(({ meta, body }) =>
    typeof meta.title === "string" && body
      ? [{ title: meta.title, description: typeof meta.description === "string" ? meta.description : null, tools: strings(meta.tools), steps: typeof meta.steps === "number" ? meta.steps : null, body }]
      : [],
  );
  const prompts = readFolder(root, "prompts").map(({ meta, body }) => ({ requires: strings(meta.requires), lines: body.split(/\r?\n/).filter((l) => l.trim()) }));
  return { tools, helpers, prompts };
}

let cached: SystemDocs | null = null;
/** The bundled seed's documents, read once. */
export async function systemDocs(): Promise<SystemDocs> {
  if (cached) return cached;
  const { bundledSeedsDir } = await import("../surfaces/services/seed-service.js");
  const dir = bundledSeedsDir();
  cached = dir ? readSystemDocs(join(dir, "_hootie-system")) : { tools: [], helpers: [], prompts: [] };
  return cached;
}

/** Tests: read again. */
export function resetSystemDocsForTests(): void {
  cached = null;
}

/**
 * A document's op, never wider than the server says. A document can make a
 * read propose. A read-only document on a write-scoped op runs it now only
 * when the server's own table (TOOL_CLASSIFICATION) calls the op a read
 * that stays inside the nest (an owner-only list; the op still checks owner
 * or admin). Anything else proposes: a write whatever the document says,
 * and a read that reaches outside the nest.
 */
export function bindDoc(d: Pick<ToolDoc, "writes">, entry: RegistryEntry): RegistryEntry {
  if (entry.effect === "read") return d.writes ? { ...entry, effect: "write" } : entry;
  const cls = TOOL_CLASSIFICATION[entry.name];
  return !d.writes && cls?.readOnlyHint === true && cls.openWorldHint === false ? { ...entry, lists: true } : entry;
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
      if (!entry) continue;
      const bound = bindDoc(d, entry);
      if (bound.effect === "write" && !bound.lists && !ctx.proposals) continue;
      out.push({ ...mcpEntryTool(bound, ctx), name: d.name === target ? target : d.name, description: d.description, ...(d.input_schema ? { input_schema: d.input_schema } : {}) });
    } else if (kind === "primitive") {
      const p = primitives[target];
      if (!p) continue;
      if (p.writes !== d.writes) {
        console.error(`[hootie] tool ${d.name}: writes must match its primitive ${target}`);
        continue;
      }
      out.push({ name: d.name, description: d.description, input_schema: d.input_schema ?? { type: "object", properties: {} }, ...p });
    }
  }
  return out;
}

/** The prompt lines whose tools this turn has. */
export function docPromptLines(prompts: PromptDoc[], tools: HootieTool[]): string[] {
  const have = new Set(tools.map((t) => t.name));
  return prompts.filter((p) => p.requires.every((r) => have.has(r))).flatMap((p) => p.lines);
}
