/**
 * "What's on my plate?" (EX-32) — the Home rail's own read as a Hootie tool.
 *
 * It calls `buildMyWork` with the sections the rail asks GET /me/work for
 * (assigned, items, external), for the signed-in person, across every nest
 * they can see — the same function, so Hootie answers with the rail's items.
 * Every row is already limited to what this person may read or decide
 * (my-work.ts, external-decisions.ts). The rows go to the model as text and
 * to the panel as a plate card (cards.ts), which the panel lays out with the
 * rail's functions; each row is allowlisted in its nest so the answer may
 * cite it.
 */
import { buildMyWork, parseMyWorkPaging } from "../me/my-work.js";
import type { HootieTool } from "./tools.js";
import type { PlateCard } from "./cards.js";
import { remember, type RegistryContext } from "./mcp-provider.js";
import type { Provider } from "./providers/index.js";

const SECTIONS = ["assigned", "items", "external"] as const;

export function plateText(card: PlateCard): string {
  const lines: string[] = [];
  lines.push(`## Tasks assigned to you, open (${card.assigned.length})`);
  for (const t of card.assigned) lines.push(`- ${t.title} (${t.node_id}) · nest ${t.nest_name}${t.due ? ` · due ${t.due}` : ""}${t.priority ? ` · ${t.priority}` : ""}`);
  const decisions = card.items.length + card.external.length;
  lines.push("", `## Waiting on your decision (${decisions})`);
  for (const i of card.items) lines.push(`- ${i.type}: ${i.title} (${i.node_id}) · nest ${i.nest_name} · from ${i.requested_by_name?.trim() || i.requested_by}`);
  for (const e of card.external) lines.push(`- made outside the app: ${e.title} (${e.node_id}) · nest ${e.nest_name}`);
  lines.push("", "The person sees these rows as a card under your answer: don't repeat them all; say what matters most.");
  return lines.join("\n");
}

export function plateTool(ctx: RegistryContext): HootieTool {
  return {
    name: "my_plate",
    kind: "read",
    description:
      "What is on this person's plate across all their nests: open tasks assigned to them (with due dates) and what waits on their decision (reviews, deletion and access requests, edits made outside the app). " +
      "The same list as the Home rail. Use it for \"what's on my plate\", \"what's waiting on me\", \"what should I do today\". The person also sees it as a card.",
    input_schema: { type: "object", properties: {} },
    validate: () => null,
    status: () => "Read your tasks and decisions",
    run: async () => {
      const w = await buildMyWork({
        userId: ctx.principal.userId,
        ...parseMyWorkPaging({}),
        sections: [...SECTIONS],
      });
      // Only nests this turn's scope holds (scope.ts) — the same people-side
      // rule, applied once more so a card can't outrun the turn.
      const inScope = <T extends { nest_id: string }>(rows: T[] | undefined) => (rows ?? []).filter((r) => ctx.principal.nests.has(r.nest_id));
      const card: PlateCard = {
        kind: "plate",
        assigned: inScope((w as { assigned?: PlateCard["assigned"] }).assigned).filter((t) => !t.done),
        items: inScope((w as { items?: PlateCard["items"] }).items),
        external: inScope((w as { external?: PlateCard["external"] }).external),
      };
      for (const t of card.assigned) remember(ctx, { id: t.nest_id, name: t.nest_name }, t.node_id, t.title, t.type);
      for (const r of [...card.items, ...card.external]) remember(ctx, { id: r.nest_id, name: r.nest_name }, r.node_id, r.title);
      return { content: plateText(card), card };
    },
  };
}

export const provider: Provider = {
  id: "plate",
  tools: (ctx) => [plateTool(ctx)],
  promptLines: () => ["my_plate is this person's open tasks and what waits on their decision, the same list as their Home rail."],
};
