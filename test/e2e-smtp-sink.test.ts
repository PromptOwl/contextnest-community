import { describe, it, expect, afterEach } from "vitest";
import net from "node:net";
import { startSmtpSink } from "../tests/e2e-server/smtp-sink.mjs";

/** Send lines to the sink one reply at a time; returns every reply. */
function talk(port: number, sends: string[]): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const replies: string[] = [];
    const queue = [...sends];
    const socket = net.connect(port, "127.0.0.1");
    socket.setEncoding("utf8");
    socket.on("error", reject);
    socket.on("data", (chunk: string) => {
      replies.push(chunk.trim());
      const next = queue.shift();
      if (next === undefined) socket.end();
      else socket.write(next);
    });
    socket.on("close", () => resolve(replies));
  });
}

describe("e2e mail sink (accepts every message, delivers none)", () => {
  let server: net.Server | undefined;
  afterEach(() => server?.close());

  const listen = async (onMessage?: (n: number) => void) => {
    server = await startSmtpSink(0, onMessage);
    return (server.address() as net.AddressInfo).port;
  };

  it("accepts a message and counts it", async () => {
    const counts: number[] = [];
    const port = await listen((n) => counts.push(n));
    const replies = await talk(port, [
      "EHLO client\r\n",
      "MAIL FROM:<a@example.com>\r\n",
      "RCPT TO:<b@example.com>\r\n",
      "DATA\r\n",
      "Subject: hello\r\n\r\nA line.\r\n.\r\n",
      "QUIT\r\n",
    ]);
    expect(replies[0]).toMatch(/^220 /);
    expect(replies[1]).toMatch(/^250-.*\r?\n250 /s);
    expect(replies[4]).toMatch(/^354 /);
    expect(replies[5]).toMatch(/^250 .*discarded/);
    expect(replies[6]).toMatch(/^221 /);
    expect(counts).toEqual([1]);
  });

  it("takes several messages on one connection, as a pooled client sends them", async () => {
    const counts: number[] = [];
    const port = await listen((n) => counts.push(n));
    const one = ["MAIL FROM:<a@example.com>\r\n", "RCPT TO:<b@example.com>\r\n", "DATA\r\n", "Body\r\n.\r\n"];
    await talk(port, ["EHLO client\r\n", ...one, "RSET\r\n", ...one, "QUIT\r\n"]);
    expect(counts).toEqual([1, 2]);
  });

  it("does not offer TLS or sign-in, and refuses verbs it doesn't know", async () => {
    const port = await listen();
    const replies = await talk(port, ["EHLO client\r\n", "STARTTLS\r\n", "QUIT\r\n"]);
    expect(replies[1]).not.toMatch(/STARTTLS|AUTH/);
    expect(replies[2]).toMatch(/^502 /);
  });

  // PO-1811: the mail specs read what a person was sent (GET /mail on the launcher).
  describe("PO-1811 recorded mail", () => {
    it("keeps each message's sender, recipients and raw text, dot-unstuffed, and which connection carried it", async () => {
      const port = await listen();
      await talk(port, [
        "EHLO client\r\n",
        "MAIL FROM:<nest@example.com> SIZE=120\r\n",
        "RCPT TO:<one@example.com>\r\n",
        "RCPT TO:<two@example.com>\r\n",
        "DATA\r\n",
        "Subject: hi\r\n\r\n..leading dot\r\nplain\r\n.\r\n",
        "RSET\r\n",
        "MAIL FROM:<nest@example.com>\r\n",
        "RCPT TO:<three@example.com>\r\n",
        "DATA\r\n",
        "Subject: again\r\n\r\nbody\r\n.\r\n",
        "QUIT\r\n",
      ]);
      const sink = server as Awaited<ReturnType<typeof startSmtpSink>>;
      expect(sink.messages.map(({ id, connection, from, to }) => ({ id, connection, from, to }))).toEqual([
        { id: 1, connection: 1, from: "nest@example.com", to: ["one@example.com", "two@example.com"] },
        { id: 2, connection: 1, from: "nest@example.com", to: ["three@example.com"] },
      ]);
      expect(sink.messages[0].data).toBe("Subject: hi\r\n\r\n.leading dot\r\nplain\r\n");
      await talk(port, ["EHLO client\r\n", "MAIL FROM:<a@example.com>\r\n", "RCPT TO:<b@example.com>\r\n", "DATA\r\n", "x\r\n.\r\n", "QUIT\r\n"]);
      expect(sink.messages[2].connection).toBe(2);
      sink.clearMessages();
      expect(sink.messages).toEqual([]);
    });

    it("keeps only the newest messages, up to its limit", async () => {
      server = await startSmtpSink(0, undefined, { limit: 2 });
      const port = (server.address() as net.AddressInfo).port;
      const one = (n: number) => ["MAIL FROM:<a@example.com>\r\n", `RCPT TO:<r${n}@example.com>\r\n`, "DATA\r\n", `m${n}\r\n.\r\n`];
      await talk(port, ["EHLO client\r\n", ...one(1), ...one(2), ...one(3), "QUIT\r\n"]);
      const sink = server as Awaited<ReturnType<typeof startSmtpSink>>;
      expect(sink.messages.map((m) => m.id)).toEqual([2, 3]);
    });
  });
});
