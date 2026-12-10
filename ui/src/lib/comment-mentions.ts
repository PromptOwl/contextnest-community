/**
 * `@mention` support for plain-textarea surfaces — the comments composer.
 *
 * The rich editor gets mentions from its ProseMirror plugin (MarkdownEditor/
 * extensions/Mention.ts) and its trigger/matching helpers (picker-match.ts).
 * A comment box is a `<textarea>`, so it needs the same two behaviours over a
 * plain string: turn a picked person into text at the caret, and split a
 * stored body into runs so a mention can be styled when it is rendered.
 *
 * Trigger detection and member matching are NOT re-implemented here — they
 * come from picker-match.ts, so the box and the editor agree on what an `@`
 * means and on which names resolve. Pure and DOM-free, like the rest of
 * ui/src/lib.
 */
import { detectTrigger, isMemberName, type MentionMember } from "../components/MarkdownEditor/picker-match";
import { isReservedHandle } from "../../../src/agents/reserved";

/**
 * What the picker writes for a person (PO-1650): the shortest form that still
 * names exactly them on this roster, so the box reads like the posted message
 * instead of showing an address. The server resolves a mention the same way
 * (src/shared/mentions.ts resolveMention: the address, else a unique first
 * part or display name), so each form reaches the person who was picked.
 *  - the address's first part ("sam"), when no one else has it as theirs or as a name;
 *  - else the display name in brackets ("(Sam Lee)"), when it is unique the same way;
 *  - else the address.
 * A form that is a reserved word (the server's own list: @here, @channel,
 * @everyone, @nest, @hootie) or an agent's handle is never written for a
 * person: "@here" would broadcast and "@scout" would wake the agent. It falls
 * through to the next form; the address is always safe.
 */
export function mentionHandle(
  person: { email: string; name?: string | null },
  roster: Array<{ email: string; name?: string | null }>,
  agentHandles: readonly string[] = [],
): string {
  const email = person.email;
  const lower = email.toLowerCase();
  const others = roster.filter((p) => p.email.toLowerCase() !== lower);
  const taken = (n: string) =>
    isReservedHandle(n) ||
    agentHandles.some((h) => h.toLowerCase() === n) ||
    others.some((p) => p.email.toLowerCase().split("@")[0] === n || (p.name ?? "").trim().toLowerCase() === n);
  const local = lower.split("@")[0];
  if (local && /^[a-z0-9._-]+$/.test(local) && !/\.$/.test(local) && !taken(local)) return local;
  const name = (person.name ?? "").trim();
  if (name && !name.includes(")") && !taken(name.toLowerCase())) return /^[A-Za-z0-9._-]+$/.test(name) ? name : `(${name})`;
  return email;
}

/**
 * The textarea value after picking `email` for the `@` trigger at `caret`.
 * `null` when there is no mention trigger there — the caller leaves the value
 * untouched rather than inserting at random.
 *
 * The inserted text is the full address plus one space: unique (so it resolves
 * for certain) and finished (so the next word doesn't extend the mention),
 * which is exactly what the editor's picker inserts.
 */
export function applyMentionPick(
  value: string,
  caret: number,
  email: string,
): { value: string; caret: number } | null {
  const before = value.slice(0, caret);
  const trigger = detectTrigger(before);
  if (!trigger || trigger.kind !== "mention") return null;

  const start = caret - trigger.length;
  const insert = `@${email} `;
  const after = value.slice(caret);
  // The insert already ends in a space; don't add a second one when the caret
  // sits right before existing text.
  const tail = after.startsWith(" ") ? after.slice(1) : after;
  return { value: value.slice(0, start) + insert + tail, caret: start + insert.length };
}

/** One `@name` as the server resolved it for a channel message (PO-1190):
 *  a person, an agent handle, or nobody. */
export type MentionRef =
  | { name: string; kind: "person"; display_name: string }
  | { name: string; kind: "agent"; wakeable: boolean }
  | { name: string; kind: "nobody" }
  /** `@channel` / `@here` (C1, PO-1196): everyone on the nest; reads as resolved. */
  | { name: "channel" | "here"; kind: "everyone" };

export type MentionSegment =
  | { kind: "text"; text: string }
  | { kind: "mention"; text: string; name: string; resolved: boolean; ref?: MentionRef };

/**
 * A bare name without the full stops that end a sentence: "thanks @rita."
 * names rita, and the dot stays text. Mirrors `bareName` in
 * src/shared/mentions.ts; no address, local part or handle ends in a dot.
 */
export function trimSentenceDots(bare: string): string {
  return bare.replace(/\.+$/, "");
}

// One pass, two alternatives: a code span — fenced block or inline, emitted as
// plain text because an `@name` there is source — or a mention in one of its
// three written forms. Both halves mirror src/shared/mentions.ts, whose
// `stripCode` blanks fenced blocks first and then inline spans, so what the
// server declines to notify for is exactly what this declines to decorate; if
// one moves, so does the other.
const SEGMENT =
  /((?:```[\s\S]*?```)|(?:`[^`\n]*`))|(?:(^|\s)@(?:\(([^)]+)\)|([a-zA-Z0-9._@-]+)))/g;

/**
 * A comment body split into text and mention runs, in order, concatenating
 * back to the original string. `resolved` says whether the name matches
 * exactly one member — an unresolved mention is styled as broken rather than
 * passed off as a live reference, because the server won't notify on it.
 *
 * With no roster to check against — still loading, or a public reader who
 * isn't allowed one — every mention reads as resolved. Same contract as the
 * editor's decoration: an optimistic mention is a plain name, whereas marking
 * them all broken would tell a reader that a whole thread of real mentions
 * went nowhere.
 *
 * `refs` is a channel message's own `mentions` list: when given, each name
 * takes the server's verdict (person, agent or nobody) instead of the roster,
 * so an agent handle reads as resolved and the reader needs no roster at all.
 * A name the list does not carry reads as resolved, like the no-roster case.
 */
export function mentionSegments(
  body: string,
  members: MentionMember[],
  refs?: MentionRef[],
): MentionSegment[] {
  const segments: MentionSegment[] = [];
  const text = body || "";
  const rosterKnown = members.length > 0;
  const refFor = (name: string) => refs?.find((r) => r.name.toLowerCase() === name.toLowerCase());
  let last = 0;
  const pushText = (s: string) => {
    if (!s) return;
    const prev = segments[segments.length - 1];
    // Merge adjacent text runs so a body with no mentions is one segment.
    if (prev?.kind === "text") prev.text += s;
    else segments.push({ kind: "text", text: s });
  };

  SEGMENT.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = SEGMENT.exec(text)) !== null) {
    const [full, code, lead, bracketed, bare] = match;
    if (code) {
      // Code span: nothing to decorate, but it must not be dropped either.
      pushText(text.slice(last, match.index + full.length));
      last = match.index + full.length;
      continue;
    }
    // A sentence's full stop is not part of a bare name; it stays text.
    const dots = bare ? bare.length - trimSentenceDots(bare).length : 0;
    const name = (bracketed || trimSentenceDots(bare || "")).trim();
    const start = match.index + (lead ? lead.length : 0);
    const end = match.index + full.length - dots;
    // "@..." names nobody: leave it as the text it is.
    if (!name) continue;
    pushText(text.slice(last, start));
    const ref = refs ? refFor(name) : undefined;
    segments.push({
      kind: "mention",
      text: text.slice(start, end),
      name,
      resolved: refs ? ref?.kind !== "nobody" : !rosterKnown || isMemberName(members, name),
      ...(ref ? { ref } : {}),
    });
    last = end;
  }
  pushText(text.slice(last));
  return segments;
}
