/**
 * Tools, helpers and prompt lines as documents (PO-1653), not code.
 *
 * Binding only: the documents are read once per turn, as one snapshot
 * (system-nest.ts SystemSnapshot). A tool document names the tool, says what
 * it does (its body is the description the model reads) and `binds_to` one
 * primitive the code provides:
 *   mcp:<op>          an MCP op from the registry, run as the person through
 *                     the same admission and confirm path as every MCP call
 *   primitive:<name>  an executor a provider exports (the app file ops,
 *                     a crew lead's hand_off)
 * `args` (mcp only) are fixed: they override what the model passes.
 * `writes: true` sends it through the confirm card. A document can never
 * widen anything (bindDoc): permission is the person's on the bound op, an
 * op the server's annotations call a write stays a write whatever the
 * document says, and an op the server doesn't offer (a feature switched
 * off) makes no tool.
 */
import type { HootieTool } from "./agent.js";
import type { PromptDoc, ToolDoc } from "./system-nest.js";
import { admitted, mcpEntryTool, type RegistryContext, type RegistryEntry } from "./mcp-provider.js";
import { ChannelAudience } from "./audience.js";

/** What a primitive executor is: a tool without the words, which come from
 *  its document. `narrow` may tighten the document's schema for this turn
 *  (hand_off names only the crew). */
export type Primitive = Pick<HootieTool, "kind" | "validate" | "status" | "run"> & {
  writes: boolean;
  narrow?: (schema: Record<string, unknown>) => Record<string, unknown>;
};

/**
 * A document's op, never wider than the server says: a document can make
 * an op propose, never run. What runs without a card is decided in one
 * place, by the server's own table (`runsNow`, mcp-provider.ts).
 */
export function bindDoc(d: Pick<ToolDoc, "writes">, entry: RegistryEntry): RegistryEntry {
  return d.writes ? { ...entry, effect: "write", asks: true } : entry;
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
      if (!admitted(bound, ctx)) continue;
      const tool = mcpEntryTool(bound, ctx);
      // A document's own schema is also what reaches the op: anything else the model adds is dropped.
      const keys = d.input_schema && Object.keys((d.input_schema.properties ?? {}) as object);
      const kept = (input: unknown) =>
        keys && input && typeof input === "object" ? Object.fromEntries(Object.entries(input).filter(([k]) => keys.includes(k))) : input;
      // Fixed arguments (the document's `args`) win over the model's.
      const only = (input: unknown) => (d.args ? { ...((kept(input) ?? {}) as Record<string, unknown>), ...d.args } : kept(input));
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
      if (p.writes && (!ctx.proposals || (ctx.writesOnly && !ctx.writesOnly.has(target)))) continue;
      // A channel answer: the app file ops read past its audience (audience.ts).
      if (!ChannelAudience.allows(ctx.principal?.audience, target, false)) continue;
      const { narrow, writes: _w, ...run } = p;
      const schema = d.input_schema ?? { type: "object", properties: {} };
      out.push({ name: d.name, description: d.description, input_schema: narrow ? narrow(structuredClone(schema)) : schema, ...run });
    }
  }
  return out;
}

/**
 * The document tools a turn keeps: one per name, and never a name a tool
 * the code provides already has (`taken`). A document that reuses a name is
 * dropped and logged, so it can neither shadow a built-in tool nor hand the
 * model two tools with one name.
 */
export function admitDocTools<T extends { name: string }>(tools: T[], taken: ReadonlySet<string>): T[] {
  const seen = new Set(taken);
  return tools.filter((t) => {
    if (seen.has(t.name)) {
      console.error(`[hootie] tool ${t.name} (document) dropped: the name is taken`);
      return false;
    }
    seen.add(t.name);
    return true;
  });
}

/** The prompt lines whose tools this turn has, `{placeholders}` filled. */
export function docPromptLines(prompts: PromptDoc[], tools: HootieTool[], vars: Record<string, string | number> = {}): string[] {
  const have = new Set(tools.map((t) => t.name));
  return prompts.filter((p) => p.requires.every((r) => have.has(r))).flatMap((p) => p.lines.map((l) => l.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m))));
}
