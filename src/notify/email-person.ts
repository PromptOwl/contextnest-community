/**
 * The two gated person emails (prd-s4 §7.1–7.3): the digest (`person_digest`)
 * and the grouped "needs you" email (`person_now`). Pure: the gate
 * (email-gate.ts) reads the rows, resolves names and current titles, and
 * hands over sections of lines; this module only lays them out, as plain text
 * and as 560 px HTML in the same frame as the other nest emails.
 *
 * Every title and name arrives already neutralized (inertLine). Links are
 * built by the server from PUBLIC_BASE_URL only.
 */
import { escapeHtml } from "./email-render.js";

export const GROUPS = [
  "waiting",
  "overdue",
  "due_today",
  "assigned",
  "added",
  "mentions",
  "replies",
  "shared",
  "approved",
  "changes",
  "access",
  "agent",
] as const;
export type Group = (typeof GROUPS)[number];

export const GROUP_LABEL: Record<Group, string> = {
  waiting: "Waiting on you",
  overdue: "Overdue",
  due_today: "Due today",
  assigned: "Assigned to you",
  added: "Added to the nest",
  mentions: "Mentions",
  replies: "Replies and comments",
  shared: "Shared with you",
  approved: "Approved",
  changes: "Changes requested",
  access: "Access decisions",
  agent: "Agent notices",
};

export interface Line {
  /** The line as the digest shows it, under its nest. */
  text: string;
  /** The same line in a "needs you" email, which names the nest. */
  nowText: string;
  /** The subject's short form when the email is about this one item. */
  short: string;
  /** The actor's display name, when the line has one. */
  actor: string | null;
  url: string | null;
}

export interface Section {
  nestId: string | null;
  /** The nest's name (neutralized), or null for account-level notices. */
  name: string | null;
  /** A bound or chat nest: kinds and counts only, no titles or item links. */
  countsOnly: boolean;
  /** A private channel (chat nest): the heading says so. */
  channel: boolean;
  openUrl: string;
  groups: Partial<Record<Group, { count: number; lines: Line[] }>>;
  /** Rows in the section (the subject's "updates"). */
  total: number;
  /** "Ask <Nest> by email" when replies are available for this nest. */
  askAddress: string | null;
}

export interface Frame {
  base: string;
  settingsUrl: string;
  myWorkUrl: string;
  unsubscribeUrl: string | null;
  /** The reply paragraph, when the email carries a Reply-To. */
  reply: { assistant: string; nestName: string } | null;
}

export const MARKER = "— Reply above this line —";
const OPENER_ONE = "This needs you, and you weren't in the app, so we're emailing.";
const OPENER_MANY = "These need you, and you weren't in the app, so we're emailing.";

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function replyLines(f: Frame): string[] {
  if (!f.reply) return [];
  return [MARKER, `Reply to this email to ask ${f.reply.assistant} about ${f.reply.nestName}. It answers`, "from what you can read and can't change anything."];
}

function footerLines(f: Frame, howOften: string[]): string[] {
  return [
    ...replyLines(f),
    ...howOften,
    `  ${f.settingsUrl}`,
    ...(f.unsubscribeUrl ? ["Stop these emails:", `  ${f.unsubscribeUrl}`] : []),
    "ContextNest",
  ];
}

function heading(s: Section): string {
  if (!s.name) return "YOUR ACCOUNT";
  return s.channel ? `PRIVATE CHANNEL "${s.name}"` : s.name.toUpperCase();
}

/** The sections in digest order: most waiting first, then most rows. */
export function orderSections(sections: Section[]): Section[] {
  const waiting = (s: Section) => s.groups.waiting?.count ?? 0;
  return [...sections].sort((a, b) => waiting(b) - waiting(a) || b.total - a.total);
}

export function digestSubject(sections: Section[]): string {
  const total = sections.reduce((n, s) => n + s.total, 0);
  const nests = sections.filter((s) => s.nestId);
  if (nests.length === 0) return `Your ContextNest digest (${plural(total, "update")})`;
  if (nests.length === 1 && sections.length === 1) return `Your ContextNest digest: ${nests[0].name} (${plural(total, "update")})`;
  return `Your ContextNest digest: ${plural(total, "update")} in ${plural(sections.length, "nest")}`;
}

