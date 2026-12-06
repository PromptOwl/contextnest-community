/**
 * People on Home: who this person can reach, for Hootie and for Home's @
 * picker. A provider, not a service of its own — every list is
 * `mentionablePeople` (people-service.ts), the gate GET /nests/:id/mentionable
 * applies: a nest's roster, and only when the person may see it (they are on
 * it, or hold write access). A nest they read only through its visibility,
 * or one outside the turn's principal, adds nobody. Never the server directory.
 *
 * Three uses, one list per turn:
 *  - `find_people`, a tool of its own kind ("lookup"): finding a colleague
 *    by name spends neither a search nor a read (FU-1).
 *  - `namedIn`: the people the question names (a name, an @tag, an email),
 *    resolved before the first round and handed to the model, so "give the
 *    task to Dana" doesn't start with a hunt for Dana's address.
 *  - GET /hootie/people: Home's @ picker (FU-2).
 */
import type { Context } from "hono";
import type { AuthEnv } from "../auth/middleware.js";
import { config } from "../config.js";
import { requestBaseUrl } from "../shared/base-url.js";
import { mentionablePeople } from "../nests/people-service.js";
import type { Principal } from "./principal.js";
import type { HootieTool } from "./tools.js";
import { notASession } from "./session-only.js";
import { acrossNests } from "./context.js";
import type { Provider } from "./providers/index.js";

export interface Colleague {
  email: string;
  name: string | null;
  /** The nests where this person can @mention them (and message them). */
  nests: Array<{ id: string; name: string }>;
}

/** Everyone the person can @mention in any nest of the principal, but themselves. */
export async function peopleAcross(principal: Principal): Promise<Colleague[]> {
  const me = principal.email.toLowerCase();
  const lists = await acrossNests(principal, (nest) => mentionablePeople(nest.id, principal.userId, principal.email), { all: true, max: Infinity });
  const byEmail = new Map<string, Colleague>();
  for (const { nest, value: people } of lists) {
    for (const p of people ?? []) {
      const key = p.email.toLowerCase();
      if (key === me) continue;
      const c = byEmail.get(key) ?? { email: p.email, name: p.name, nests: [] };
      if (!c.name && p.name) c.name = p.name;
      c.nests.push({ id: nest.id, name: nest.name });
      byEmail.set(key, c);
    }
  }
  return [...byEmail.values()].sort((a, b) => (a.name ?? a.email).localeCompare(b.name ?? b.email));
}

/** The turn's list, read once however many tools ask for it. */
export function colleaguesOf(principal: Principal): () => Promise<Colleague[]> {
  let list: Promise<Colleague[]> | null = null;
  return () => (list ??= peopleAcross(principal));
}

const words = (s: string) => s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const local = (email: string) => email.toLowerCase().split("@")[0];

/** People whose name or address matches what was typed: every typed word
 *  starts a word of their name, or it is (the start of) their address. */
