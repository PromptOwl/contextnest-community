/**
 * Memory, round 6 (PR #819 review, blocking issues; PO-1874 to PO-1879).
 * Written before the fix, from the examples.
 *
 * - R1: a pause, removal, edit or "Approve always off" made during a run survives the run.
 * - R2: two overlapping changes to one rule are both kept.
 * - R3: a digest line whose note is gone is "not applied"; the rest of the digest applies.
 * - R4: a digest with only withdrawn lines can be closed.
 * - R5: a digest whose reviewer lost write access goes to the nest owner.
 * - R6: a read-only steward is never sent a digest.
 * - R7: an archived nest's rules don't run.
 * - R8: review_by in a nest that doesn't define the field.
 */
import { describe, it, expect, afterEach, vi } from "vitest";
import {
  useWorld, memoryPath, req, run, model, seed, tick, setClock, digestsOf, linesOf, decide, addNote, editNote, getNote, isArchived, restore,
  keptOf, runsOf, forgetRow, rulePage, judged, hootie, hootieChat, hootieConfirm, mcpTool, expectError, NOW, type World, type Person, type ForgetRuleConfig,
} from "./memory/fixture.js";
import { settleSeals } from "./helpers.js";
import { getRule, listDigests, getDigest, events } from "../src/memory/store.js";
import { getPendingReview } from "../src/governance/review-service.js";

const OLD = "2026-05-01T09:00:00.000Z";
const DAILY = { unit: "day", every: 1, at: "06:00" } as const;
const RETIRE = { verdict: "retire", reason: "Superseded." } as const;

afterEach(() => {
  model.reset();
  hootie.reset();
  setClock(NOW);
});

// ---------------------------------------------------------------- helpers

let seq = 0;
/** A nest of Dana's own, without review: rules and notes are live at once. The world's helpers act on it. */
async function ownNest(w: World, opts: { reviewByField?: boolean } = {}): Promise<World> {
  const r = await req(w, w.p.dana, "POST", "/nests", { name: `Round 6 nest ${++seq}` });
  expect(r.status, r.text).toBe(201);
  const n: World = { ...w, nw: r.data.nest.id, rules: { ...w.rules }, notes: {} };
  if (opts.reviewByField) {
    const f = await req(n, w.p.dana, "POST", `/nests/${n.nw}/fields`, { key: "review_by", label: "Review by", type: "date", applies_to: ["*"] });
    expect(f.status, f.text).toBeLessThan(300);
  }
  return n;
}

