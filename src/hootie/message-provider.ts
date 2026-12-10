/**
 * send_message: Hootie writes to people — a direct message, a channel post or
 * a reply in a thread, with @mentions — always as a proposal the person
 * confirms on a card that shows who it reaches and the exact text.
 *
 * A thin composition of the chat MCP ops, run as the person on Confirm:
 * a DM is `context_conversations { action: "create", members }` (find-or-
 * create, so the same people are the same conversation) then
 * `context_comment { id: <conversation>, body }`; a channel post is
 * `context_comment { channel, body }`; a reply is `context_comment { thread,
 * body }`. Who can be messaged is what those ops already allow: people added
 * to that nest or its known agents (resolveMemberSpecs, the resolver the
 * conversation op uses), only in a nest the person was added to and where
 * chat is on. Nothing here widens it.
 */
import { isConversationId, isPrivateChannel, resolveMemberSpecs } from "../chat/containers.js";
import { getThread } from "../annotations/service.js";
import { getNodeForCaller } from "../nodes/service.js";
import type { HootieTool } from "./tools.js";
import { callAs, nameOfPerson, NO_SUCH_NEST, type RegistryContext } from "./mcp-provider.js";
import type { ReadableNest } from "./principal.js";
import { presentAction } from "./present.js";
import { propose, registerExecutor } from "./confirm.js";
import { HOOTIE_CLIENT } from "./context.js";
import type { Provider } from "./providers/index.js";

const MAX_BODY = 4000;
const MENTION = /(^|\s)@([\w.+-]+(?:@[\w.-]+)?)/g;

interface SendInput {
  nest?: unknown;
  to?: unknown;
  channel?: unknown;
  thread?: unknown;
  body?: unknown;
}

/** Fixed copy: the same for a nest without chat and one the person isn't in. */
export const CANT_MESSAGE_HERE = "You can message people only in a nest you were added to, where chat is on. list_nests shows your nests.";

type Checked =
  | { refused: string }
  | { nest: ReadableNest; to?: string[]; channel?: string; thread?: string; body: string };

function check(input: unknown, ctx: RegistryContext): Checked {
  const i = (input ?? {}) as SendInput;
  const nest = ctx.principal.resolveNest(i.nest);
  if (!nest) return { refused: NO_SUCH_NEST };
  const modes = [i.to !== undefined, i.channel !== undefined, i.thread !== undefined].filter(Boolean).length;
  if (modes !== 1) return { refused: "Give exactly one of: to (people), channel, or thread." };
  if (typeof i.body !== "string" || !i.body.trim()) return { refused: "body must be the message text." };
  if (i.body.length > MAX_BODY) return { refused: `body is at most ${MAX_BODY} characters.` };
  if (i.to !== undefined && (!Array.isArray(i.to) || i.to.length === 0 || i.to.some((t) => typeof t !== "string"))) {
    return { refused: "to must be a list of names, emails or @handles." };
  }
  for (const k of ["channel", "thread"] as const) {
    if (i[k] !== undefined && (typeof i[k] !== "string" || !(i[k] as string).trim())) return { refused: `${k} must be a string.` };
  }
  return { nest, to: i.to as string[] | undefined, channel: i.channel as string | undefined, thread: i.thread as string | undefined, body: i.body };
}

/**
 * A full name written after @ ("@Dana Okafor") as the chat reads it: the
 * chat takes one word after @, so "@Dana Okafor" would show the chip and then
 * " Okafor" again. A known person's full name becomes "@(Dana Okafor)", the
 * form the chat resolves whole. Anything else is left as written.
 */
export function keepFullNames(text: string, names: Array<string | null | undefined>): string {
  const full = [...new Set(names.map((n) => n?.trim()).filter((n): n is string => !!n && /\s/.test(n)))].sort((a, b) => b.length - a.length);
  let out = text;
  for (const name of full) {
    const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
    out = out.replace(new RegExp(`(^|\\s)@${esc}(?![\\w.-])`, "gi"), (_m, pre: string) => `${pre}@(${name})`);
  }
  return out;
}

const mentionsIn = (body: string) => [...body.matchAll(MENTION)].map((m) => `@${m[2]}`);

