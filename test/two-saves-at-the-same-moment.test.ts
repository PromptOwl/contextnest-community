/**
 * Two people write to one document at the same moment, and both name the
 * version they read. One of them is accepted and the other gets a 409: nobody's
 * words are replaced or thrown away unseen. The routes that take a base
 * version: PATCH, discard, revert and approve-with-edits.
 *
 * Runs on SQLite, and on Postgres too when TEST_DATABASE_URL points at one (the
 * CI "Unit tests (Postgres)" job finds this file by that name).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit, settleSeals } from "./helpers.js";

const PG_URL = process.env.TEST_DATABASE_URL;

/** Milliseconds between the two requests of a pair, each tried ROUNDS times. */
const GAPS = [0, 1, 2, 5, 10, 15, 20, 30, 45, 60];
const ROUNDS = 3;

type User = { apiKey: string; userId: string; email: string };
type Answer = { status: number; data: any };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

for (const db of ["sqlite", "postgres"] as const) {
  (db === "postgres" && !PG_URL ? describe.skip : describe)(`two writes at the same moment (${db})`, () => {
    let env: ReturnType<typeof setupTestEnv>;
    let app: any;
    let owner: User;
    let ana: User;
    let ben: User;
    /** An open nest, and one where a reviewer publishes. */
    const nests = { open: "", reviewed: "" };
    let count = 0;

    async function call(who: User, method: string, path: string, body?: unknown, base?: number | string): Promise<Answer> {
      const res = await app.request(path, {
        method,
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${who.apiKey}`,
          ...(base === undefined ? {} : { "X-Base-Version": String(base) }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: res.status, data: await res.json() };
    }
    const at = (nest: string, id: string, action = "") => `/nests/${nest}/nodes/${id}${action}`;
    const read = async (nest: string, id: string, who = ana) => {
      const r = await call(who, "GET", at(nest, id));
      return r.status === 200 ? { version: r.data.node.version as number, text: String(r.data.node.content) } : null;
    };
    const save = (who: User, nest: string, id: string, content: string, base?: number) =>
      call(who, "PATCH", at(nest, id), { content }, base);
    const discard = (who: User, nest: string, id: string, base?: number | string) =>
      call(who, "POST", at(nest, id, "/discard"), undefined, base);

    /** A document everyone can read, published at version 1. */
    async function published(nest: string): Promise<{ id: string; version: number }> {
      const r = await call(owner, "POST", `/nests/${nest}/nodes`, { title: `Doc ${++count}`, content: "first text" });
      expect(r.status, JSON.stringify(r.data)).toBe(201);
      const id = r.data.node.id as string;
      if (r.data.node.status !== "published") {
        expect((await call(owner, "POST", at(nest, id, "/submit-review"), {})).status).toBe(201);
        expect((await call(owner, "POST", at(nest, id, "/approve"), { override: true })).status).toBe(200);
      }
      return { id, version: (await read(nest, id))!.version };
    }
    /** The same, with Ana's unreviewed draft on top. */
    async function withDraft(): Promise<{ id: string; sealed: number; version: number }> {
      const doc = await published(nests.reviewed);
      const r = await save(ana, nests.reviewed, doc.id, "Ana's draft", doc.version);
      expect(r.status, JSON.stringify(r.data)).toBe(200);
      expect(r.data.node.status).toBe("draft");
      return { id: doc.id, sealed: doc.version, version: r.data.version };
    }

    /** Every gap, ROUNDS times; `pair` starts both requests and checks the end. */
    async function everyGap(pair: (gap: number) => Promise<void>) {
      for (const gap of GAPS) for (let i = 0; i < ROUNDS; i++) await pair(gap);
    }
    async function together(gap: number, first: () => Promise<Answer>, second: () => Promise<Answer>) {
      const a = first();
      if (gap) await sleep(gap);
      return Promise.all([a, second()]);
    }
    /**
     * Both requests are past their checks and wait for the document's lock
     * before either writes: the narrowest moment, every time.
     */
    async function bothWaiting(nest: string, id: string, first: () => Promise<Answer>, second: () => Promise<Answer>) {
      const { withNodeWriteLock } = await import("../src/shared/node-write-lock.js");
      const { nodeWriteKey } = await import("../src/shared/node-write-lock.js");
      let release!: () => void;
      const held = withNodeWriteLock(nodeWriteKey(nest, id), () => new Promise<void>((r) => (release = r)));
      const a = first();
      await sleep(250);
      const b = second();
      await sleep(250);
      release();
      await held;
      return Promise.all([a, b]);
    }

    beforeAll(async () => {
      if (db === "postgres") process.env.TEST_SUITE_PG_URL = PG_URL;
      env = setupTestEnv();
      app = await createTestApp("key", { superAdmins: ["owner@example.com"] });
      owner = await registerUser(app, "owner@example.com", "Owner");
      ana = await registerUser(app, "ana@example.com", "Ana");
      await resetAuthRateLimit();
      ben = await registerUser(app, "ben@example.com", "Ben");
      for (const kind of ["open", "reviewed"] as const) {
        const nest = (await call(owner, "POST", "/nests", { name: `Nest ${kind}` })).data.nest.id as string;
        nests[kind] = nest;
        const reviewed = kind === "reviewed";
        const set = await call(owner, "PATCH", `/nests/${nest}/settings`, { stewardship_enabled: reviewed });
        expect(set.status, JSON.stringify(set.data)).toBe(200);
        for (const u of [ana, ben]) {
          const r = await jsonRequest(app, "POST", `/nests/${nest}/collaborators`, { email: u.email, permission: "write" }, owner.apiKey);
          expect(r.status, JSON.stringify(r.data)).toBe(201);
        }
      }
      const { getDb } = await import("../src/db/client.js");
      expect(getDb().dialect).toBe(db);
    }, 120_000);

    afterAll(async () => {
      await settleSeals();
      await env?.cleanup();
      delete process.env.TEST_SUITE_PG_URL;
    });

    describe("PATCH with X-Base-Version", () => {
      for (const kind of ["open", "reviewed"] as const) {
        /** One accepted, one 409, and the document holds the accepted text. */
        async function oneWins(id: string, base: number, a: Answer, b: Answer, label: string) {
          expect([a.status, b.status].sort(), label).toEqual([200, 409]);
          const [won, lost, words, theirs] = a.status === 200 ? [a, b, "Ana's words", "Ben's words"] : [b, a, "Ben's words", "Ana's words"];
          expect(lost.data, label).toMatchObject({
            error: "Version conflict",
            your_version: base,
            current_version: won.data.version,
            rejected_content: theirs,
          });
          const now = await read(nests[kind], id);
          expect(now, label).toEqual({ version: won.data.version, text: expect.stringContaining(words) });
          expect(won.data.version, label).toBe(base + 1);
        }

        it(`${kind} nest: of two saves 0 to 60 ms apart exactly one is accepted, and its text stays`, async () => {
          await everyGap(async (gap) => {
            const { id, version } = await published(nests[kind]);
            const [a, b] = await together(
              gap,
              () => save(ana, nests[kind], id, "Ana's words", version),
              () => save(ben, nests[kind], id, "Ben's words", version),
            );
            await oneWins(id, version, a, b, `${gap} ms`);
          });
        }, 120_000);

        it(`${kind} nest: the same when both wait for the document`, async () => {
          const { id, version } = await published(nests[kind]);
          const [a, b] = await bothWaiting(
            nests[kind],
            id,
            () => save(ana, nests[kind], id, "Ana's words", version),
            () => save(ben, nests[kind], id, "Ben's words", version),
          );
          await oneWins(id, version, a, b, "both waiting");
        });

        it(`${kind} nest: without the header both are accepted and the later one stands`, async () => {
          const { id } = await published(nests[kind]);
          const [a, b] = await bothWaiting(
            nests[kind],
            id,
            () => save(ana, nests[kind], id, "Ana's words"),
            () => save(ben, nests[kind], id, "Ben's words"),
          );
          expect([a.status, b.status]).toEqual([200, 200]);
          expect((await read(nests[kind], id))!.text).toContain("Ben's words");
        });
      }
    });

    describe("POST …/discard with X-Base-Version", () => {
      it("an edit made just before the discard stays, and the discard gets the 409", async () => {
        const nest = nests.reviewed;
        const { id, version } = await withDraft();
        const edit = await save(ben, nest, id, "Ana's draft and Ben's line", version);
        expect(edit.status).toBe(200);

        const r = await discard(ana, nest, id, version);
        expect(r.status, JSON.stringify(r.data)).toBe(409);
        expect(r.data).toMatchObject({
          error: "Version conflict",
          your_version: version,
          current_version: edit.data.version,
          updated_by: ben.email,
        });
        expect(await read(nest, id, ben)).toEqual({ version: edit.data.version, text: expect.stringContaining("Ben's line") });
      });

      it("a document that was never published is not deleted under a colleague's edit", async () => {
        const nest = nests.reviewed;
        const made = await call(ana, "POST", `/nests/${nest}/nodes`, { title: `New ${++count}`, content: "Ana's start" });
        expect(made.data.node.status).toBe("draft");
        const id = made.data.node.id as string;
        const { version } = (await read(nest, id))!;
        const edit = await save(ben, nest, id, "Ana's start and Ben's line", version);
        expect(edit.status, JSON.stringify(edit.data)).toBe(200);

        expect((await discard(ana, nest, id, version)).status).toBe(409);
        expect((await read(nest, id, ben))?.text).toContain("Ben's line");
      });

      it("of an edit and a discard 0 to 60 ms apart exactly one is accepted", async () => {
        const nest = nests.reviewed;
        await everyGap(async (gap) => {
          const { id, sealed, version } = await withDraft();
          const [edit, drop] = await together(
            gap,
            () => save(ben, nest, id, "Ben's words", version),
            () => discard(ana, nest, id, version),
          );
          expect([edit.status, drop.status].sort(), `${gap} ms`).toEqual([200, 409]);
          const now = await read(nest, id, ben);
          if (edit.status === 200) expect(now?.text, `${gap} ms`).toContain("Ben's words");
          else expect(now, `${gap} ms`).toEqual({ version: sealed, text: expect.stringContaining("first text") });
        });
      }, 120_000);

      it("the same when both wait for the document", async () => {
        const nest = nests.reviewed;
        const { id, version } = await withDraft();
        const [edit, drop] = await bothWaiting(
          nest,
          id,
          () => save(ben, nest, id, "Ben's words", version),
          () => discard(ana, nest, id, version),
        );
        expect([edit.status, drop.status].sort()).toEqual([200, 409]);
        const now = await read(nest, id, ben);
        expect(now?.text).toContain(edit.status === 200 ? "Ben's words" : "first text");
      });

      it("discards when the draft is still that version", async () => {
        const { id, sealed, version } = await withDraft();
        const r = await discard(ana, nests.reviewed, id, version);
        expect(r).toEqual({ status: 200, data: { ok: true, deleted: false, version: sealed } });
        expect((await read(nests.reviewed, id))!.text).toContain("first text");
      });

      it("without the header it discards what is there, as before", async () => {
        const { id, sealed, version } = await withDraft();
        expect((await save(ben, nests.reviewed, id, "Ben's words", version)).status).toBe(200);
        const r = await discard(ana, nests.reviewed, id);
        expect(r).toEqual({ status: 200, data: { ok: true, deleted: false, version: sealed } });
      });

      it("a header that is not a whole number is a 400, and nothing is discarded", async () => {
        const { id, version } = await withDraft();
        expect((await discard(ana, nests.reviewed, id, "abc")).status).toBe(400);
        expect(await read(nests.reviewed, id)).toEqual({ version, text: expect.stringContaining("Ana's draft") });
      });
    });

    describe("POST …/revert with X-Base-Version", () => {
      const revert = (who: User, nest: string, id: string, targetVersion: number, base?: number) =>
        call(who, "POST", at(nest, id, "/revert"), { targetVersion }, base);

      it("an edit made just before the restore stays, and the restore gets the 409", async () => {
        const { id, sealed, version } = await withDraft();
        const edit = await save(ben, nests.reviewed, id, "Ben's words", version);
        const r = await revert(ana, nests.reviewed, id, sealed, version);
        expect(r.status, JSON.stringify(r.data)).toBe(409);
        expect(r.data).toMatchObject({ error: "Version conflict", your_version: version, current_version: edit.data.version });
        expect((await read(nests.reviewed, id, ben))?.text).toContain("Ben's words");
      });

      it("restores when the document is still that version, and without the header as before", async () => {
        const one = await withDraft();
        expect((await revert(ana, nests.reviewed, one.id, one.sealed, one.version)).status).toBe(200);
        const two = await withDraft();
        expect((await save(ben, nests.reviewed, two.id, "Ben's words", two.version)).status).toBe(200);
        expect((await revert(ana, nests.reviewed, two.id, two.sealed)).status).toBe(200);
        for (const { id } of [one, two]) expect((await read(nests.reviewed, id))?.text).toContain("first text");
      });
    });

    describe("an archived document, which a writer can't open", () => {
      for (const [action, body] of [["discard", undefined], ["revert", { targetVersion: 1 }]] as const) {
        for (const kind of ["open", "reviewed"] as const) {
          it(`${kind} nest: ${action} says it is archived, whatever version is named, and never who changed it or its version`, async () => {
            const nest = nests[kind];
            const { id, version } = await published(nest);
            expect((await call(owner, "POST", at(nest, id, "/archive"), {})).status).toBe(200);
            expect((await call(ana, "GET", at(nest, id))).status).toBe(404);
            for (const base of [undefined, version, version + 7]) {
              const r = await call(ana, "POST", at(nest, id, `/${action}`), body, base);
              expect(r, `base ${base}`).toEqual({ status: 400, data: { error: "This document is archived. Restore it first." } });
            }
          });
        }
      }
    });

    describe("POST …/approve-with-edits with baseVersion", () => {
      it("a save by the author that waits just before the reviewer's edit stays", async () => {
        const nest = nests.reviewed;
        const { id, version } = await withDraft();
        expect((await call(ana, "POST", at(nest, id, "/submit-review"), {})).status).toBe(201);
        const [edit, approval] = await bothWaiting(
          nest,
          id,
          () => save(ana, nest, id, "Ana's newer words", version),
          () => call(owner, "POST", at(nest, id, "/approve-with-edits"), { content: "Reviewer's words", baseVersion: version }),
        );
        expect(edit.status, JSON.stringify(edit.data)).toBe(200);
        expect(approval.status, JSON.stringify(approval.data)).toBe(409);
        expect(approval.data.error).toContain("The author changed this document since you opened it");
        expect(await read(nest, id)).toEqual({ version: edit.data.version, text: expect.stringContaining("Ana's newer words") });
      });
    });
  });
}