async function makeRule(n: World, config: Partial<ForgetRuleConfig> = {}): Promise<string> {
  const r = await req(n, n.p.dana, "POST", memoryPath(n.nw, "/rules"), {
    kind: "forget",
    name: "Old ops notes",
    config: { scope: { folders: ["/ops"], tags: [] }, due_when: { untouched_days: 90 }, prompt: "Retire it if replaced.", cadence: DAILY, ...config },
  });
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

/** Start a run, wait until its first model call is blocked, do `during`, then let the run finish. */
async function whileRunning(n: World, rule: string, during: () => Promise<void>) {
  let release!: () => void;
  model.hold = new Promise<void>((r) => (release = r));
  const going = run(n, n.p.dana, rule);
  try {
    for (let i = 0; i < 500 && model.calls === 0; i++) await new Promise((r) => setTimeout(r, 10));
    expect(model.calls, "the run is blocked in its first model call").toBe(1);
    await during();
  } finally {
    model.hold = null;
    release();
  }
  return going;
}

const action = (n: World, rule: string, what: string) => req(n, n.p.dana, "POST", memoryPath(n.nw, `/rules/${rule}/${what}`));
const stored = async (n: World, rule: string) => (await getRule(n.nw, rule))!;
const approveAlways = (n: World, rule: string) => seed(n, { autopilot: [{ rule, on: true, since: "2026-12-02T00:00:00.000Z" }] });

async function fileDigest(n: World, rule: string, reviewer: "dana" | "marcus" | "priya", nodeIds: string[], version?: Record<string, number>) {
  await seed(n, { open_digests: [{ rule, reviewer, filed_at: "2026-12-16T06:05:00.000Z", lines: nodeIds.map((node_id) => ({ node_id, ...RETIRE, ...(version ? { version: version[node_id] } : {}) })) }] });
  const d = (await listDigests({ nestId: n.nw, status: "pending" })).find((x) => nodeIds.every((id) => x.lines.some((l) => l.node_id === id)));
  expect(d, "the seeded digest").toBeTruthy();
  expect(d!.reviewerId).toBe(n.p[reviewer].userId);
  return d!;
}

/** What a person sees in GET /deletion-requests/digests. */
async function myDigestIds(w: World, who: Person): Promise<string[]> {
  const r = await req(w, who, "GET", "/deletion-requests/digests");
  expect(r.status, r.text).toBe(200);
  return r.data.requests.map((d: any) => d.id);
}

const reviewByOf = (node: any) => node?.fields?.review_by ?? node?.custom_fields?.review_by ?? node?.frontmatter?.review_by ?? null;

// ---------------------------------------------------------------- R1

describe("PO-1875 R1 — a change made while a rule runs survives the run", () => {
  const W = useWorld({ noHistory: true });

  it("R1a paused during the run: still paused after it, and the run's kept next look and last run are saved", async () => {
    const { n, rule, notes } = await ruleWithNotes(W(), ["Pause probe"]);
    const r = await whileRunning(n, rule, async () => {
      const p = await action(n, rule, "pause");
      expect(p.status, p.text).toBe(200);
    });
    expect(r.status, r.text).toBe(200);

    const rec = await stored(n, rule);
    expect(rec.state.paused, "the pause survives the run").toMatchObject({ by: n.p.dana.userId });
    expectError(await run(n, n.p.dana, rule), 409, "rule_paused");
    expect(rec.state.nextLooks[notes[0]]?.nextLook, "the run's next look is saved").toBeTruthy();
    expect((await keptOf(n, rule)).some((k) => JSON.stringify(k).includes(notes[0]))).toBe(true);
    expect(await runsOf(n, rule)).toHaveLength(1);
    expect((await forgetRow(n, "Old ops notes"))?.last_run).toBeTruthy();
  });

  for (const always of [false, true]) {
    it(`R1b removed during the run (Approve always ${always ? "on" : "off"}): it stays removed, files no digest and archives nothing`, async () => {
      const { n, rule, notes } = await ruleWithNotes(W(), [`Remove probe ${always}`]);
      if (always) await approveAlways(n, rule);
      model.verdicts.set(`Remove probe ${always}`, RETIRE);
      await whileRunning(n, rule, async () => {
        const p = await action(n, rule, "remove");
        expect(p.status, p.text).toBe(200);
      });

      expect((await stored(n, rule)).removedAt, "the removal survives the run").toBeTruthy();
      expect(await forgetRow(n, "Old ops notes")).toBeUndefined();
      expect(await listDigests({ nestId: n.nw }), "no digest is filed").toEqual([]);
      expect(await isArchived(n, notes[0]), "the note is not archived").toBe(false);
    });
  }

  it("R1c edited during the run in a nest without review: the new config is live after the run", async () => {
    const { n, rule, notes } = await ruleWithNotes(W(), ["Edit probe"]);
    const r = await whileRunning(n, rule, async () => {
      const p = await req(n, n.p.dana, "PATCH", memoryPath(n.nw, `/rules/${rule}`), { name: "Old ops notes v2", config: { prompt: "Retire it if nobody uses it." } });
      expect(p.status, p.text).toBe(200);
      expect(p.data.state).toBe("active");
    });
    expect(r.status, r.text).toBe(200);
    const rec = await stored(n, rule);
    expect(rec.config.prompt, "the edited prompt survives the run").toBe("Retire it if nobody uses it.");
    expect(rec.name).toBe("Old ops notes v2");
    expect((await rulePage(n, rule)).text).toContain("Retire it if nobody uses it.");
    expect(rec.state.nextLooks[notes[0]], "the run's next look is saved").toBeTruthy();
  });

  it("R1c edited during the run in a nest with review: the pending edit is still there and goes live on approval", async () => {
    const w = W();
    await addNote(w, { folder: "/customers", title: "Pending edit probe", at: OLD });
    await settleSeals();
    const rule = w.rules.F4;
    const r = await whileRunning(w, rule, async () => {
      const p = await req(w, w.p.dana, "PATCH", memoryPath(w.nw, `/rules/${rule}`), { config: { prompt: "Retire a contact who left." } });
      expect(p.status, p.text).toBe(200);
      expect(p.data.state).toBe("in_review");
    });
    expect(r.status, r.text).toBe(200);
    const rec = await stored(w, rule);
    expect(rec.pending?.config.prompt, "the pending edit survives the run").toBe("Retire a contact who left.");
    const ok = await req(w, w.p.chris, "POST", `/nests/${w.nw}/nodes/${rec.nodeId}/approve`, {});
    expect(ok.status, ok.text).toBeLessThan(300);
    await rulePage(w, rule);
    expect((await stored(w, rule)).config.prompt).toBe("Retire a contact who left.");
  });

  it("R1d Approve always turned off during the run: it stays off, the run archives nothing, and the retire verdicts reach the reviewer", async () => {
    const titles = ["Always probe one", "Always probe two"];
    const { n, rule, notes } = await ruleWithNotes(W(), titles);
    await approveAlways(n, rule);
    for (const t of titles) model.verdicts.set(t, RETIRE);
    const r = await whileRunning(n, rule, async () => {
      const p = await req(n, n.p.dana, "PUT", memoryPath(n.nw, `/rules/${rule}/autopilot`), { on: false });
      expect(p.status, p.text).toBe(200);
    });
    expect(r.status, r.text).toBe(200);
    for (const id of notes) expect(await isArchived(n, id), `${id} is not archived`).toBe(false);
    expect((await stored(n, rule)).state.autopilot?.on ?? false, "Approve always stays off").toBe(false);

    const lineIds = async () => (await digestsOf(n, n.p.dana)).flatMap(linesOf).map((l: any) => l.node_id);
    // On this run's digest, or on the next run's.
    if ((await lineIds()).length < notes.length) await run(n, n.p.dana, rule);
    expect((await lineIds()).sort(), "each verdict is in a digest once").toEqual([...notes].sort());
    for (const id of notes) expect(await isArchived(n, id)).toBe(false);
  });
});

// ---------------------------------------------------------------- R2

describe("PO-1875 R2 — two overlapping changes to one rule are both kept", () => {
  const W = useWorld({ noHistory: true });

  async function retired(w: World, titles: string[]) {
    const s = await ruleWithNotes(w, titles);
    const d = await fileDigest(s.n, s.rule, "dana", s.notes);
    const r = await decide(s.n, s.n.p.dana, d.id, d.lines.map((l) => l.id));
    expect(r.status, r.text).toBe(200);
    for (const id of s.notes) expect(await isArchived(s.n, id)).toBe(true);
    return s;
  }

  /**
   * Reads of the rule take a moment to come back, as from a networked Postgres:
   * two requests started together both hold the same copy of the rule.
   */
  async function slowRuleReads(ms = 25) {
    // Imported here: the app under test has its own module instances, so its own connection.
    const db = (await import("../src/db/client.js")).getDb();
    const { get, all } = db;
    const late = (fn: any) => async (sql: string, ...rest: unknown[]) => {
      const out = await fn.call(db, sql, ...rest);
      if (/FROM memory_rules/i.test(sql)) await new Promise((r) => setTimeout(r, ms));
      return out;
    };
    vi.spyOn(db, "get").mockImplementation(late(get));
    vi.spyOn(db, "all").mockImplementation(late(all));
    return db;
  }
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("R2 two notes retired by one rule are restored at the same time: both are back and both have their next look", async () => {
    const { n, rule, notes } = await retired(W(), ["Restore A", "Restore B"]);
    // Longer than the un-archive itself, which the nest does one at a time.
    await slowRuleReads(400);
    const both = await Promise.all(notes.map((id) => restore(n, n.p.dana, id)));
    vi.restoreAllMocks();
    for (const r of both) expect(r.status, r.text).toBe(200);
    for (const id of notes) expect(await isArchived(n, id)).toBe(false);
    expect(Object.keys((await stored(n, rule)).state.nextLooks).sort(), "a next look for both restored notes").toEqual([...notes].sort());
    const kept = JSON.stringify(await keptOf(n, rule));
    for (const id of notes) expect(kept).toContain(id);
  });

  it("R2 a pause and an Approve always switch at the same time: the rule is paused and Approve always is off", async () => {
    const { n, rule } = await ruleWithNotes(W(), ["Pause race"]);
    await approveAlways(n, rule);
    await slowRuleReads();
    const [p, a] = await Promise.all([action(n, rule, "pause"), req(n, n.p.dana, "PUT", memoryPath(n.nw, `/rules/${rule}/autopilot`), { on: false })]);
    vi.restoreAllMocks();
    expect(p.status, p.text).toBe(200);
    expect(a.status, a.text).toBe(200);
    const { state } = await stored(n, rule);
    expect({ paused: !!state.paused, always: state.autopilot?.on ?? false }).toEqual({ paused: true, always: false });
  });

  it("R2 a pause while a restore is saving: the rule is paused and the restored note has its next look", async () => {
    const { n, rule, notes } = await retired(W(), ["Pause and restore"]);
    // The pause starts when the restore's read of the rule is on its way back.
    const db = await slowRuleReads();
    const slow = db.get;
    let pausing: ReturnType<typeof action> | null = null;
    vi.spyOn(db, "get").mockImplementation((async (sql: string, ...rest: any[]) => {
      if (!pausing && /FROM memory_rules/i.test(sql)) pausing = action(n, rule, "pause");
      return (slow as any).call(db, sql, ...rest);
    }) as any);
    const r = await restore(n, n.p.dana, notes[0]);
    pausing ??= action(n, rule, "pause");
    const p = await pausing;
    vi.restoreAllMocks();
    expect(r.status, r.text).toBe(200);
    expect(p.status, p.text).toBe(200);
    const { state } = await stored(n, rule);
    expect({ paused: !!state.paused, nextLook: !!state.nextLooks[notes[0]] }).toEqual({ paused: true, nextLook: true });
  });
});

// ---------------------------------------------------------------- R3, R4

describe("PO-1875 R3 / R4 — deciding a digest whose notes changed", () => {
  const W = useWorld({ noHistory: true });

  for (const [where, at] of [["first", 0], ["middle", 1]] as const) {
    for (const gone of ["deleted", "archived"] as const) {
      it(`R3 the ${where} of 3 ticked lines has a note already ${gone}: 200, that line is not_applied with a text, the others apply, the digest is done, and a second decide is 409`, async () => {
        const { n, rule, notes } = await ruleWithNotes(W(), ["Gone probe A", "Gone probe B", "Gone probe C"]);
        const d = await fileDigest(n, rule, "dana", notes);
        const path = `/nests/${n.nw}/nodes/${notes[at]}`;
        const away = gone === "deleted" ? await req(n, n.p.dana, "DELETE", path) : await req(n, n.p.dana, "POST", `${path}/archive`, {});
        expect(away.status, away.text).toBeLessThan(300);
        if (gone === "deleted") expect((await getNote(n, notes[at])).status, "the note is gone").toBe(404);
        await settleSeals();

        const ids = d.lines.map((l) => l.id);
        const r = await decide(n, n.p.dana, d.id, ids);
        expect(r.status, r.text).toBe(200);
        const want = notes.map((_, i) => (i === at ? "not_applied" : "approved"));
        const byLine = (list: any[], key: string) => ids.map((id) => list.find((o) => o[key] === id)?.outcome);
        expect(byLine(r.data.outcomes, "line_id")).toEqual(want);
        expect(String(r.data.outcomes.find((o: any) => o.line_id === ids[at]).text ?? "").trim(), "says why").not.toBe("");
        for (const [i, id] of notes.entries()) if (i !== at) expect(await isArchived(n, id), id).toBe(true);

        const saved = (await getDigest(d.id))!;
        expect(saved.status).toBe("done");
        expect(byLine(saved.lines, "id"), "the saved lines carry the outcomes").toEqual(want);
        expect(await myDigestIds(n, n.p.dana)).not.toContain(d.id);
        expectError(await decide(n, n.p.dana, d.id, ids), 409, "already_decided");
      });
    }
  }

  it("R4 every line is withdrawn because its note was edited and approved after the verdict: deciding with [] is 200, closes the digest, and the next run judges the notes again", async () => {
    const w = W();
    const titles = ["Withdrawn probe A", "Withdrawn probe B"];
    const ids: string[] = [];
    const version: Record<string, number> = {};
    for (const title of titles) {
      const { id } = await addNote(w, { folder: "/pricing", title, at: OLD, review_by: "2026-11-30" });
      ids.push(id);
      version[id] = (await getNote(w, id)).data.node.version;
    }
    await settleSeals();
    const d = await fileDigest(w, w.rules.F1, "marcus", ids, version);
    for (const id of ids) {
      await editNote(w, id, { content: "# Edited\n\nNew numbers." });
      expect((await getNote(w, id)).data.node.version).toBeGreaterThan(version[id]);
    }
    const seen = (await digestsOf(w, w.p.marcus)).find((x) => x.id === d.id);
    expect(linesOf(seen).map((l: any) => l.can_tick)).toEqual([false, false]);

    const r = await decide(w, w.p.marcus, d.id, []);
    expect(r.status, r.text).toBe(200);
    expect((await getDigest(d.id))!.status).toBe("done");
    expect(await myDigestIds(w, w.p.marcus)).not.toContain(d.id);
    for (const id of ids) expect(await isArchived(w, id)).toBe(false);

    await settleSeals();
    model.reset();
    const again = await run(w, w.p.dana, "F1");
    expect(again.status, again.text).toBe(200);
    for (const t of titles) expect(judged(t), `${t} is judged again`).toBe(true);
  });
});

// ---------------------------------------------------------------- R5

describe("PO-1875 R5 — a digest whose reviewer can no longer decide it goes to the nest owner", () => {
  const W = useWorld({ noHistory: true });

  async function handsOver(who: "marcus" | "priya", folder: string, rule: "F1" | "F3", lose: (w: World, collab: string) => Promise<{ status: number; text: string }>) {
    const w = W();
    const note = await addNote(w, { folder, title: `Handover probe ${who}`, at: OLD });
    await settleSeals();
    const d = await fileDigest(w, w.rules[rule], who, [note.id]);
    expect(await myDigestIds(w, w.p[who])).toContain(d.id);
    expect(await myDigestIds(w, w.p.dana)).not.toContain(d.id);

    const lost = await lose(w, `/nests/${w.nw}/collaborators/${w.collab[who]}`);
    expect(lost.status, lost.text).toBe(200);

    expect(await myDigestIds(w, w.p[who]), "the former reviewer no longer has the digest").toEqual([]);
    expect(await myDigestIds(w, w.p.dana), "the nest owner has the digest").toContain(d.id);
    expect((await decide(w, w.p[who], d.id, [d.lines[0].id])).status, "the former reviewer cannot decide").toBeGreaterThanOrEqual(400);
    expect(await isArchived(w, note.id)).toBe(false);
    const r = await decide(w, w.p.dana, d.id, [d.lines[0].id]);
    expect(r.status, r.text).toBe(200);
    expect(await isArchived(w, note.id)).toBe(true);
  }

  it("R5a the reviewer is removed from the nest: their list is empty; Dana (owner) has the digest and decides it (200)", () =>
    handsOver("marcus", "/pricing", "F1", (w, path) => req(w, w.p.dana, "DELETE", path)));

  it("R5b the reviewer is changed to read: their list is empty; Dana (owner) has the digest and decides it (200)", () =>
    handsOver("priya", "/meetings", "F3", (w, path) => req(w, w.p.dana, "PATCH", path, { permission: "read" })));
});

// ---------------------------------------------------------------- R6

describe("PO-1875 R6 — a digest goes only to someone who can decide it", () => {
  const W = useWorld({ noHistory: true });

  /** Run the rule on one new retire note; the ids of the people its line was sent to. */
  async function sentTo(w: World, rule: "F1" | "F4", note: { folder: string; title: string; tags?: string[] }) {
    const { id } = await addNote(w, { ...note, at: OLD });
    await settleSeals();
    model.verdicts.set(note.title, RETIRE);
    const r = await run(w, w.p.dana, rule);
    expect(r.status, r.text).toBe(200);
    const digests = (await listDigests({ nestId: w.nw, status: "pending" })).filter((d) => d.lines.some((l) => l.node_id === id));
    expect(digests, "one digest holds the line").toHaveLength(1);
    const name = Object.values(w.p).find((p) => p.userId === digests[0].reviewerId)?.name;
    return { name, id: digests[0].id };
  }
  async function alexReadsOnly(w: World) {
    const r = await req(w, w.p.dana, "PATCH", `/nests/${w.nw}/collaborators/${w.collab.alex}`, { permission: "read" });
    expect(r.status, r.text).toBe(200);
    // He is still the folder's steward.
    const s = await req(w, w.p.dana, "GET", `/nests/${w.nw}/stewards`);
    expect(s.data.stewards.some((x: any) => x.userEmail === w.p.alex.email && String(x.nodePattern).includes("customers"))).toBe(true);
  }

  it("R6a the folder steward has only read and nobody else stewards the note: the digest goes to Dana, the nest owner", async () => {
    const w = W();
    await alexReadsOnly(w);
    const d = await sentTo(w, "F4", { folder: "/customers", title: "Read steward probe" });
    expect(d.name).toBe("Dana Whitfield");
    expect(await myDigestIds(w, w.p.alex)).not.toContain(d.id);
    expect(await myDigestIds(w, w.p.dana)).toContain(d.id);
  });

  it("R6a the folder steward has only read and a tag steward has write: the digest goes to the tag steward", async () => {
    const w = W();
    await alexReadsOnly(w);
    const s = await req(w, w.p.dana, "POST", `/nests/${w.nw}/stewards`, { scope: "tag", tagName: "contacts", email: w.p.tom.email, role: "reviewer" });
    expect(s.status, s.text).toBe(201);
    const d = await sentTo(w, "F4", { folder: "/customers", title: "Tag steward probe", tags: ["contacts"] });
    expect(d.name).toBe("Tom Reyes");
    expect(await myDigestIds(w, w.p.alex)).not.toContain(d.id);
    expect(await myDigestIds(w, w.p.tom)).toContain(d.id);
  });

  it("R6b (guard) a folder steward with write still receives the digest", async () => {
    const w = W();
    const d = await sentTo(w, "F1", { folder: "/pricing", title: "Write steward probe" });
    expect(d.name).toBe("Marcus Lee");
    expect(await myDigestIds(w, w.p.marcus)).toContain(d.id);
  });
});

// ---------------------------------------------------------------- R7

describe("PO-1875 R7 — an archived nest's rules don't run", () => {
  const W = useWorld({ noRules: true });

  it("R7 a due rule in an archived nest does not run and makes no model call; after the nest is unarchived it runs on a due tick", async () => {
    const { n, rule } = await ruleWithNotes(W(), ["Archived nest probe"]);
    const ranIn = async () => (await events({ nestId: n.nw, kinds: ["run"], ruleId: rule })).length;
    const away = await req(n, n.p.dana, "POST", `/nests/${n.nw}/archive`, {});
    expect(away.status, away.text).toBe(200);

    const ticked = await tick("2026-12-17T06:30:00.000Z");
    expect(ticked.filter((x: any) => x.rule_id === rule && x.run_id), "no run in the archived nest").toEqual([]);
    expect(model.calls).toBe(0);
    expect(await ranIn()).toBe(0);

    const back = await req(n, n.p.dana, "POST", `/nests/${n.nw}/restore`, {});
    expect(back.status, back.text).toBe(200);
    await tick("2026-12-18T06:30:00.000Z");
    expect(await ranIn(), "it runs once the nest is back").toBe(1);
    expect(judged("Archived nest probe")).toBe(true);
  });
});

// ---------------------------------------------------------------- R8

describe("PO-1875 R8 — review_by in a nest that may not define the field", () => {
  const W = useWorld({ noRules: true });
  const CONTENT = "Brightline's 10% discount is valid through Feb 28";
  const fieldsOf = async (n: World) => {
    const r = await req(n, n.p.dana, "GET", `/nests/${n.nw}/fields`);
    expect(r.status, r.text).toBe(200);
    return (r.data.fields ?? r.data) as any[];
  };

  async function capture(n: World) {
    hootie.rounds = [{ text: "I'll capture that.", calls: [{ name: "context_create", input: { title: "Brightline discount", content: CONTENT, folder: "customers" } }] }];
    const chat = await hootieChat(n, n.p.dana, `capture: ${CONTENT}`);
    expect(chat.cards, chat.text).toHaveLength(1);
    const ok = await hootieConfirm(n, n.p.dana, chat.cards[0]);
    expect(ok.status, ok.text).toBe(200);
    const id = ok.text.match(/nodes\/customers\/[a-z0-9-]+/)?.[0];
    expect(id, `the capture is saved: ${ok.text}`).toBeTruthy();
    const note = await getNote(n, id!);
    expect(note.status).toBe(200);
    expect(JSON.stringify(note.data)).toContain("10% discount");
    return note.data.node;
  }

  async function proposeNew(n: World) {
    // Review on, so a proposal waits for a reviewer.
    const add = await req(n, n.p.dana, "POST", `/nests/${n.nw}/collaborators`, { email: n.p.chris.email, permission: "admin" });
    expect(add.status, add.text).toBe(201);
    const s = await req(n, n.p.dana, "POST", `/nests/${n.nw}/stewards`, { scope: "nest", email: n.p.chris.email, role: "reviewer" });
    expect(s.status, s.text).toBe(201);
    const key = await req(n, n.p.dana, "POST", "/auth/keys", { label: `r8-${n.nw}`, nest_id: n.nw });
    expect(key.status, key.text).toBeLessThan(300);
    const r = await mcpTool(n, key.data.api_key, n.nw, "context_propose_new", { title: "Acme contract summary", content: "Summary of the Acme contract.", folder: "customers", review_by: "2027-01-31" });
    expect(r.isError, r.raw).toBe(false);
    const id = "nodes/customers/acme-contract-summary";
    expect((await getNote(n, id)).status, "the note exists").toBe(200);
    expect(await getPendingReview(n.nw, id), "it is in review").toBeTruthy();
    return { r, id };
  }

  it("R8a without the field, a Hootie capture whose text has a date confirms and saves the note", async () => {
    await capture(await ownNest(W()));
  });

  it("R8a without the field, context_propose_new with review_by creates the note, sends it to review and answers review_by null", async () => {
    const { r } = await proposeNew(await ownNest(W()));
    expect(r.data, r.raw).toHaveProperty("review_by", null);
  });

  it("R8b (guard) with the field, a Hootie capture saves the date on the note", async () => {
    expect(reviewByOf(await capture(await ownNest(W(), { reviewByField: true })))).toMatch(/^2027-02-28/);
  });

  it("R8b (guard) with the field, context_propose_new saves the date on the note", async () => {
    const n = await ownNest(W(), { reviewByField: true });
    const { r, id } = await proposeNew(n);
    expect(r.data?.review_by, r.raw).toBe("2027-01-31");
    expect(reviewByOf((await getNote(n, id)).data.node)).toMatch(/^2027-01-31/);
  });

  it("R8c a rule with review_by_passed in a nest without the field: the nest then defines review_by (date) and a note can be saved with it", async () => {
    const n = await ownNest(W());
    expect((await fieldsOf(n)).some((f) => f.key === "review_by")).toBe(false);
    await makeRule(n, { due_when: { review_by_passed: true } });
    expect((await fieldsOf(n)).find((f) => f.key === "review_by"), "the nest defines review_by").toMatchObject({ type: "date" });
    const note = await addNote(n, { folder: "/ops", title: "Dated note", review_by: "2027-01-31" });
    expect(reviewByOf((await getNote(n, note.id)).data.node)).toMatch(/^2027-01-31/);
  });

  it("R8c (guard) a rule with only untouched_days does not add the field", async () => {
    const n = await ownNest(W());
    await makeRule(n);
    expect((await fieldsOf(n)).some((f) => f.key === "review_by")).toBe(false);
  });
});
