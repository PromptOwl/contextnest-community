/**
 * Raw HTTP requests: send a request line exactly as written.
 *
 * Browsers and Playwright's request context normalize a URL before sending
 * it ("/a/%2e%2e/b" becomes "/b"), so a path-traversal probe through them
 * never reaches the server as the attacker writes it. This helper writes the
 * request target byte for byte on a socket. Used by the PO-1811 static-serving
 * spec (tests/features/self-host-security/static_serving.spec.js); the unit-level twin is
 * test/self-host-static-serving.test.ts.
 */

import net from 'node:net';
import tls from 'node:tls';

/**
 * GET `target` (sent as is) from the server at `baseURL`.
 * @param {string} baseURL - e.g. http://localhost:3838 or a deployed https URL
 * @param {string} target - the request target, e.g. "/assets/%2e%2e/x"
 * @param {Record<string, string>} [headers]
 * @returns {Promise<{status: number, headers: Record<string, string>, body: string}>}
 */
export function rawGet(baseURL, target, headers = {}) {
  const url = new URL(baseURL);
  const secure = url.protocol === 'https:';
  const port = Number(url.port || (secure ? 443 : 80));
  const host = url.hostname === 'localhost' ? '127.0.0.1' : url.hostname;
  const lines = [`GET ${target} HTTP/1.1`, `Host: ${url.host}`, 'Connection: close'];
  for (const [k, v] of Object.entries(headers)) lines.push(`${k}: ${v}`);
  return new Promise((resolve, reject) => {
    const request = `${lines.join('\r\n')}\r\n\r\n`;
    const socket = secure
      ? tls.connect({ host, port, servername: url.hostname }, () => socket.write(request, 'latin1'))
      : net.connect({ host, port }, () => socket.write(request, 'latin1'));
    const chunks = [];
    socket.setTimeout(30_000, () => socket.destroy(new Error(`no answer to GET ${target} within 30 s`)));
    socket.on('data', (c) => chunks.push(c));
    socket.on('error', reject);
    socket.on('close', () => {
      const raw = Buffer.concat(chunks).toString('latin1');
      const at = raw.indexOf('\r\n\r\n');
      const head = at === -1 ? raw : raw.slice(0, at);
      const [statusLine, ...headerLines] = head.split('\r\n');
      const status = Number(/^HTTP\/1\.[01] (\d{3})/.exec(statusLine ?? '')?.[1] ?? 0);
      const parsed = {};
      for (const line of headerLines) {
        const colon = line.indexOf(':');
        if (colon > 0) parsed[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim();
      }
      let body = at === -1 ? '' : raw.slice(at + 4);
      if (/chunked/i.test(parsed['transfer-encoding'] ?? '')) body = unchunk(body);
      resolve({ status, headers: parsed, body: Buffer.from(body, 'latin1').toString('utf8') });
    });
  });
}

/** Decode a chunked body. */
function unchunk(body) {
  let out = '';
  let rest = body;
  for (;;) {
    const eol = rest.indexOf('\r\n');
    if (eol === -1) break;
    const size = parseInt(rest.slice(0, eol), 16);
    if (!Number.isFinite(size) || size === 0) break;
    out += rest.slice(eol + 2, eol + 2 + size);
    rest = rest.slice(eol + 2 + size + 2);
  }
  return out;
}
