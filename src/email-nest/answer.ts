/**
 * The words of an emailed question and its reply (PRD §5.3.7, §7.4, §7.5).
 * Pure: the inbound pipeline (inbound.ts) hands in what it read and checked.
 *
 * - `extractQuestion`: the person's own words above the quoted email.
 * - `renderAnswer`: the answer email (text and 560 px HTML, no button).
 * - `renderRefusal`: the fixed refusal copy.
 *
 * Every link is built by the server from PUBLIC_BASE_URL; the model's answer
 * goes through inertEmailText, so it carries no link of its own.
 */
import { escapeHtml } from "../notify/email-render.js";
import { inertEmailText, inertLine } from "../hootie/inert.js";
import { REPLY_MARKER } from "./welcome.js";

export const QUESTION_MAX = 4000;

/** A line that starts the quoted part of a reply (or a signature). */
export function startsQuote(lines: string[], i: number): boolean {
  const l = lines[i];
  const t = l.trim();
  if (t.includes(REPLY_MARKER)) return true;
  if (/^>/.test(t)) return true;
  if (l === "-- " || t === "--") return true;
  if (/^-{2,}\s*Original Message\s*-{2,}$/i.test(t)) return true;
  if (/^_{10,}$/.test(t)) return true;
  if (/^(Get Outlook for|Sent from my|Sent from Outlook)/i.test(t)) return true;
  if (/^Begin forwarded message:?$/i.test(t)) return true;
  // "On <date>, <someone> wrote:" (Gmail, Apple Mail), on one line or wrapped onto two.
  if (/^On\s.+wrote:\s*$/i.test(t)) return true;
  if (/^On\s/i.test(t) && i + 1 < lines.length && /wrote:\s*$/i.test(lines[i + 1].trim()) && !/^On\s/i.test(lines[i + 1].trim())) return true;
  // An Outlook header block: "From: …" followed closely by "Sent:" or "Date:".
  if (/^From:\s/i.test(t)) {
    for (let k = i + 1; k < Math.min(lines.length, i + 4); k++) if (/^(Sent|Date|To|Subject):\s/i.test(lines[k].trim())) return true;
  }
  return false;
}

/** HTML to plain text: tags dropped, blocks as lines, entities decoded. */
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|head)[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<blockquote[\s\S]*?<\/blockquote>/gi, "\n> \n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&amp;/gi, "&");
}

/** The question: the text above the quote, cut at 4,000 characters. */
export function extractQuestion(text: string): { question: string; cut: boolean } {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const kept: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (startsQuote(lines, i)) break;
    kept.push(lines[i]);
  }
  const body = kept.join("\n").trim();
  if (body.length <= QUESTION_MAX) return { question: body, cut: false };
  return { question: body.slice(0, QUESTION_MAX), cut: true };
}

export interface AnswerInput {
  answer: string;
  sources: Array<{ title: string; url: string }>;
  /** To or Cc held someone else. */
  othersAddressed: boolean;
  attachments: boolean;
  cut: boolean;
  assistant: string;
  openUrl: string;
  unsubscribeUrl: string;
}

const P = (s: string) => `<p style="margin:0 0 14px;font-size:14px;line-height:1.6;color:#111827;white-space:pre-wrap;">${s}</p>`;
const link = (url: string, label: string) => `<a href="${escapeHtml(url)}" style="color:#1e3a8a;">${escapeHtml(label)}</a>`;

const RULE = `<div style="border-top:1px solid #f0f0f0;margin:16px 0;"></div>`;
const code = (s: string) => `<code style="font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;">${s}</code>`;

/** The card every reply sits in (s3 mock-ups 22 and 28–37): the product header over a rule, the body, the footer. */
function frame(body: string, footer: string): string {
  return `<div style="margin:0;padding:24px;background:#f6f8fa;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#111827;">
<div style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e5e7eb;border-radius:12px;">
<div style="padding:18px 28px 14px;border-bottom:1px solid #f0f0f0;font-size:13px;font-weight:600;color:#6b7280;">ContextNest</div>
<div style="padding:22px 28px 24px;">
${body}
<div style="margin-top:18px;font-size:12px;line-height:1.6;color:#6b7280;">${footer}</div>
</div></div></div>`;
}

/**
 * Hootie cites as `[[Title]]` or `[[Title|label]]` (the house style in the
 * nest). In an email that markup is noise: it becomes its label. The cited
 * documents are linked once, under Sources (EX-30, EX-80).
 */
export function plainCitations(text: string): string {
  return text.replace(/\[\[([^[\]\n|]{1,200})(?:\|([^[\]\n]{1,200}))?\]\]/g, (_m, target: string, label?: string) => (label ?? target).trim());
}

