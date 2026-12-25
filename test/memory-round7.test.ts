/**
 * Memory, round 7 (PR #819, gaps QA found; PO-1874 to PO-1879). Written
 * before the fix, from the examples.
 *
 * - R9: a digest whose reviewer lost write through a team, or whose account is deleted, goes to the nest owner.
 * - R10: overlapping edits of one rule: every edit answered 200 is kept, in the rule and in its document.
 * - R11: Approve always stops archiving when the rule is paused, removed or set back to asking partway.
 * - R12: a rule narrowed during the model call does not retire a note it no longer covers.
 * - R13: a nest archived during a tick makes no further model call, and loses no paid verdict.
 * - R14: a failed ledger write does not undo or misreport a decision.
 * - R15 / R16: the review_by field, created once and kept when it is a text field.
 */
import { describe, it, expect, afterEach, vi } from "vitest";
import {
  useWorld, memoryPath, req, session, run, model, seed, tick, setClock, decide, addNote, getNote, isArchived, mcpTool, NOW,
  type World, type Person, type ForgetRuleConfig,
} from "./memory/fixture.js";
import { settleSeals } from "./helpers.js";
import { getRule, listDigests, getDigest, events } from "../src/memory/store.js";

const OLD = "2026-05-01T09:00:00.000Z";
const DAILY = { unit: "day", every: 1, at: "06:00" } as const;
const RETIRE = { verdict: "retire", reason: "Superseded." } as const;

afterEach(() => {
  vi.restoreAllMocks();
  model.reset();
  setClock(NOW);
});

// ---------------------------------------------------------------- helpers

let seq = 0;
/** A nest of Dana's own, without review: rules and notes are live at once. The world's helpers act on it. */
async function ownNest(w: World): Promise<World> {
  const r = await req(w, w.p.dana, "POST", "/nests", { name: `Round 7 nest ${++seq}` });
  expect(r.status, r.text).toBe(201);
  return { ...w, nw: r.data.nest.id, rules: { ...w.rules }, notes: {} };
}

const postRule = (n: World, name: string, config: Partial<ForgetRuleConfig>) =>
  req(n, n.p.dana, "POST", memoryPath(n.nw, "/rules"), {
    kind: "forget",
    name,
    config: { scope: { folders: ["/ops"], tags: [] }, due_when: { untouched_days: 90 }, prompt: "Retire it if replaced.", cadence: DAILY, ...config },
  });
async function makeRule(n: World, name = "Old ops notes", config: Partial<ForgetRuleConfig> = {}): Promise<string> {
  const r = await postRule(n, name, config);
  expect(r.status, r.text).toBe(201);
  expect(r.data.state).toBe("active");
  return r.data.rule_id;
}

/** Dana's own nest with one active rule on /ops and one due note per title. */
async function ruleWithNotes(w: World, titles: string[]) {
  const n = await ownNest(w);
  const notes: string[] = [];
  for (const title of titles) notes.push((await addNote(n, { folder: "/ops", title, at: OLD })).id);
  const rule = await makeRule(n);
  await settleSeals();
  return { n, rule, notes };
}

/** Start `work`, wait until its first model call is blocked, do `during`, then let it finish. */
async function whileModelBlocked<T>(work: () => Promise<T>, during: () => Promise<void>): Promise<T> {
  let release!: () => void;
  model.hold = new Promise<void>((r) => (release = r));
  const going = work();
  try {
    for (let i = 0; i < 500 && model.calls === 0; i++) await new Promise((r) => setTimeout(r, 10));
    expect(model.calls, "blocked in the first model call").toBe(1);
    await during();
  } finally {
    model.hold = null;
    release();
  }
  return going;
}

/** The database of the app under test (it has its own module instances, so not a static import). */
const appDb = async () => (await import("../src/db/client.js")).getDb();

/** Reads matching `table` come back late, as from a networked Postgres, so requests started together overlap. */
async function slowReads(table: RegExp, ms = 25) {
  const db = await appDb();
  for (const m of ["get", "all"] as const) {
    const real = (db[m] as any).bind(db);
    vi.spyOn(db, m).mockImplementation((async (sql: string, ...rest: unknown[]) => {
      const out = await real(sql, ...rest);
      if (table.test(sql)) await new Promise((r) => setTimeout(r, ms));
      return out;
    }) as any);
  }
}