/** A "needs you" subject (§7.3), also used for a digest holding only held "needs you" rows. */
export function nowSubject(items: number, only: Line | null): string {
  if (items === 1 && only) return only.actor ? `${only.actor} needs you: ${only.short}` : `This needs you in ContextNest: ${only.short}`;
  return `${items} things need you in ContextNest`;
}

export interface DigestInput {
  greeting: string;
  sections: Section[];
  subject: string;
  footer: "digest" | "digest_twice" | "now";
  perKind: number;
  maxNests: number;
  frame: Frame;
}

const FOOTER_TEXT: Record<DigestInput["footer"], string> = {
  digest: "You get one digest each weekday morning. Change how often:",
  digest_twice: "You get a digest each weekday morning and afternoon. Change how often:",
  now: "You get emails as things need you, grouped, and a morning digest for the rest. Change how often:",
};

export function renderDigest(d: DigestInput): { subject: string; text: string; html: string } {
  const f = d.frame;
  const shown = orderSections(d.sections).slice(0, d.maxNests);
  const hidden = d.sections.length - shown.length;
  const text: string[] = [d.greeting, ""];
  const cards: string[] = [];
  for (const s of shown) {
    text.push(heading(s));
    const card: string[] = [`<h2 style="margin:0 0 12px;font-size:17px;">${escapeHtml(s.channel ? `Private channel "${s.name}"` : s.name ?? "Your account")}</h2>`];
    for (const g of GROUPS) {
      const grp = s.groups[g];
      if (!grp || grp.count === 0) continue;
      text.push(`${GROUP_LABEL[g]} (${grp.count})`);
      const waiting = g === "waiting";
      const accent = waiting ? "border-left:3px solid #1e3a8a;padding-left:12px;" : "";
      card.push(
        `<div style="margin:0 0 14px;${accent}"><div style="font-size:12px;font-weight:600;color:${waiting ? "#1e3a8a" : "#6b7280"};">${escapeHtml(GROUP_LABEL[g])} <span style="font-weight:400;color:#9ca3af;">(${grp.count})</span></div>`,
      );
      if (!s.countsOnly) {
        const lines = grp.lines.slice(0, d.perKind);
        for (const l of lines) {
          text.push(`- ${l.text}`);
          if (l.url) text.push(`  ${l.url}`);
          card.push(
            `<div style="font-size:14px;line-height:1.5;margin:4px 0;">${l.url ? `<a href="${escapeHtml(l.url)}" style="color:#111827;">${escapeHtml(l.text)}</a>` : escapeHtml(l.text)}</div>`,
          );
        }
        const more = grp.lines.length - lines.length;
        if (more > 0) {
          text.push(`- and ${more} more`, `  ${f.myWorkUrl}`);
          card.push(`<div style="font-size:14px;margin:4px 0;"><a href="${escapeHtml(f.myWorkUrl)}" style="color:#1e3a8a;">and ${more} more</a></div>`);
        }
      }
      card.push("</div>");
    }
    if (s.countsOnly && s.nestId) {
      text.push("Open:", `  ${s.openUrl}`);
      card.push(`<div style="font-size:14px;"><a href="${escapeHtml(s.openUrl)}" style="color:#1e3a8a;">Open</a></div>`);
    }
    if (s.askAddress && s.name) {
      text.push(`Ask ${s.name} by email:`, `  mailto:${s.askAddress}`);
      card.push(
        `<div style="font-size:13px;margin-top:12px;padding-top:12px;border-top:1px solid #f0f0f0;"><a href="mailto:${escapeHtml(s.askAddress)}" style="color:#1e3a8a;">Ask ${escapeHtml(s.name)} by email</a></div>`,
      );
    }
    text.push("");
    cards.push(`<div style="border:1px solid #e5e7eb;border-radius:10px;padding:18px 20px;margin:0 0 16px;">${card.join("")}</div>`);
  }
  if (hidden > 0) text.push(`And ${hidden} more ${hidden === 1 ? "nest" : "nests"} in My Work:`, `  ${f.myWorkUrl}`, "");
  text.push("Everything is also in My Work:", `  ${f.myWorkUrl}`, "");
  text.push(...footerLines(f, [FOOTER_TEXT[d.footer]]));
  const [hello, ...rest] = d.greeting.split(". ");
  const html = frameHtml(
    `<h1 style="margin:0 0 4px;font-size:22px;">${escapeHtml(hello.replace(/\.$/, ""))}</h1>
<p style="margin:0 0 20px;color:#374151;font-size:15px;">${escapeHtml(rest.join(". "))}</p>
${cards.join("\n")}
${hidden > 0 ? `<p style="font-size:14px;">And ${hidden} more ${hidden === 1 ? "nest" : "nests"} in My Work.</p>` : ""}
<p style="margin:20px 0;"><a href="${escapeHtml(f.myWorkUrl)}" style="display:inline-block;padding:11px 18px;background:#1e3a8a;color:#fff;border-radius:6px;text-decoration:none;font-size:14px;font-weight:600;">Open My Work</a></p>`,
    f,
    FOOTER_TEXT[d.footer],
  );
  return { subject: d.subject, text: text.join("\n"), html };
}

