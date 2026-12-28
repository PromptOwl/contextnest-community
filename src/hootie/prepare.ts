/**
 * prepareTurn(): how every Hootie turn is put together, once, for every
 * surface — Home and a nest's panel (routes.ts), a channel's @hootie and MCP
 * ask (agents/ask-nest.ts), and each agent of a channel crew (crew.ts).
 *
 *   who asks       the principal, resolved once (principal.ts), narrowed to
 *                  a channel's audience when the answer is posted there
 *   what it reads  the first retrieval and the instruction layers (context.ts),
 *                  the system documents as one snapshot (system-nest.ts)
 *   what it may do the turn's allowlist and budget (turn.ts), the providers'
 *                  tools and lines (providers/index.ts), one confirm card
 *   what it is told the system prompt (prompt.ts)
 *
 * The caller keeps only what is its own: how the answer reaches the person
 * (a stream, a posted reply) and what happens after it.
 */
import { randomUUID } from "node:crypto";
import type { ClientMetadata } from "../shared/client-metadata.js";
import { dataFenceTag } from "./agent.js";
import { assemble, mayNameSomeone, HOOTIE_CLIENT, type Assembled } from "./context.js";
import type { LayerPreview } from "./instructions.js";
import { resolvePrincipal, type Principal } from "./principal.js";
import { gatheredKey, oneNest, type GatheredNode } from "./retrieval.js";
import { buildSystemPrompt } from "./prompt.js";
import { HELPER_RESERVE_MS, loop, type HootieRoute } from "./runner.js";
import { systemSnapshot } from "./system-nest.js";
import { ChannelAudience } from "./audience.js";
import { EFFORT_PRESETS, TurnContext, nestNodeKey, turnDeadline } from "./turn.js";
import { extractMentions } from "../shared/mentions.js";
import type { Proposals } from "./confirm.js";
import type { ProviderContext } from "./providers/index.js";
import type { HootieTool } from "./agent.js";
import type { HelperAgent } from "./helper-agent.js";
import type { Crew } from "../agents/handoff-provider.js";

export interface TurnRequest {
  userId: string;
  email: string;
  baseUrl: string;
  /** The nest a nest's Hootie (or a channel) asks about; null is Home, across nests. */
  nestId: string | null;
  /** What the person wrote, verbatim. */
  message: string;
  /** The model route the turn runs on (runner.ts): a helper's child turn runs on it too. */
  route: HootieRoute;
  /** The browser session that asked is still alive (a sign-out ends the turn). */
  sessionAlive?: () => Promise<boolean>;
  /** The credential may contribute (context_ask_nest passes the key's); unset = a signed-in person. */
  contributor?: boolean;
  /** The document the panel has open, id-shaped already. */
  nodeId?: string | null;
  /** "Try it" (PO-1656): a draft instruction layer instead of the live one. */
  preview?: LayerPreview | null;
  /** What the checks that depend on the request read (default: the message). */
  request?: string;
  /** The turn's writes become proposals on one card. Off: no writes at all. */
  proposes: boolean;
  /** Only these writing tools are offered (a nest's panel); unset: every one. */
  writes?: ReadonlySet<string>;
  /** The thread a channel turn was asked in, rendered (ask-nest.ts). */
  conversation?: string;
  /** A nest agent answering instead of Hootie (crew.ts). */
  persona?: (HelperAgent & { instructions: string }) | null;
  /** A crew lead's hand_off targets (crew.ts). */
  crew?: Crew;
  /** The channel an answer will be posted in: the turn reads only what
   *  everyone there can (audience.ts, PO-1757). */
  postsIn?: string | null;
  /** A conversation's turn (a channel, a DM, an MCP ask): its search hands
   *  back documents only, never the asker's messages (rollup 6 red team, F3). */
  shared?: boolean;
  /** Home: the document a step (a chip, Reassign) is about, read first (PO-1706). */
  subject?: { nestId: string; nodeId: string } | null;
  /** Lines for the prompt's notes beyond the named colleagues (a step's REF_NOTE). */
  extraNotes?: string[];
}

interface PreparedTurn {
  principal: Principal;
  assembled: Assembled;
  turn: TurnContext;
  fenceTag: string;
  seen: ProviderContext["seen"];
  proposals: Proposals | null;
  tools: HootieTool[];
  /** The system prompt, with or without the tools' part. */
  prompt: (canSearch: boolean) => { system: string; cacheBreak: number };
  /** Everything this caller was handed this turn: what an answer may cite. */
  citable: () => GatheredNode[];
  /** The one live re-check (principal.ts), before every round and tool run. */
  stillAllowed: () => Promise<boolean>;
  /** Home: the colleagues module and this person's colleagues (next steps, PO-1654). */
  people: typeof import("./people.js") | null;
  colleagues: ReturnType<typeof import("./people.js")["colleaguesOf"]> | undefined;
}