/** Call `hook` around the first ledger row of this kind (throw in it to fail the write). */
async function onFirstEvent(kind: string, hook: (write: () => Promise<any>) => Promise<any>) {
  const db = await appDb();
  const real = db.run.bind(db);
  const seen = { count: 0 };
  vi.spyOn(db, "run").mockImplementation(async (sql: string, params: any[] = []) => {
    if (/INSERT\s+INTO\s+memory_events/i.test(sql) && params.includes(kind) && seen.count++ === 0) return hook(() => real(sql, params));
    return real(sql, params);
  });
  return seen;
}

const action = (n: World, rule: string, what: string) => req(n, n.p.dana, "POST", memoryPath(n.nw, `/rules/${rule}/${what}`));
const alwaysOff = (n: World, rule: string) => req(n, n.p.dana, "PUT", memoryPath(n.nw, `/rules/${rule}/autopilot`), { on: false });
const patchRule = (n: World, rule: string, patch: unknown) => req(n, n.p.dana, "PATCH", memoryPath(n.nw, `/rules/${rule}`), patch);
const stored = async (n: World, rule: string) => (await getRule(n.nw, rule))!;
const approveAlways = (n: World, rule: string) => seed(n, { autopilot: [{ rule, on: true, since: "2026-12-02T00:00:00.000Z" }] });
const digestLines = async (n: World) => (await listDigests({ nestId: n.nw })).flatMap((d) => d.lines.map((l) => l.node_id));
const archivedOf = async (n: World, ids: string[]) => {
  const out: string[] = [];
  for (const id of ids) if (await isArchived(n, id)) out.push(id);
  return out;
};

async function fileDigest(n: World, rule: string, reviewer: "dana" | "tom" | "marcus", nodeIds: string[]) {
  await seed(n, { open_digests: [{ rule, reviewer, filed_at: "2026-12-16T06:05:00.000Z", lines: nodeIds.map((node_id) => ({ node_id, ...RETIRE })) }] });
  const d = (await listDigests({ nestId: n.nw, status: "pending" })).find((x) => nodeIds.every((id) => x.lines.some((l) => l.node_id === id)));
  expect(d?.reviewerId, "the seeded digest").toBe(n.p[reviewer].userId);
  return d!;
}

/** Where a person sees a digest: GET /deletion-requests/digests, and as an item of GET /me/work. */
async function sees(w: World, who: Person, digestId: string) {
  const list = await req(w, who, "GET", "/deletion-requests/digests");
  expect(list.status, list.text).toBe(200);
  const work = await session(w, who, "GET", "/me/work");
  expect(work.status, work.text).toBe(200);
  return { digests: list.data.requests.some((d: any) => d.id === digestId), work: work.data.items.some((i: any) => i.request_id === digestId) };
}
const BOTH = { digests: true, work: true };
const NEITHER = { digests: false, work: false };

// ---------------------------------------------------------------- R9

