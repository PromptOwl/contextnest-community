/**
 * The welcome email (PRD §7.1, §7.2). With a reply address (rollup 2, replies
 * available) it carries "ASK THE NEST BY EMAIL" and the marker line; without
 * one, neither (and the caller sets no Reply-To). Pure: every value
 * comes in already read and access-checked (src/email-nest/share.ts), and the
 * untrusted parts (the note, the sharer's name, the summary) already made
 * inert. Owner-written text (nest name, team name, document titles) is made
 * inert here, in the body; the subject keeps the plain one-line name. The text and HTML parts carry the same summary, links, connect
 * lines and unsubscribe URL (EX-21). 560 px, table layout, inline styles,
 * like the other emails (src/notify/email-render.ts).
 */
import { escapeHtml } from "../notify/email-render.js";
import { inertLine } from "../hootie/inert.js";
import { CONNECT_COPY, connectLines, connectParts, type ConnectOptions } from "../shared/connect-copy.js";

export interface WelcomeInput {
  nestName: string;
  sharerName: string;
  sharerEmail: string;
  permission: string;
  note: string | null;
  /** The team the access came through, or null for a direct share. */
  viaTeam: string | null;
  /** null: a bound or chat nest, which gets no summary and no start links. */
  summary: string | null;
  startLinks: Array<{ title: string; url: string }>;
  openUrl: string;
  /** The account was made by this add ("fresh") or by an earlier invite. */
  openVariant: "fresh" | "earlier";
  connect: ConnectOptions;
  /** effectiveHootieBrand().name, read at send time. */
  assistantName: string;
  unsubscribeUrl: string;
  /** The recipient's address, named in "Only email sent from … is answered". */
  recipientEmail?: string;
  /** Replies are available: the ask paragraph and the marker line. */
  replies?: boolean;
}

/** The marker the inbound side cuts quoted text at (PRD §5.3.7). */
export const REPLY_MARKER = "— Reply above this line —";

/** The role as a badge word and what it allows (PRD §7.1: "Editor (read and edit)" in plain text). */
const ROLE: Record<string, { badge: string; allows: string }> = {
  read: { badge: "Viewer", allows: "read only" },
  write: { badge: "Editor", allows: "read and edit" },
  admin: { badge: "Admin", allows: "read, edit and manage people" },
};

const one = (s: string) => s.replace(/[\r\n]+/g, " ").trim();

/**
 * Prose wrapped within the 72-column rule (PRD §7). It fills to 70, as the
 * approved mock-up and §7.1 break the "ask by email" paragraph; a URL is
 * never in prose.
 */
const PROSE_WIDTH = 70;
export function wrapProse(s: string): string[] {
  const out: string[] = [];
  let line = "";
  for (const word of s.split(/ +/)) {
    if (line && line.length + 1 + word.length > PROSE_WIDTH) {
      out.push(line);
      line = word;
    } else line = line ? `${line} ${word}` : word;
  }
  if (line) out.push(line);
  return out;
}

export function welcomeSubject(sharerName: string, nestName: string): string {
  return one(`${sharerName} invited you to ${nestName} on ContextNest`);
}

