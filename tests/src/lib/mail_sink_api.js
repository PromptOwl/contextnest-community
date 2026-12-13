/**
 * Mail sink helpers: read the mail the server under test sent, as the person
 * it was sent to would read it.
 *
 * The e2e launcher (tests/e2e-server/start.mjs) points the server's SMTP at a
 * sink on 127.0.0.1 that delivers nothing and keeps the last messages; it
 * serves them on GET http://127.0.0.1:<E2E_LICENSE_PORT>/mail. These helpers
 * fetch them, decode the MIME (quoted-printable, base64, RFC 2047 subjects,
 * multipart), and pull out the links a person would click.
 *
 * Where the launcher runs (the PR build, `npm run regression:local`) the sink
 * is part of the server under test, so a spec that needs it fails when it is
 * missing. Against a deployed server (nest-dev) there is no launcher and no
 * way to read its mail, so `mailSinkStatus()` says so and the spec skips.
 *
 * Also imported by vitest (test/email-delivery-real-smtp.test.ts) for the
 * decoding, so both layers read a message the same way.
 */

import { readSettings } from '../../e2e-server/lib.mjs';

// ── MIME decoding ─────────────────────────────────────────────────────────────

/** RFC 2047 encoded words (`=?UTF-8?B?…?=`, `=?UTF-8?Q?…?=`) → text. */
export function decodeWords(value) {
  return value
    .replace(/\?=\s+=\?/g, '?==?') // whitespace between adjacent encoded words is not text
    .replace(/=\?([^?]+)\?([bBqQ])\?([^?]*)\?=/g, (_m, charset, enc, text) => {
      const bytes =
        enc.toUpperCase() === 'B'
          ? Buffer.from(text, 'base64')
          : Buffer.from(text.replace(/_/g, ' ').replace(/=([0-9A-Fa-f]{2})/g, (_x, h) => String.fromCharCode(parseInt(h, 16))), 'latin1');
      return new TextDecoder(charset.toLowerCase() === 'us-ascii' ? 'utf-8' : charset).decode(bytes);
    });
}

/** Quoted-printable → bytes. */
function fromQuotedPrintable(body) {
  const joined = body.replace(/=\r?\n/g, '');
  const bytes = [];
  for (let i = 0; i < joined.length; i++) {
    const c = joined[i];
    if (c === '=' && /^[0-9A-Fa-f]{2}$/.test(joined.slice(i + 1, i + 3))) {
      bytes.push(parseInt(joined.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      bytes.push(...Buffer.from(c, 'utf8'));
    }
  }
  return Buffer.from(bytes);
}

/** Split raw text into unfolded headers (lower-cased names) and the body. */
function splitHeaders(raw) {
  const at = raw.search(/\r?\n\r?\n/);
  const head = at === -1 ? raw : raw.slice(0, at);
  const body = at === -1 ? '' : raw.slice(at).replace(/^\r?\n\r?\n/, '');
  const headers = {};
  for (const line of head.replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/)) {
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    const name = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    headers[name] = headers[name] ? `${headers[name]}, ${value}` : value;
  }
  return { headers, body };
}

/** A header parameter, e.g. boundary or charset. */
function param(header, name) {
  const m = new RegExp(`${name}\\s*=\\s*(?:"([^"]*)"|([^;\\s]+))`, 'i').exec(header || '');
  return m ? (m[1] ?? m[2]) : null;
}

/** Walk the MIME tree; collect decoded text/plain and text/html parts. */
function collectParts(raw, out) {
  const { headers, body } = splitHeaders(raw);
  const type = (headers['content-type'] || 'text/plain').toLowerCase();
  if (type.startsWith('multipart/')) {
    const boundary = param(headers['content-type'], 'boundary');
    if (!boundary) return;
    const pieces = body.split(new RegExp(`\\r?\\n?--${boundary.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:--)?\\r?\\n?`));
    for (const piece of pieces) if (piece.trim()) collectParts(piece, out);
    return;
  }
  const encoding = (headers['content-transfer-encoding'] || '7bit').toLowerCase();
  const bytes =
    encoding === 'base64'
      ? Buffer.from(body.replace(/\s+/g, ''), 'base64')
      : encoding === 'quoted-printable'
        ? fromQuotedPrintable(body)
        : Buffer.from(body, 'utf8');
  const charset = param(headers['content-type'], 'charset') || 'utf-8';
  const text = new TextDecoder(charset.toLowerCase() === 'us-ascii' ? 'utf-8' : charset).decode(bytes);
  if (type.startsWith('text/html')) out.html.push(text);
  else if (type.startsWith('text/plain')) out.text.push(text);
}

/**
 * One raw message → what its reader sees.
 * @param {{ from?: string, to?: string[], data: string }} message a sink message
 */
export function readMessage(message) {
  const { headers } = splitHeaders(message.data);
  const parts = { text: [], html: [] };
  collectParts(message.data, parts);
  const text = parts.text.join('\n');
  const html = parts.html.join('\n');
  return {
    envelopeFrom: message.from ?? null,
    envelopeTo: message.to ?? [],
    headers,
    subject: decodeWords(headers.subject || ''),
    from: decodeWords(headers.from || ''),
    to: decodeWords(headers.to || ''),
    text,
    html,
    links: linksIn(text, html),
  };
}

/** Every http(s) link in the text and every href in the HTML, de-duplicated, in order. */
export function linksIn(text, html) {
  const found = [];
  for (const m of (text || '').matchAll(/https?:\/\/[^\s<>"')]+/g)) found.push(m[0]);
  for (const m of (html || '').matchAll(/href="([^"]+)"/g)) found.push(m[1].replace(/&amp;/g, '&'));
  return [...new Set(found)];
}

// ── The launcher's sink ───────────────────────────────────────────────────────

/** The launcher's address, or null when its settings can't be read. */
function launcherUrl(env = process.env) {
  try {
    return readSettings(env).licenseUrl;
  } catch {
    return null;
  }
}

/**
 * Is the mail sink of the server under test readable here?
 * `{ present: true }` where the launcher runs; `{ present: false, reason }`
 * against a deployed server. Throws when the launcher runs but serves no
 * mail: then the sink the server under test sends to is missing.
 */
export async function mailSinkStatus(env = process.env) {
  const base = launcherUrl(env);
  if (!base) return { present: false, reason: 'no e2e launcher settings (TEST_ACCOUNT1_*)' };
  let ready;
  try {
    ready = await fetch(`${base}/ready`);
  } catch {
    return { present: false, reason: `no e2e launcher at ${base}: the server under test is not this checkout's build` };
  }
  if (ready.status !== 200) return { present: false, reason: `the e2e launcher at ${base} is not ready (${ready.status})` };
  const mail = await fetch(`${base}/mail`);
  if (mail.status !== 200) throw new Error(`the e2e launcher at ${base} runs but serves no mail (GET /mail answered ${mail.status})`);
  return { present: true, base };
}

/** Every message the sink holds for `address` (any envelope recipient), oldest first, read. */
export async function messagesTo(address, env = process.env) {
  const base = launcherUrl(env);
  const res = await fetch(`${base}/mail?to=${encodeURIComponent(address)}`);
  if (res.status !== 200) throw new Error(`GET /mail answered ${res.status}`);
  const { messages } = await res.json();
  return messages.map((m) => ({ id: m.id, ...readMessage(m) }));
}