/** One turn, ready to run. Null: the open document isn't one this person can ask about. */
export async function prepareTurn(r: TurnRequest): Promise<PreparedTurn | null> {
  const { nestId, message } = r;
  const home = nestId === null;
  const client: ClientMetadata = HOOTIE_CLIENT;
  const audience = nestId && r.postsIn ? await ChannelAudience.of(nestId, r.postsIn, { userId: r.userId, email: r.email }) : null;
  const principal = await resolvePrincipal(r.userId, r.email, r.baseUrl, { nestId, sessionAlive: r.sessionAlive, audience, contributor: r.contributor });
  const system = await systemSnapshot();
  const assembled = await assemble({ principal, message, nodeId: r.nodeId, preview: r.preview, client, system, subject: r.subject ?? null });
  if (!assembled) return null;
  const { gathered, anchor, question, instructions, rules } = assembled;
  // What the model may name (the server's own results, nothing else) and
  // what it may spend. Home looks across nests: the thorough preset's reads.
  const turn = new TurnContext({ nestId, turnId: randomUUID(), caller: { userId: r.userId, email: r.email }, userText: message, ...(home ? { budget: EFFORT_PRESETS.thorough } : {}) });
  for (const n of gathered.nodes) turn.allowInNest(n.nest_id ?? nestId!, n.id, n.title);
  // The turn record "What shaped this answer" is built from (PO-1657).
  turn.layers = instructions.layers;
  // Tool results are fenced under a tag no document can know (security r1 F6).
  const fenceTag = dataFenceTag();
  // What tool calls hand this person, so an answer can cite it; what the
  // first retrieval handed them is known to the cards too.
  const seen: ProviderContext["seen"] = new Map();
  for (const n of gathered.nodes) if (n.nest_id) seen.set(nestNodeKey(n.nest_id, n.id), n as GatheredNode & { nest_id: string; nest_name: string });
  const stillAllowed = () => principal.stillAllowed();
  const people = home ? await import("./people.js") : null;
  const colleagues = people ? people.colleaguesOf(principal) : undefined;
  // Writes never run in the turn: each becomes a proposal, and the turn's
  // proposals reach the person as one card (confirm.ts).
  const proposals = r.proposes ? new (await import("./confirm.js")).Proposals(r.userId) : null;
  const { toolsFor } = await import("./providers/index.js");
  const { tools, lines } = await toolsFor({
    principal,
    turn,
    client,
    seen,
    names: new Map(),
    system,
    message,
    question,
    gathered,
    request: r.request ?? message,
    ...(r.shared ? { shared: true } : {}),
    ...(proposals ? { proposals } : {}),
    ...(r.writes ? { writesOnly: r.writes } : {}),
    ...(colleagues ? { people: colleagues } : {}),
    ...(r.crew ? { crew: r.crew } : {}),
    // Helpers run as child turns of this one, on its model route (task-provider.ts).
    ...(home
      ? {
          helper: {
            run: (p) => loop(r.route, { ...p, fenceTag, stillAllowed }),
            until: Date.now() + turnDeadline.ms(turn.budget) - HELPER_RESERVE_MS,
            // The Agents room's one run registry sees every helper run (PO-1655).
            onRun: (run) => void import("../agents/runs.js").then((m) => m.agentRuns.report(run)).catch(() => undefined),
          } satisfies ProviderContext["helper"],
        }
      : {}),
  });
  // The colleagues the message names, resolved before the first round so
  // finding Dana costs no search — only when it may name someone.
  const notes = people && colleagues && mayNameSomeone(message) ? people.namedLines(people.namedIn(message, await colleagues()), extractMentions(message).length > 0) : [];
  // A nest agent's instructions: an approved (published) document, like the
  // standing ones, and like them guidance on HOW to answer, never more access.
  // In a channel its document passes the audience rule like any other
  // (audience.ts): if someone there can't read it, its instructions stay out.
  const personaReadable = !r.persona?.id || !audience || (await audience.narrow([{ id: r.persona.id, frontmatter: { status: "published" } }])).length > 0;
  const persona = r.persona && personaReadable
    ? `You are answering as the nest agent "${r.persona.title}" (@${r.persona.handle}), for this person, with only what they can read. Its instructions, from its published document:\n<documents>\n${r.persona.instructions.replace(/<\/?documents/gi, "< documents")}\n</documents>`
    : "";
  const prompt = (canSearch: boolean) =>
    buildSystemPrompt({
      nestName: principal.nests.get(nestId ?? "")?.name ?? "this nest",
      userEmail: r.email,
      anchor,
      blocks: gathered.blocks,
      instructions: [instructions.text, persona].filter(Boolean).join("\n\n"),
      personal: instructions.personal,
      rules,
      tools: canSearch,
      toolLines: lines,
      proposes: !!proposals,
      notes: [...notes, ...(r.extraNotes ?? [])],
      fenceTag,
      conversation: r.conversation,
      ...(home ? { across: principal.ranked().map((n) => n.name) } : {}),
    });
  // A channel answer cites only what reached it through its audience: the gathered documents.
  const citable = () => audience ? [...gathered.nodes] : [...gathered.nodes, ...[...seen.values()].filter((n) => !gathered.has(nestId ? n.id : gatheredKey(n))).map((n) => (nestId ? oneNest(n) : n))];
  return { principal, assembled, turn, fenceTag, seen, proposals, tools, prompt, citable, stillAllowed, people, colleagues };
}
