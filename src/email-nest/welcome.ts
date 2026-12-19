/**
 * The welcome email (PRD §7.1, §7.2), rollup-1 form: no reply address, so no
 * "ASK THE NEST BY EMAIL" paragraph and no marker line. Pure: every value
 * comes in already read and access-checked (src/email-nest/share.ts), and the
 * untrusted parts (the note, the sharer's name, the summary) already made
 * inert. Owner-written text (nest name, team name, document titles) is made
 * inert here, in the body; the subject keeps the plain one-line name. The text and HTML parts carry the same summary, links, connect
 * lines and unsubscribe URL (EX-21). 560 px, table layout, inline styles,
 * like the other emails (src/notify/email-render.ts).
 */
import { escapeHtml } from "../notify/email-render.js";
import { inertLine } from "../hootie/inert.js";
import { connectLines, connectParts, type ConnectOptions } from "../shared/connect-copy.js";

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
}

const ROLE_LINE: Record<string, string> = {
  read: "Viewer (read only)",
  write: "Editor (read and edit)",
  admin: "Admin (read, edit and manage people)",
};

const one = (s: string) => s.replace(/[\r\n]+/g, " ").trim();

/** Prose wrapped at 72 columns (PRD §7 line rule); a URL is never in prose. */
export function wrap72(s: string): string[] {
  const out: string[] = [];
  let line = "";
  for (const word of s.split(/ +/)) {
    if (line && line.length + 1 + word.length > 72) {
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
  const role = ROLE_LINE[w.permission] ?? ROLE_LINE.read;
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
  t.push(openLabel, `  ${w.openUrl}`, "", "CONNECT YOUR AGENT", ...connectLines(w.connect), "");
  t.push(why, "Stop emails about this nest:", `  ${w.unsubscribeUrl}`, "ContextNest");
  const text = t.join("\n");

  // ── HTML ──
  const e = escapeHtml;
  const mono = (s: string) =>
    `<div style="font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;line-height:1.5;color:#111827;background:#f3f4f6;border-radius:6px;padding:8px 10px;word-break:break-all;">${e(s)}</div>`;
  const link = (url: string, label: string) => `<a href="${e(url)}" target="_blank" style="color:#2563eb;word-break:break-all;">${e(label)}</a>`;
  const section = (body: string, top = 20) => `<tr><td style="padding:${top}px 28px 0;font-size:14px;line-height:1.6;color:#374151;">${body}</td></tr>`;
  const label = (s: string) => `<div style="font-size:11px;font-weight:700;color:#6b7280;letter-spacing:0.06em;text-transform:uppercase;padding-bottom:6px;">${s}</div>`;
  const p = connectParts(w.connect);
  const askHtml = p.ask.length ? `<p style="margin:12px 0 0;">${e(p.ask.join(" "))}</p>` : "";
  const connectHtml =
    p.kind === "oauth"
      ? `<p style="margin:0 0 8px;">One address connects your agent to this nest. You sign in as yourself; there is no key or password in this email.</p>
        <p style="margin:12px 0 4px;"><strong>Claude Code</strong></p>${mono(p.claudeCode)}
        <p style="margin:4px 0 0;font-size:13px;">Then run /mcp and choose Authenticate.</p>
        <p style="margin:12px 0 4px;"><strong>claude.ai and Claude Desktop</strong>: Customize &gt; Connectors &gt; Add custom connector, paste this address, click Add, then Connect, and sign in:</p>${mono(p.deepLink)}
        <p style="margin:12px 0 0;">${link(p.connectPage, "Step-by-step for Cursor, ChatGPT and others")}<br><span style="font-size:12px;color:#6b7280;word-break:break-all;">${e(p.connectPage)}</span></p>`
      : `<p style="margin:0 0 8px;">${
          p.kind === "open"
            ? "Your agent connects without signing in:"
            : "Your agent connects with an API key you make in the nest (Connect &gt; API key). Never put a key in email. The address is:"
        }</p>${mono(p.keyUrl)}
        <p style="margin:12px 0 0;">${link(p.connectPage, "Steps for Claude, Cursor, ChatGPT and others")}<br><span style="font-size:12px;color:#6b7280;word-break:break-all;">${e(p.connectPage)}</span></p>`;
  const html = `<div style="margin:0;padding:24px;background:#f6f8fa;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#111827;">
  <table role="presentation" width="560" cellpadding="0" cellspacing="0" border="0" align="center" style="width:100%;max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e5e7eb;border-radius:12px;">
    <tr><td style="padding:22px 28px 0;"><div style="font-size:12px;font-weight:700;color:#6b7280;letter-spacing:0.06em;text-transform:uppercase;">ContextNest</div></td></tr>
    <tr><td style="padding:10px 28px 0;">
      <h1 style="margin:0;font-size:20px;line-height:1.35;font-weight:700;color:#111827;">${e(sharer)} invited you to ${e(nest)}</h1>
      ${team ? `<div style="margin-top:4px;font-size:14px;color:#6b7280;">Through your team ${e(team)}</div>` : ""}
    </td></tr>
    ${section(`Your access: <span style="display:inline-block;padding:2px 9px;border-radius:9999px;background:#f3f4f6;color:#111827;font-size:12px;font-weight:600;">${e(role)}</span>`, 14)}
    ${w.note ? section(`<div style="background:#f3f4f6;border-radius:8px;padding:12px 14px;">${label(`Note from ${e(sharer)} (${e(w.sharerEmail)})`)}<div style="white-space:pre-wrap;">${e(w.note)}</div></div>`) : ""}
    ${w.summary !== null ? section(`${label(`${e(name)}'s summary <span style="font-weight:400;text-transform:none;letter-spacing:0;">AI, from documents you can read</span>`)}<p style="margin:0;">${e(w.summary)}</p>`) : ""}
    ${
      w.summary !== null && w.startLinks.length
        ? section(`${label("Start here")}<ul style="margin:0;padding-left:18px;">${w.startLinks.map((l) => `<li style="margin:0 0 4px;">${link(l.url, inertLine(l.title))}<br><span style="font-size:12px;color:#6b7280;word-break:break-all;">${e(l.url)}</span></li>`).join("")}</ul>`)
        : ""
    }
    <tr><td style="padding:22px 28px 0;">
      <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
        <td bgcolor="#111827" style="border-radius:6px;"><a href="${e(w.openUrl)}" target="_blank" style="display:inline-block;padding:10px 20px;font-size:14px;font-weight:600;color:#ffffff;text-decoration:none;">Open the nest</a></td>
      </tr></table>
      <div style="margin-top:6px;font-size:12px;color:#6b7280;">${
        w.openVariant === "earlier"
          ? "Sign in with the details from your earlier sign-in email, or reset your password."
          : "You'll sign in with the details in your sign-in email."
      }<br><span style="word-break:break-all;">${e(w.openUrl)}</span></div>
    </td></tr>
    ${section(`${label("Connect your agent")}${connectHtml}${askHtml}`, 24)}
    <tr><td style="padding:24px 28px 24px;font-size:12px;line-height:1.6;color:#6b7280;border-top:1px solid #f0f0f0;">
      ${e(why)}<br>${link(w.unsubscribeUrl, "Stop emails about this nest")}<br><span style="word-break:break-all;">${e(w.unsubscribeUrl)}</span><br>ContextNest
    </td></tr>
  </table>
</div>`;
  return { subject, text, html };
}
