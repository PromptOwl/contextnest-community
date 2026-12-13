// @ts-check

/**
 * A mail server that accepts every message and delivers none.
 *
 * The server under test only writes its message log, and only shows the
 * mail-dependent parts of the UI, when it has somewhere to send mail. This
 * gives it somewhere, on 127.0.0.1, so no message ever leaves the machine.
 * It speaks just enough SMTP for the server's mail client: no TLS, no auth.
 *
 * It keeps the last messages in memory (the envelope and the raw message), so
 * a test can read what a person would have received: the launcher serves them
 * on GET /mail (start.mjs), and vitest reads `server.messages` directly. The
 * buffer is bounded, so a long run never grows it past `limit` messages.
 */

import net from 'node:net';

/**
 * One accepted message.
 * @typedef {object} SinkMessage
 * @property {number} id        1, 2, 3 … in the order accepted
 * @property {number} connection which SMTP connection carried it (1, 2, 3 …)
 * @property {string} from      MAIL FROM address
 * @property {string[]} to      RCPT TO addresses, in the order given
 * @property {string} data      the raw message (headers and body), dot-unstuffed
 * @property {string} receivedAt ISO time
 */

/**
 * @typedef {net.Server & { messages: SinkMessage[], clearMessages: () => void }} SmtpSink
 */

/** `MAIL FROM:<a@b> SIZE=1` → `a@b`. */
function addressOf(line) {
  const m = /<([^>]*)>/.exec(line);
  return (m ? m[1] : line.slice(line.indexOf(':') + 1)).trim();
}

/**
 * @param {number} port
 * @param {(count: number, message: SinkMessage) => void} [onMessage] called after each accepted message
 * @param {{ limit?: number }} [options] how many messages to keep (default 500)
 * @returns {Promise<SmtpSink>}
 */
export function startSmtpSink(port, onMessage, options = {}) {
  const limit = options.limit ?? 500;
  let accepted = 0;
  let connections = 0;
  /** @type {SinkMessage[]} */
  const messages = [];
  const server = /** @type {SmtpSink} */ (
    net.createServer((socket) => {
      const connection = ++connections;
      let inData = false;
      let buffer = '';
      let from = '';
      /** @type {string[]} */
      let to = [];
      socket.setEncoding('utf8');
      socket.on('error', () => {});
      socket.write('220 e2e-sink ESMTP\r\n');

      socket.on('data', (chunk) => {
        buffer += chunk;
        for (;;) {
          if (inData) {
            // The message ends at a line holding a single dot.
            const end = buffer.startsWith('.\r\n') ? 0 : buffer.indexOf('\r\n.\r\n');
            if (end === -1) return;
            const raw = end === 0 ? '' : buffer.slice(0, end + 2);
            buffer = buffer.slice(end === 0 ? 3 : end + 5);
            inData = false;
            accepted += 1;
            /** @type {SinkMessage} */
            const message = {
              id: accepted,
              connection,
              from,
              to,
              // Undo SMTP dot-stuffing: a line that starts with ".." was a line starting with ".".
              data: raw.replace(/(^|\r\n)\.\./g, '$1.'),
              receivedAt: new Date().toISOString(),
            };
            messages.push(message);
            if (messages.length > limit) messages.splice(0, messages.length - limit);
            from = '';
            to = [];
            onMessage?.(accepted, message);
            socket.write('250 2.0.0 accepted and discarded\r\n');
            continue;
          }
          const eol = buffer.indexOf('\r\n');
          if (eol === -1) return;
          const line = buffer.slice(0, eol);
          buffer = buffer.slice(eol + 2);
          const verb = line.slice(0, 4).toUpperCase();
          if (verb === 'EHLO') socket.write('250-e2e-sink\r\n250-8BITMIME\r\n250 SIZE 52428800\r\n');
          else if (verb === 'HELO') socket.write('250 e2e-sink\r\n');
          else if (verb === 'DATA') {
            inData = true;
            socket.write('354 end with <CRLF>.<CRLF>\r\n');
          } else if (verb === 'QUIT') {
            socket.end('221 2.0.0 bye\r\n');
            return;
          } else if (verb === 'MAIL') {
            from = addressOf(line);
            to = [];
            socket.write('250 2.0.0 ok\r\n');
          } else if (verb === 'RCPT') {
            to.push(addressOf(line));
            socket.write('250 2.0.0 ok\r\n');
          } else if (verb === 'RSET') {
            from = '';
            to = [];
            socket.write('250 2.0.0 ok\r\n');
          } else if (verb === 'NOOP') socket.write('250 2.0.0 ok\r\n');
          else socket.write('502 5.5.1 not supported\r\n');
        }
      });
    })
  );
  server.messages = messages;
  server.clearMessages = () => {
    messages.length = 0;
  };
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve(server));
  });
}