export interface NowInput {
  lines: Line[];
  items: number;
  frame: Frame;
}

export function renderNow(n: NowInput): { subject: string; text: string; html: string } {
  const f = n.frame;
  const text: string[] = [n.items === 1 ? OPENER_ONE : OPENER_MANY, ""];
  const cards: string[] = [];
  for (const l of n.lines) {
    text.push(`- ${l.nowText}`);
    if (l.url) text.push(`  ${l.url}`);
    cards.push(
      `<div style="border:1px solid #e5e7eb;border-radius:10px;padding:12px 16px;margin:0 0 10px;font-size:14px;">${l.url ? `<a href="${escapeHtml(l.url)}" style="color:#1e3a8a;">${escapeHtml(l.nowText)}</a>` : escapeHtml(l.nowText)}</div>`,
    );
  }
  text.push("", ...footerLines(f, ["Change how often you get emails:"]));
  const subject = nowSubject(n.items, n.items === 1 ? n.lines[0] ?? null : null);
  const html = frameHtml(
    `<p style="margin:0 0 16px;font-size:15px;">${escapeHtml(n.items === 1 ? OPENER_ONE : OPENER_MANY)}</p>\n${cards.join("\n")}`,
    f,
    "Change how often you get emails:",
  );
  return { subject, text: text.join("\n"), html };
}

/** "You get one digest each weekday morning. Change how often:" → the sentence, then "Change how often" as the settings link. */
function howOftenHtml(howOften: string, settingsUrl: string): string {
  const at = howOften.indexOf("Change how often");
  const lead = at > 0 ? `${escapeHtml(howOften.slice(0, at).trim())} ` : "";
  const label = (at >= 0 ? howOften.slice(at) : "Email settings").replace(/:\s*$/, "");
  return `${lead}<a href="${escapeHtml(settingsUrl)}" style="color:#6b7280;">${escapeHtml(label)}</a>`;
}

/** The card both gated emails sit in (s6 mock-ups 01–04): product header over a rule, body, a rule, the reply block and footer. */
function frameHtml(body: string, f: Frame, howOften: string): string {
  const reply = f.reply
    ? `<p style="margin:0 0 8px;color:#9ca3af;font-size:12px;">${escapeHtml(MARKER)}</p>
<p style="margin:0 0 12px;font-size:14px;line-height:1.6;color:#111827;">Reply to this email to ask ${escapeHtml(f.reply.assistant)} about ${escapeHtml(f.reply.nestName)}. It answers from what you can read and can't change anything.</p>`
    : "";
  return `<!doctype html><html><body style="margin:0;padding:24px 12px;background:#f4f4f5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#111827;">
<div style="max-width:560px;margin:0 auto;background:#fff;border:1px solid #e5e7eb;border-radius:12px;">
<div style="padding:18px 32px 14px;border-bottom:1px solid #f0f0f0;font-size:13px;font-weight:600;color:#6b7280;">ContextNest</div>
<div style="padding:28px 32px;">
${body}
<div style="border-top:1px solid #e5e7eb;margin:20px 0 16px;"></div>
${reply}
<p style="margin:0;font-size:12px;line-height:1.6;color:#6b7280;">${howOftenHtml(howOften, f.settingsUrl)}${
    f.unsubscribeUrl ? `<br><a href="${escapeHtml(f.unsubscribeUrl)}" style="color:#6b7280;">Stop these emails</a>` : ""
  }<br>ContextNest</p>
</div></div></body></html>`;
}