export function renderWelcome(w: WelcomeInput): { subject: string; text: string; html: string } {
  const nest = inertLine(w.nestName);
  const sharer = one(w.sharerName);
  const roleParts = ROLE[w.permission] ?? ROLE.read;
  const role = `${roleParts.badge} (${roleParts.allows})`;
  const team = w.viaTeam ? inertLine(w.viaTeam) : null;
  const name = one(w.assistantName);
  const subject = welcomeSubject(sharer, one(w.nestName));
  const openLabel =
    w.openVariant === "earlier"
      ? "Open the nest (sign in with the details from your earlier sign-in email, or reset your password):"
      : "Open the nest (you'll sign in with the details in your sign-in email):";
  const why = team
    ? `You get this because you're in the team "${team}", which has access to ${nest}.`
    : `You get this because ${sharer} invited you to ${nest}.`;
  const first = team
    ? `${sharer} invited you to ${nest}, a nest on ContextNest, through your team "${team}".`
    : `${sharer} invited you to ${nest}, a nest on ContextNest.`;
  const summaryHead = `${name.toUpperCase()}'S SUMMARY (AI, from documents you can read)`;

  // ── Plain text ──
  const t: string[] = [first, `Your access: ${role}.`, ""];
  if (w.note) t.push(`Note from ${sharer} (${w.sharerEmail}):`, `"${w.note}"`, "");
  if (w.summary !== null) {
    t.push(summaryHead, w.summary, "");
    if (w.startLinks.length) {
      t.push("START HERE");
      for (const l of w.startLinks) t.push(`- ${inertLine(l.title)}`, `  ${l.url}`);
      t.push("");
    }
  }
  const askPara = w.replies
    ? `Reply to this email with a question. ${name}, the nest's assistant, answers from the documents you can read and links what it used. It can't change anything by email. Replies go to ${name}, not to ${sharer}; to write to them, email ${w.sharerEmail}. Only email sent from ${w.recipientEmail ?? "your address"} is answered.`
    : null;
  t.push(openLabel, `  ${w.openUrl}`, "");
  if (askPara) t.push("ASK THE NEST BY EMAIL", ...wrapProse(askPara), "");
  t.push("CONNECT YOUR AGENT", ...connectLines(w.connect), "");
  if (askPara) t.push(REPLY_MARKER);
  t.push(why, "Stop emails about this nest:", `  ${w.unsubscribeUrl}`, "ContextNest");
  const text = t.join("\n");

  // ── HTML (mock screen 2, "Rollup 1") ──
  const e = escapeHtml;
  const mono = (s: string) =>
    `<div style="font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;line-height:1.5;color:#111827;background:#f3f4f6;border-radius:6px;padding:8px 10px;word-break:break-all;">${e(s)}</div>`;
  const link = (url: string, label: string) => `<a href="${e(url)}" target="_blank" style="color:#1e3a8a;text-decoration:underline;">${e(label)}</a>`;
  const section = (body: string, top = 20) => `<tr><td style="padding:${top}px 28px 0;font-size:14px;line-height:1.6;color:#374151;">${body}</td></tr>`;
  const heading = (s: string) => `<div style="font-size:13px;font-weight:700;color:#111827;padding-bottom:6px;">${s}</div>`;
  const sub = (s: string) => `<p style="margin:14px 0 4px;font-size:13px;font-weight:700;color:#111827;">${e(s)}</p>`;
  const p = connectParts(w.connect);
  const askHtml = p.ask.length
    ? `<p style="margin:14px 0 0;padding-top:12px;border-top:1px solid #e5e7eb;">${e(CONNECT_COPY.askLead(name))} <code>${e(CONNECT_COPY.askTool)}</code> with <code>${e(CONNECT_COPY.askArgs)}</code>.</p>`
    : "";
  const connectHtml =
    p.kind === "oauth"
      ? `<p style="margin:0;">${e(CONNECT_COPY.oauthLead)} There is no key or password in this email.</p>
        ${sub(CONNECT_COPY.claudeCode)}${mono(p.claudeCode)}
        <p style="margin:4px 0 0;font-size:12px;color:#6b7280;">${e(CONNECT_COPY.claudeCodeThen)}</p>
        ${sub(CONNECT_COPY.claudeAi)}<p style="margin:0 0 6px;">${e(CONNECT_COPY.claudeAiSteps)}</p>${mono(p.deepLink)}
        <p style="margin:14px 0 0;">${link(p.connectPage, "Step-by-step for Cursor, ChatGPT and others")}</p>`
      : `<p style="margin:0 0 8px;">${
          p.kind === "open"
            ? "Your agent connects without signing in:"
            : "Your agent connects with an API key you make in the nest (Connect &gt; API key). Never put a key in email. The address is:"
        }</p>${mono(p.keyUrl)}
        <p style="margin:14px 0 0;">${link(p.connectPage, "Steps for Claude, Cursor, ChatGPT and others")}</p>`;
  const startHtml = w.startLinks
    .map((l, i) => `<div style="padding:8px 0;${i ? "border-top:1px solid #e5e7eb;" : ""}">${link(l.url, inertLine(l.title))}</div>`)
    .join("");
  const html = `<div style="margin:0;padding:24px;background:#f6f8fa;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#111827;">
  <table role="presentation" width="560" cellpadding="0" cellspacing="0" border="0" align="center" style="width:100%;max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e5e7eb;border-radius:12px;">
    <tr><td style="padding:20px 28px 14px;border-bottom:1px solid #f0f0f0;"><div style="font-size:13px;font-weight:600;color:#6b7280;">ContextNest</div></td></tr>
    <tr><td style="padding:22px 28px 0;">
      <h1 style="margin:0;font-size:21px;line-height:1.35;font-weight:700;color:#111827;">${e(sharer)} invited you to ${e(nest)}</h1>
      ${team ? `<div style="margin-top:4px;font-size:14px;color:#6b7280;">Through your team ${e(team)}</div>` : ""}
    </td></tr>
    ${section(`Your access: <span style="display:inline-block;padding:1px 8px;border:1px solid #e5e7eb;border-radius:9999px;background:#f9fafb;color:#111827;font-size:12px;font-weight:600;">${e(roleParts.badge)}</span> <span style="color:#6b7280;">${e(roleParts.allows)}</span>`, 12)}
    ${
      w.note
        ? section(`<div style="background:#f3f4f6;border-left:3px solid #d1d5db;padding:12px 16px;"><div style="font-size:12px;color:#6b7280;padding-bottom:4px;">Note from ${e(sharer)} (${e(w.sharerEmail)})</div><div style="white-space:pre-wrap;color:#111827;">&ldquo;${e(w.note)}&rdquo;</div></div>`)
        : ""
    }
    ${w.summary !== null ? section(`${heading(`${e(name)}'s summary <span style="font-weight:400;color:#6b7280;">AI, from documents you can read</span>`)}<p style="margin:0;font-size:15px;line-height:1.6;color:#111827;">${e(w.summary)}</p>`) : ""}
    ${w.summary !== null && w.startLinks.length ? section(`${heading("Start here")}${startHtml}`) : ""}
    <tr><td style="padding:22px 28px 0;">
      <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
        <td bgcolor="#1e3a8a" style="border-radius:6px;"><a href="${e(w.openUrl)}" target="_blank" style="display:inline-block;padding:10px 18px;font-size:14px;font-weight:600;color:#ffffff;text-decoration:none;">Open the nest</a></td>
      </tr></table>
      <div style="margin-top:8px;font-size:12px;color:#6b7280;">${
        w.openVariant === "earlier"
          ? "Sign in with the details from your earlier sign-in email, or reset your password."
          : "You'll sign in with the details in your sign-in email."
      }</div>
    </td></tr>
    ${askPara ? section(`${heading("Ask the nest by email")}<p style="margin:0;">${e(askPara)}</p>`, 24) : ""}
    ${section(`<div style="border:1px solid #e5e7eb;border-radius:8px;padding:16px 20px;">${heading(e(CONNECT_COPY.title))}${connectHtml}${askHtml}</div>`, 24)}
    ${askPara ? `<tr><td style="padding:20px 28px 0;font-size:12px;color:#9ca3af;">${e(REPLY_MARKER)}</td></tr>` : ""}
    <tr><td style="padding:20px 28px 24px;font-size:12px;line-height:1.6;color:#6b7280;">
      ${e(why)}<br>${link(w.unsubscribeUrl, "Stop emails about this nest")}<br>ContextNest
    </td></tr>
  </table>
</div>`;
  return { subject, text, html };
}
