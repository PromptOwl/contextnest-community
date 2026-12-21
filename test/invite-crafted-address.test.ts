/**
 * PO-1811 EX-3: a crafted address never turns one email into a send to an
 * extra address.
 *
 * nodemailer's address parser has had bugs where a quoted ";" or ">" or a
 * nested comment in one address made it send to a second address hidden
 * inside it (9.1.1 fixes some, and still mis-parses the nested comment). The
 * flows that EX-3 names refuse such addresses before nodemailer sees them, by
 * the app's email check (isEmailish, zod's email format). Given a mail sink,
 * when an admin invites, an owner shares the nest, or an owner assigns a
 * steward with a crafted address, the request is refused, nobody is created,
 * and the sink receives nothing.
 *
 * The other ways in (a document or folder grant by email, the team roster
 * import) do not check the format yet: a follow-up the architect found, out of
 * PO-1811's scope.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { AddressInfo } from "node:net";
import { isEmailish as serverIsEmailish } from "../src/config.js";
import { isEmailish as uiIsEmailish } from "../ui/src/lib/utils";
import { setupTestEnv, createTestApp, registerUser, jsonRequest } from "./helpers.js";
import { startSmtpSink } from "../tests/e2e-server/smtp-sink.mjs";

/** Addresses that hide a second recipient from a lax parser. */
const CRAFTED = [
  '"victim@victim.test;evil@attacker.test"@victim.test',
  '"a;b"@victim.test',
  'victim@victim.test;evil@attacker.test',
  '"x>evil@attacker.test"@victim.test',
  '"<evil@attacker.test>"@victim.test',
  'x@victim.test (c (nested) evil@attacker.test)',
  'x@victim.test(c(evil@attacker.test))',
  'Victim <x@victim.test>, evil@attacker.test',
  'x@victim.test\r\nBcc: evil@attacker.test',
];
const ORDINARY = ["user@gmail.com", "first.last+tag@sub.example.co.uk", "a_b-c.d@x-y.io", "  spaced@trim.me  ", "UPPER@Example.COM"];

const ADMIN = "po1811-crafted-admin@example.com";
const ENV_KEYS = ["SMTP_URL", "NOTIFY_EMAIL_FROM", "NOTIFY_EMAIL_TO", "EMAIL_PROVIDER"] as const;

describe("PO-1811 crafted email addresses", () => {
  describe("through the routes that add a person", () => {
    let env: ReturnType<typeof setupTestEnv>;
    let app: any;
    let adminKey: string;
    let sink: Awaited<ReturnType<typeof startSmtpSink>>;
    const saved: Record<string, string | undefined> = {};

    beforeAll(async () => {
      for (const k of ENV_KEYS) saved[k] = process.env[k];
      sink = await startSmtpSink(0);
      process.env.SMTP_URL = `smtp://127.0.0.1:${(sink.address() as AddressInfo).port}`;
      process.env.NOTIFY_EMAIL_FROM = "nest@po1811-crafted.test";
      delete process.env.NOTIFY_EMAIL_TO;
      delete process.env.EMAIL_PROVIDER;
      env = setupTestEnv();
      app = await createTestApp("key", { ownerEmail: ADMIN, superAdmins: [ADMIN] });
      adminKey = (await registerUser(app, ADMIN)).apiKey;
    });

    afterAll(async () => {
      await new Promise<void>((r) => sink.close(() => r()));
      for (const k of ENV_KEYS) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
      }
      await env?.cleanup();
    });

    it('EX-3 an invite, nest share or steward assignment to an address with a quoted ";", a quoted ">" or a nested comment is refused and sends nothing', async () => {
      // Given a nest, a working mail transport, and an empty sink.
      const nest = await jsonRequest(app, "POST", "/nests", { name: "PO-1811 crafted" }, adminKey);
      const nestId = nest.data.nest.id as string;
      const before = await jsonRequest(app, "GET", "/auth/teammates", undefined, adminKey);
      expect(before.status).toBe(200);
      const peopleBefore = (before.data.teammates as Array<{ email: string }>).map((t) => t.email).sort();
      sink.clearMessages();

      // When each crafted address is invited, shared with and made a steward.
      const accepted: string[] = [];
      for (const email of CRAFTED) {
        const attempts: Array<[string, Promise<{ status: number; data: any }>]> = [
          ["invite", jsonRequest(app, "POST", "/auth/invite", { email }, adminKey)],
          ["nest share", jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email, permission: "read" }, adminKey)],
          ["steward", jsonRequest(app, "POST", `/nests/${nestId}/stewards`, { scope: "nest", email, role: "reviewer" }, adminKey)],
        ];
        for (const [route, pending] of attempts) {
          const { status, data } = await pending;
          // Then each is refused as invalid input.
          if (status !== 400) accepted.push(`${route} ${JSON.stringify(email)} → ${status} ${JSON.stringify(data).slice(0, 120)}`);
        }
      }
      expect(accepted, "crafted addresses that were not refused with 400").toEqual([]);

      // And nothing was sent, to anyone.
      await new Promise((r) => setTimeout(r, 500));
      expect(sink.messages.map((m) => m.to)).toEqual([]);
      // And nobody was created or added.
      const after = await jsonRequest(app, "GET", "/auth/teammates", undefined, adminKey);
      expect((after.data.teammates as Array<{ email: string }>).map((t) => t.email).sort()).toEqual(peopleBefore);
      const collaborators = await jsonRequest(app, "GET", `/nests/${nestId}/collaborators`, undefined, adminKey);
      expect(JSON.stringify(collaborators.data)).not.toMatch(/attacker\.test|victim\.test/);
      const stewards = await jsonRequest(app, "GET", `/nests/${nestId}/stewards`, undefined, adminKey);
      expect(stewards.data.stewards).toEqual([]);
    });
  });

  it("EX-3 isEmailish (server and UI copies) rejects the crafted shapes and accepts ordinary addresses", () => {
    // Given both copies of the check. When each crafted and ordinary address is checked.
    for (const [copy, isEmailish] of [
      ["server", serverIsEmailish],
      ["UI", uiIsEmailish],
    ] as const) {
      // Then every crafted shape is rejected,
      expect(CRAFTED.filter((e) => isEmailish(e)), `${copy}: crafted addresses accepted`).toEqual([]);
      // and every ordinary address is accepted.
      expect(ORDINARY.filter((e) => !isEmailish(e)), `${copy}: ordinary addresses rejected`).toEqual([]);
    }
  });
});