export function renderAnswer(a: AnswerInput): { text: string; html: string } {
  const answer = inertEmailText(plainCitations(a.answer), QUESTION_MAX);
  const name = inertLine(a.assistant);
  const t: string[] = [];
  if (a.othersAddressed) t.push("I answered only you.", "");
  t.push(answer);
  if (a.attachments) t.push("", "I can't read attachments by email.");
  if (a.cut) t.push("", "(Your email was cut to 4,000 characters.)");
  t.push("", `Written by ${name} from the nest's documents. Check the sources.`, "");
  if (a.sources.length) {
    t.push("SOURCES");
    for (const s of a.sources) t.push(`- ${inertLine(s.title)}`, `  ${s.url}`);
    t.push("");
  }
  t.push(`${name} can't change anything by email. To make changes, open the nest:`, `  ${a.openUrl}`);
  t.push("Reply to ask more. Your agent can ask the same way with context_ask_nest.", "");
  t.push(REPLY_MARKER, "Stop emails about this nest:", `  ${a.unsubscribeUrl}`);
  const e = escapeHtml;
  const html = frame(
    [
      a.othersAddressed ? P("I answered only you.") : "",
      P(e(answer)),
      a.attachments ? P("I can't read attachments by email.") : "",
      a.cut ? P("(Your email was cut to 4,000 characters.)") : "",
      P(`<span style="color:#6b7280;">Written by ${e(name)} from the nest's documents. Check the sources.</span>`),
      a.sources.length
        ? `<div style="font-size:13px;font-weight:700;margin:4px 0 8px;">Sources</div>${a.sources
            .map((s, i) => `<div style="padding:8px 0;font-size:14px;${i ? "border-top:1px solid #f0f0f0;" : ""}">${link(s.url, inertLine(s.title))}</div>`)
            .join("")}`
        : "",
      RULE,
      `<p style="margin:0;font-size:13px;line-height:1.6;color:#111827;">${e(name)} can't change anything by email. To make changes, ${link(a.openUrl, "open the nest")}.<br>Reply to ask more. Your agent can ask the same way with ${code("context_ask_nest")}.</p>`,
    ].join("\n"),
    `${e(REPLY_MARKER)}<br>${link(a.unsubscribeUrl, "Stop emails about this nest")}`,
  );
  return { text: t.join("\n"), html };
}

export type RefusalKind = "not_yours" | "expired" | "no_access" | "off" | "capped" | "empty" | "failed";

export interface RefusalInput {
  kind: RefusalKind;
  nestName: string;
  openUrl: string;
  /** capped: the cap's text; failed: couldNotAnswer(reason). */
  message?: string;
  /** Every refusal but not_yours. */
  unsubscribeUrl: string | null;
  /** capped and empty: the marker line (they carry a Reply-To). */
  replies: boolean;
}

export function refusalBody(r: RefusalInput): { line: string; url: string | null } {
  const nest = inertLine(r.nestName);
  switch (r.kind) {
    case "not_yours":
      return {
        line: "This reply address belongs to someone else, so I can't answer you. If you need what it's about, ask the person who sent you the email to add you.",
        url: null,
      };
    case "expired":
      return { line: `This reply address has expired. Reply to a newer email from ${nest}, or open the nest to ask there:`, url: r.openUrl };
    case "no_access":
      return { line: `You no longer have access to ${nest}, so I can't answer.`, url: null };
    case "off":
      return { line: `Email to ${nest} is turned off. Open the nest to ask there:`, url: r.openUrl };
    case "empty":
      return { line: "I couldn't find a question in your email. Write it above the quoted text and send again.", url: null };
    default:
      return { line: inertEmailText(r.message ?? "", 600), url: null };
  }
}

export function renderRefusal(r: RefusalInput): { text: string; html: string } {
  const { line, url } = refusalBody(r);
  const t: string[] = [line];
  if (url) t.push(`  ${url}`);
  t.push("");
  let footerHtml: string;
  if (r.kind === "not_yours" || !r.unsubscribeUrl) {
    t.push("ContextNest");
    footerHtml = "ContextNest";
  } else {
    if (r.replies) t.push(REPLY_MARKER);
    t.push("Stop emails about this nest:", `  ${r.unsubscribeUrl}`);
    footerHtml = `${r.replies ? `${escapeHtml(REPLY_MARKER)}<br>` : ""}${link(r.unsubscribeUrl, "Stop emails about this nest")}`;
  }
  const html = frame(P(`${escapeHtml(line)}${url ? `<br>${link(url, url)}` : ""}`), footerHtml);
  return { text: t.join("\n"), html };
}