export function matchPeople(people: Colleague[], query: string): Colleague[] {
  const q = query.trim().replace(/^@/, "").toLowerCase();
  if (!q) return people;
  const typed = words(q);
  return people.filter((p) => {
    if (p.email.toLowerCase().startsWith(q) || local(p.email) === q) return true;
    const name = words(p.name ?? "");
    return typed.length > 0 && typed.every((t) => name.some((n) => n.startsWith(t)));
  });
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The people a message names: their full name or email anywhere (case
 * aside), an @tag of their address or its local part, or their first name
 * as a capitalised word ("Dana", not "will" for Will).
 */
export function namedIn(text: string, people: Colleague[]): Colleague[] {
  return people.filter((p) => {
    const full = (p.name ?? "").trim();
    const first = full.split(/\s+/)[0] ?? "";
    if (full && new RegExp(`(^|[^\\p{L}])${escape(full)}($|[^\\p{L}])`, "iu").test(text)) return true;
    if (new RegExp(`(^|[^\\w.+-])@?${escape(p.email)}($|[^\\w.-])`, "i").test(text)) return true;
    if (new RegExp(`(^|\\s)@${escape(local(p.email))}($|[^\\w.@-])`, "i").test(text)) return true;
    return first.length >= 3 && new RegExp(`(^|[^\\p{L}])${escape(first)}($|[^\\p{L}])`, "u").test(text);
  });
}

/** One person as the model reads them. */
const line = (p: Colleague) => `- ${p.name ?? p.email} <${p.email}> · ${p.nests.map((n) => n.name).join(", ")}`;

/** The prompt lines for the people a question names (empty: none). */
export function namedLines(named: Colleague[], tagged: boolean): string[] {
  if (named.length === 0) return [];
  return [
    tagged
      ? "The person tagged or named these colleagues (they can @mention them in the nests listed). A tag means: loop them in. Propose it now with the tools — a message to them about it (send_message), or them as the assignee when the person hands something over — so it is on the card, not only in your answer. Use the email only as a tool argument; call them by name."
      : "The question names these colleagues (they can @mention them in the nests listed). Use the email only as a tool argument (an assignee, a message's recipients); call them by name.",
    ...named.slice(0, 10).map(line),
  ];
}

/** find_people: a colleague by name, from the people the person can @mention. */
export function peopleTool(people: () => Promise<Colleague[]>, principal: Principal): HootieTool {
  const MAX = 10;
  return {
    name: "find_people",
    kind: "lookup",
    budgetRefusal: "No more people lookups for this question. Answer with what you have.",
    description:
      "Find a colleague by name or email among the people this person can @mention, with their email and the nests they share. Use it for an assignee or a message's recipients. It never uses up a search.",
    input_schema: {
      type: "object",
      properties: {
        name: { type: "string", description: "A name, part of one, or an email" },
        nest: { type: "string", description: "Optional: only people in this nest (id or name)" },
      },
      required: ["name"],
    },
    validate: (input) => {
      const i = (input ?? {}) as { name?: unknown; nest?: unknown };
      if (typeof i.name !== "string" || !i.name.trim()) return "name must be a non-empty string.";
      if (i.nest !== undefined && !principal.resolveNest(i.nest)) return "No nest you can read has that name or id. list_nests shows them.";
      return null;
    },
    status: () => "Looked up a colleague",
    run: async (input) => {
      const i = input as { name: string; nest?: string };
      const nest = i.nest !== undefined ? principal.resolveNest(i.nest) : null;
      const pool = (await people()).filter((p) => !nest || p.nests.some((n) => n.id === nest.id));
      const hits = matchPeople(pool, i.name).slice(0, MAX);
      return {
        content: hits.length
          ? [`${hits.length} ${hits.length === 1 ? "person" : "people"}:`, ...hits.map(line)].join("\n")
          : "Nobody this person can mention matches that. Ask them who they mean.",
      };
    },
  };
}

/** GET /hootie/people?q= — Home's @ picker: the people this person can
 *  mention across their nests. Session only, like the chat. */
export async function peopleRoute(c: Context<AuthEnv>) {
  if (!config.HOOTIE_ENABLED) return c.json({ error: "Not found" }, 404);
  if (notASession(c.get("apiKeyId"), c.req.header("Authorization"))) {
    return c.json({ error: "Hootie answers people signed in to the nest, not API keys.", reason: "session_required" }, 403);
  }
  const userId = c.get("userId");
  if (!userId) return c.json({ error: "Not signed in" }, 401);
  const [{ resolvePrincipal }, { resolveCallerEmail }] = await Promise.all([import("./principal.js"), import("../governance/access-guard.js")]);
  const principal = await resolvePrincipal(userId, await resolveCallerEmail(userId), requestBaseUrl(c.req.url));
  const people = matchPeople(await peopleAcross(principal), c.req.query("q") ?? "").slice(0, 50);
  return c.json({ people });
}

export const provider: Provider = {
  id: "people",
  tools: (ctx) => (ctx.people ? [peopleTool(ctx.people, ctx.principal)] : []),
  promptLines: () => [
    "To find a colleague (an assignee, who to message), use find_people: it never uses up a search. Colleagues the question names may already be listed in these instructions with their emails.",
  ],
};