describe("PO-1877 R9 — a digest never stays with someone who can't decide it", () => {
  const W = useWorld({ noRules: true });

  /** Tom has write only through a shared team, stewards /ops, and has an open one-line digest. */
  async function tomViaTeam() {
    const { n, rule, notes } = await ruleWithNotes(W(), ["Team steward probe"]);
    const t = await req(n, n.p.dana, "POST", "/teams", { name: `Round 7 team ${++seq}` });
    expect(t.status, t.text).toBeLessThan(300);
    const team = t.data.team.id as string;
    const m = await req(n, n.p.dana, "POST", `/teams/${team}/members`, { user_id: n.p.tom.userId, role: "editor" });
    expect(m.status, m.text).toBeLessThan(300);
    const share = await req(n, n.p.dana, "POST", `/nests/${n.nw}/teams`, { team_id: team });
    expect(share.status, share.text).toBeLessThan(300);
    const s = await req(n, n.p.dana, "POST", `/nests/${n.nw}/stewards`, { scope: "document", nodePattern: "nodes/ops", email: n.p.tom.email, role: "reviewer" });
    expect(s.status, s.text).toBe(201);
    expect(await (await appDb()).get("SELECT id FROM nest_collaborators WHERE nest_id = ? AND user_id = ?", [n.nw, n.p.tom.userId]), "the team is his only write").toBeUndefined();
    const d = await fileDigest(n, rule, "tom", notes);
    expect(await sees(n, n.p.tom, d.id)).toEqual(BOTH);
    const setRole = async (role: string) => {
      const r = await req(n, n.p.dana, "PATCH", `/teams/${team}/members/${n.p.tom.userId}`, { role });
      expect(r.status, r.text).toBe(200);
    };
    return { n, d, team, notes, setRole };
  }
  async function danaDecides(n: World, d: { id: string; lines: Array<{ id: string }> }, note: string) {
    expect(await sees(n, n.p.dana, d.id), "the nest owner sees it in both places").toEqual(BOTH);
    const r = await decide(n, n.p.dana, d.id, d.lines.map((l) => l.id));
    expect(r.status, r.text).toBe(200);
    expect(await isArchived(n, note)).toBe(true);
  }

  it("R9a the reviewer's team role is lowered to viewer: they no longer see the digest; the owner sees it in both places and decides it (200)", async () => {
    const { n, d, notes, setRole } = await tomViaTeam();
    await setRole("viewer");
    expect(await sees(n, n.p.tom, d.id), "the former reviewer").toEqual(NEITHER);
    await danaDecides(n, d, notes[0]);
  });

  it("R9b replaceTeamRoster lowers the role: they no longer see the digest; the owner sees it in both places and decides it (200)", async () => {
    const { n, d, team, notes } = await tomViaTeam();
    const { replaceTeamRoster } = await import("../src/governance/teams-service.js");
    await replaceTeamRoster({ teamId: team, members: [{ userId: n.p.tom.userId, email: n.p.tom.email, role: "viewer" }] as any, callerUserId: n.p.dana.userId });
    expect(await sees(n, n.p.tom, d.id), "the former reviewer").toEqual(NEITHER);
    await danaDecides(n, d, notes[0]);
  });

  it("R9c the reviewer's account is deleted: the owner sees the digest in both places and decides it (200)", async () => {
    const { n, rule, notes } = await ruleWithNotes(W(), ["Deleted reviewer probe"]);
    const add = await req(n, n.p.dana, "POST", `/nests/${n.nw}/collaborators`, { email: n.p.marcus.email, permission: "write" });
    expect(add.status, add.text).toBe(201);
    const d = await fileDigest(n, rule, "marcus", notes);
    expect(await sees(n, n.p.marcus, d.id)).toEqual(BOTH);
    const gone = await req(n, n.p.sam, "DELETE", `/auth/users/${n.p.marcus.userId}`);
    expect(gone.status, gone.text).toBe(200);
    await danaDecides(n, d, notes[0]);
  });

  it("R9d the reviewer gets write back while the digest is open: someone who sees it can still decide it", async () => {
    const { n, d, notes, setRole } = await tomViaTeam();
    await setRole("viewer");
    await setRole("editor");
    const deciders: Person[] = [];
    for (const who of [n.p.tom, n.p.dana]) if ((await sees(n, who, d.id)).digests) deciders.push(who);
    expect(deciders.length, "the reviewer or the owner has it").toBeGreaterThan(0);
    const r = await decide(n, deciders[0], d.id, d.lines.map((l) => l.id));
    expect(r.status, r.text).toBe(200);
    expect(await isArchived(n, notes[0])).toBe(true);
  });
});

// ---------------------------------------------------------------- R10