export function sendMessageTool(ctx: RegistryContext): HootieTool {
  return {
    name: "send_message",
    kind: "read",
    description:
      "Propose a message from the person: a direct message to people (`to`), a post in a channel (`channel`), or a reply in a thread (`thread`), in one nest. " +
      "@name in the body mentions that person. Nothing is sent until the person confirms the card, which shows who it reaches and the text. " +
      "Only people added to that nest (or its agents) can be messaged there.",
    input_schema: {
      type: "object",
      properties: {
        nest: { type: "string", description: "The nest's id or name, from list_nests" },
        to: { type: "array", items: { type: "string" }, description: "A direct message: the people (names, emails or @handles)" },
        channel: { type: "string", description: "A channel post: the channel's name" },
        thread: { type: "string", description: "A reply: the thread id, from a channel, conversation or comments read" },
        body: { type: "string", description: "The message, as the person would write it" },
      },
      required: ["nest", "body"],
    },
    validate: (input) => {
      const c = check(input, ctx);
      return "refused" in c ? c.refused : null;
    },
    status: (input) => {
      const c = check(input, ctx);
      return "refused" in c ? "Drafted a message" : `Proposed: a message · ${c.nest.name}`;
    },
    run: async (input) => {
      const c = check(input, ctx);
      if ("refused" in c) return { content: c.refused, isError: true };
      if (!ctx.proposals) return { content: "Messages can't be sent from here.", isError: true };
      const { nest, body } = c;
      if (!(await ctx.principal.chatOn(nest.id)) || !(await ctx.principal.member(nest.id))) {
        return { content: CANT_MESSAGE_HERE, isError: true };
      }
      let recipients: string[];
      let args: Record<string, unknown>;
      if (c.to) {
        let resolved;
        try {
          resolved = await resolveMemberSpecs(nest.id, c.to);
        } catch (err) {
          // The resolver's own words: it names only what the model asked for.
          return { content: (err as Error).message, isError: true };
        }
        const me = ctx.principal.email.toLowerCase();
        const people = resolved.people.filter((p) => p.email !== me);
        if (people.length + resolved.agents.length === 0) return { content: "A direct message needs someone other than the person.", isError: true };
        // Names, not addresses (FU-3): the address only when there is no name.
        recipients = [...people.map((p) => p.name ?? p.email), ...resolved.agents.map((h) => `@${h}`)];
        args = { to: [...people.map((p) => p.email), ...resolved.agents.map((h) => `@${h}`)], body };
      } else if (c.channel) {
        recipients = [`#${c.channel.replace(/^#/, "")} in ${nest.name}`];
        args = { channel: c.channel, body };
      } else {
        // Name where the reply lands (rollup 5 red team, F2): a thread id can
        // come from anything Hootie read, so the card says which channel,
        // conversation or document it is, and only one this person can read.
        const place = await threadPlace(nest, c.thread!, ctx.principal);
        if (!place) return { content: "That thread isn't one the person can reply in here.", isError: true };
        recipients = [place];
        args = { thread: c.thread, body };
      }
      const nameOf = await nameOfPerson(ctx);
      const mentions = mentionsIn(body).map((m) => `@${nameOf(m.slice(1)) ?? m.slice(1)}`);
      if (mentions.length) recipients.push(`Mentions: ${mentions.join(", ")}`);
      // The full names this person can @mention, kept with the stored action so
      // the executor sends "@Dana Okafor" whole (PO-1671), edits included.
      const names = ((await ctx.people?.().catch(() => [])) ?? []).map((p) => p.name).filter((n): n is string => !!n && /\s/.test(n));
      if (names.length) args.mention_names = names;
      return propose(ctx, {
        tool: "send_message",
        args,
        nest,
        readerMay: true,
        title: c.to ? "Send a direct message" : c.channel ? "Post in a channel" : "Reply in a thread",
        effect: "add",
        fields: presentAction({ tool: "send_message", args: { body }, nestName: nest.name, titleOf: () => null, typeOf: () => null, personOf: () => null }).fields,
        recipients,
        run: "message",
      });
    },
  };
}

/** Where a thread lives, in words, or null when it is not in this nest or the person can't read it. */
async function threadPlace(nest: ReadableNest, threadId: string, who: { userId: string; email: string }): Promise<string | null> {
  const t = await getThread(threadId).catch(() => null);
  if (!t || t.nestId !== nest.id) return null;
  const node = await getNodeForCaller(nest.id, { id: t.nodeId }, who.userId, who.email).catch(() => null);
  if (!node) return null;
  if (isConversationId(t.nodeId)) return `A reply in your conversation "${node.frontmatter.title}" in ${nest.name}`;
  if (t.nodeId.startsWith("nodes/channels/")) {
    const name = t.nodeId.slice("nodes/channels/".length);
    const priv = await isPrivateChannel(nest.id, t.nodeId).catch(() => true);
    return `A thread reply in ${priv ? `${name} (private)` : `#${name}`} in ${nest.name}`;
  }
  return `A reply on "${node.frontmatter.title}" in ${nest.name}`;
}

/** Confirm sends it: a new conversation for a direct message, else the channel or thread. */
registerExecutor("message", async (confirmed, at) => {
  const nest = { id: at.nestId! } as ReadableNest;
  const as = { principal: at.who, turn: { turnId: at.batch }, client: HOOTIE_CLIENT };
  const text = keepFullNames(String(confirmed.body), Array.isArray(confirmed.mention_names) ? (confirmed.mention_names as string[]) : []);
  if (Array.isArray(confirmed.to)) {
    const conv = await callAs("context_conversations", { nest: nest.id, action: "create", members: confirmed.to }, nest, as, "write");
    if (typeof conv === "string" || conv.isError) return { text: typeof conv === "string" ? conv : conv.text, isError: true };
    const id = (conv.data as { conversation?: { id?: string } })?.conversation?.id;
    if (!id) return { text: "The conversation couldn't be opened.", isError: true };
    return sent(await callAs("context_comment", { nest: nest.id, id, body: text }, nest, as, "write"));
  }
  const where = confirmed.channel !== undefined ? { channel: confirmed.channel } : { thread: confirmed.thread };
  return sent(await callAs("context_comment", { nest: nest.id, ...where, body: text }, nest, as, "write"));
});

function sent(out: Awaited<ReturnType<typeof callAs>>): string | { text: string; isError: true } {
  if (typeof out === "string") return out.startsWith("This API key") ? { text: out, isError: true } : out;
  return out.isError ? { text: out.text, isError: true } : out.text;
}

export const provider: Provider = {
  id: "message",
  tools: (ctx) => [sendMessageTool(ctx)],
  promptLines: () => ["send_message proposes a message from the person: a direct message, a channel post or a thread reply. Write messages the way the person would, in their voice, and only to the people they named."],
};