describe("PO-1875 R10 — overlapping edits of one rule", () => {
  const W = useWorld({ noHistory: true });
  const PROMPT = { config: { prompt: "NEW PROMPT" } };
  const NAME = { name: "New name", config: { keep_days: 200 } };

  async function bothAtOnce(n: World, rule: string) {
    const [prompt, name] = await Promise.all([patchRule(n, rule, PROMPT), patchRule(n, rule, NAME)]);
    vi.restoreAllMocks();
    for (const r of [prompt, name]) {
      expect(r.status === 200 || (r.status >= 400 && r.status < 500), `200 or 4xx, got ${r.status} ${r.text}`).toBe(true);
    }
    expect([prompt.status, name.status], "at least one is saved").toContain(200);
    await settleSeals();
    return { prompt: prompt.status === 200, name: name.status === 200 };
  }
  /** Every edit answered 200 is in `edit` (the live rule or its pending edit) and in the agent document. */
  async function expectSaved(n: World, nodeId: string, edit: { name: string; config: ForgetRuleConfig & { keep_days?: number } }, saved: { prompt: boolean; name: boolean }) {
    const doc = await getNote(n, nodeId);
    expect(doc.status).toBe(200);
    const content = String(doc.data.content ?? doc.data.node?.content ?? doc.data.node?.body);
    const inDoc = JSON.parse(content.match(/```json\n([\s\S]*?)\n```/)?.[1] ?? "null");
    if (saved.prompt) expect({ rule: edit.config.prompt, doc: inDoc?.prompt }, "the prompt edit").toEqual({ rule: "NEW PROMPT", doc: "NEW PROMPT" });
    if (saved.name) {
      expect({ rule: edit.config.keep_days, doc: inDoc?.keep_days }, "the keep_days edit").toEqual({ rule: 200, doc: 200 });
      expect({ rule: edit.name, doc: content.match(/^# (.*)$/m)?.[1] }, "the name edit").toEqual({ rule: "New name", doc: "New name" });
    }
    expect(inDoc, "the document says what the rule does").toEqual(edit.config);
  }

  for (const slow of [false, true]) {
    const how = slow ? "both hold the same copy of the rule" : "sent together";
    it(`R10a without review, ${how}: every edit answered 200 is in the rule and in its document; the other answers 4xx`, async () => {
      const n = await ownNest(W());
      const rule = await makeRule(n);
      await settleSeals();
      if (slow) await slowReads(/FROM memory_rules/i);
      const saved = await bothAtOnce(n, rule);
      const rec = await stored(n, rule);
      expect(rec.pending).toBeNull();
      await expectSaved(n, rec.nodeId, rec, saved);
    });

    it(`R10b with review, ${how}: no 500, and every edit answered 200 is in the pending edit`, async () => {
      const w = W();
      const rule = slow ? w.rules.F1 : w.rules.F4;
      if (slow) await slowReads(/FROM memory_rules/i);
      const saved = await bothAtOnce(w, rule);
      const rec = await stored(w, rule);
      expect(rec.pending, "the edit waits for review").toBeTruthy();
      await expectSaved(w, rec.nodeId, rec.pending!, saved);
    });
  }
});

// ---------------------------------------------------------------- R11, R12

describe("PO-1875 R11 / R12 — a change to the rule stops Approve always", () => {
  const W = useWorld({ noRules: true });

  const CHANGES = {
    paused: (n: World, rule: string) => action(n, rule, "pause"),
    removed: (n: World, rule: string) => action(n, rule, "remove"),
    "set back to asking": alwaysOff,
  };
  for (const [what, change] of Object.entries(CHANGES)) {
    it(`R11 the rule is ${what} as soon as the first of 3 notes is archived: no further note is archived${what === "removed" ? ", and nothing is filed" : "; the other verdicts reach a reviewer later"}`, async () => {
      const titles = [1, 2, 3].map((i) => `Stop probe ${what} ${i}`);
      const { n, rule, notes } = await ruleWithNotes(W(), titles);
      await approveAlways(n, rule);
      for (const t of titles) model.verdicts.set(t, RETIRE);
      let changing: ReturnType<typeof change> | null = null;
      // The first "retired" ledger row follows the first archive. The wait is bounded, in case the change needs the writer to go on.
      await onFirstEvent("retired", async (write) => {
        const out = await write();
        changing = change(n, rule);
        await Promise.race([changing, new Promise((r) => setTimeout(r, 2000))]);
        return out;
      });
      await run(n, n.p.dana, rule);
      expect(changing, "a first note was archived").toBeTruthy();
      const changed = await changing!;
      vi.restoreAllMocks();
      expect(changed.status, changed.text).toBe(200);

      const archived = await archivedOf(n, notes);
      expect(archived, "only the first note is archived").toHaveLength(1);
      const rest = notes.filter((id) => !archived.includes(id)).sort();
      const rec = await stored(n, rule);
      if (what === "removed") {
        expect(rec.removedAt).toBeTruthy();
        expect(await digestLines(n)).toEqual([]);
        return;
      }
      if (what === "paused") expect(rec.state.paused).toBeTruthy();
      else expect(rec.state.autopilot?.on ?? false).toBe(false);
      expect([...rec.state.held.map((h) => h.nodeId), ...(await digestLines(n))].sort(), "the other verdicts are held or filed").toEqual(rest);
      if (what === "paused") expect((await action(n, rule, "resume")).status).toBe(200);
      if ((await digestLines(n)).length < rest.length) {
        const next = await run(n, n.p.dana, rule);
        expect(next.status, next.text).toBe(200);
      }
      expect((await digestLines(n)).sort(), "they reach the reviewer").toEqual(rest);
      expect(await archivedOf(n, notes)).toEqual(archived);
    });
  }

  it("R12 the scope is narrowed during the model call: the judged note, no longer covered, is not archived and is on no digest", async () => {
    const { n, rule, notes } = await ruleWithNotes(W(), ["Narrowed probe"]);
    await approveAlways(n, rule);
    model.verdicts.set("Narrowed probe", RETIRE);
    await whileModelBlocked(
      () => run(n, n.p.dana, rule),
      async () => {
        const p = await patchRule(n, rule, { config: { scope: { folders: ["/elsewhere"], tags: [] } } });
        expect(p.status, p.text).toBe(200);
        expect(p.data.state).toBe("active");
      },
    );
    expect(await isArchived(n, notes[0]), "not archived").toBe(false);
    expect(await digestLines(n), "on no digest").toEqual([]);
    expect((await stored(n, rule)).config.scope.folders).toEqual(["/elsewhere"]);
    // Nor by the next run, from a held verdict.
    await run(n, n.p.dana, rule);
    expect(await isArchived(n, notes[0])).toBe(false);
    expect(await digestLines(n)).toEqual([]);
  });
});

// ---------------------------------------------------------------- R13

describe("PO-1875 R13 — a nest archived during a tick", () => {
  const W = useWorld({ noRules: true });

  it("R13 no model call after the archive, the second rule does not run, nothing is archived or filed; after unarchive the second rule runs on the next tick and the first rule's paid verdict is not lost", async () => {
    const n = await ownNest(W());
    const rules: Array<{ id: string; titles: string[]; notes: string[] }> = [];
    for (const [i, folder] of ["ops", "sales"].entries()) {
      const titles = [`Tick ${folder} one`, `Tick ${folder} two`];
      const notes: string[] = [];
      for (const title of titles) {
        notes.push((await addNote(n, { folder: `/${folder}`, title, at: OLD })).id);
        model.verdicts.set(title, RETIRE);
      }
      setClock(`2026-12-16T10:0${i}:00.000Z`);
      rules.push({ id: await makeRule(n, `Rule ${folder}`, { scope: { folders: [`/${folder}`], tags: [] } }), titles, notes });
    }
    await settleSeals();
    const ranOf = async (rule: string) => (await events({ nestId: n.nw, kinds: ["run"], ruleId: rule })).length;
    const verdicts = new Map(model.verdicts);

    await whileModelBlocked(
      () => tick("2026-12-17T06:30:00.000Z"),
      async () => {
        const away = await req(n, n.p.dana, "POST", `/nests/${n.nw}/archive`, {});
        expect(away.status, away.text).toBe(200);
      },
    );
    expect(model.calls, "no model call after the archive").toBe(1);
    const asked = JSON.stringify(model.requests[0]);
    const first = rules.find((r) => r.titles.some((t) => asked.includes(t)))!;
    const second = rules.find((r) => r !== first)!;
    const paid = first.titles.findIndex((t) => asked.includes(t));
    expect(await ranOf(second.id), "the second rule does not run").toBe(0);
    expect(await digestLines(n), "nothing is filed").toEqual([]);

    const back = await req(n, n.p.dana, "POST", `/nests/${n.nw}/restore`, {});
    expect(back.status, back.text).toBe(200);
    expect(await archivedOf(n, rules.flatMap((r) => r.notes)), "nothing is archived").toEqual([]);

    model.reset();
    for (const [t, v] of verdicts) model.verdicts.set(t, v);
    await tick("2026-12-17T06:45:00.000Z");
    expect(await ranOf(second.id), "the second rule runs on the next tick").toBe(1);
    // By the next day's slot at the latest, the first rule has sent the verdict it already paid for.
    await tick("2026-12-18T06:30:00.000Z");
    expect(await digestLines(n), "the paid verdict reaches the reviewer").toContain(first.notes[paid]);
    expect(model.requests.some((r) => JSON.stringify(r).includes(first.titles[paid])), "it is not paid for twice").toBe(false);
  });
});

// ---------------------------------------------------------------- R14

describe("PO-1877 R14 — a ledger write fails once while a digest is decided", () => {
  const W = useWorld({ noRules: true });

  for (const kind of ["decision", "retired"]) {
    it(`R14 the first "${kind}" row can't be written: 200, all 3 notes are archived, and every line is saved as approved, none as not_applied`, async () => {
      const { n, rule, notes } = await ruleWithNotes(W(), [`Ledger ${kind} A`, `Ledger ${kind} B`, `Ledger ${kind} C`]);
      const d = await fileDigest(n, rule, "dana", notes);
      const failed = await onFirstEvent(kind, async () => {
        throw new Error("disk I/O error");
      });
      const r = await decide(n, n.p.dana, d.id, d.lines.map((l) => l.id));
      vi.restoreAllMocks();
      expect(failed.count, "the write was attempted").toBeGreaterThan(0);
      expect(r.status, r.text).toBe(200);
      expect(await archivedOf(n, notes), "every note is archived").toEqual(notes);
      const approved = notes.map(() => "approved");
      expect(r.data.outcomes.map((o: any) => o.outcome)).toEqual(approved);
      const saved = (await getDigest(d.id))!;
      expect(saved.status).toBe("done");
      expect(saved.lines.map((l) => l.outcome), "the saved lines carry the outcomes").toEqual(approved);
    });
  }
});

// ---------------------------------------------------------------- R15, R16

describe("PO-1875 R15 / R16 — the review_by field", () => {
  const W = useWorld({ noRules: true });
  const reviewByFields = async (n: World) => {
    const r = await req(n, n.p.dana, "GET", `/nests/${n.nw}/fields`);
    expect(r.status, r.text).toBe(200);
    return (r.data.fields as any[]).filter((f) => f.key === "review_by");
  };

  it("R15 two review_by rules created at the same time in a nest without the field: both 201, and the field exists once", async () => {
    const n = await ownNest(W());
    expect(await reviewByFields(n)).toEqual([]);
    await slowReads(/FROM\s+field_definitions/i);
    const both = await Promise.all(["Expired A", "Expired B"].map((name) => postRule(n, name, { due_when: { review_by_passed: true } })));
    vi.restoreAllMocks();
    for (const r of both) expect(r.status, r.text).toBe(201);
    expect(await reviewByFields(n), "one review_by field").toHaveLength(1);
  });

  it("R16 review_by is a text field: context_propose_new with review_by keeps the date", async () => {
    const n = await ownNest(W());
    const f = await req(n, n.p.dana, "POST", `/nests/${n.nw}/fields`, { key: "review_by", label: "Review by", type: "text", applies_to: ["*"] });
    expect(f.status, f.text).toBe(201);
    const key = await req(n, n.p.dana, "POST", "/auth/keys", { label: "r16", nest_id: n.nw });
    expect(key.status, key.text).toBeLessThan(300);
    const r = await mcpTool(n, key.data.api_key, n.nw, "context_propose_new", { title: "Acme contract summary", content: "Summary of the Acme contract.", folder: "customers", review_by: "2027-01-31" });
    expect(r.isError, r.raw).toBe(false);
    expect(r.data?.review_by, r.raw).toBe("2027-01-31");
    const node = (await getNote(n, "nodes/customers/acme-contract-summary")).data.node;
    expect(node?.fields?.review_by ?? node?.custom_fields?.review_by ?? node?.frontmatter?.review_by, "the date is on the note").toBe("2027-01-31");
  });
});
