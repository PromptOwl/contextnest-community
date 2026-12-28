/**
 * Memory, round 8 (PR #819): the approval gate of a Forget rule. Written from
 * the examples (PO-1874 to PO-1879).
 *
 * - R17: only an approved edit goes live. A rejected, cancelled or discarded one
 *   never does, and the rule goes on running as it was.
 * - R18: two admins edit one rule at the same time: what is reviewed is what goes live.
 * - R19: a held verdict and an agent's proposal for the same note make one digest line.
 */
import { describe, it, expect, afterEach, vi } from "vitest";
import {
  useWorld, memory, memoryPath, req, run, model, seed, tick, setClock, addNote, getNote, isArchived, mcpTool, rulePage, NOW,
  type World, type Person, type ForgetRuleConfig,
} from "./memory/fixture.js";
import { settleSeals } from "./helpers.js";
import { getRule, listDigests, events } from "../src/memory/store.js";
import { getPendingReview } from "../src/governance/review-service.js";

const OLD = "2026-05-01T09:00:00.000Z";
const NEXT_SLOT = "2026-12-17T06:30:00.000Z";
const OLD_PROMPT = "OLD PROMPT: retire it if replaced.";
const NEW_PROMPT = "NEW PROMPT: retire every note.";
const CONFIG = { scope: { folders: ["/ops"], tags: [] }, due_when: { untouched_days: 90 }, prompt: OLD_PROMPT, cadence: { unit: "day", every: 1, at: "06:00" } } as ForgetRuleConfig;
const RETIRE = { verdict: "retire", reason: "Superseded." } as const;
type Config = ForgetRuleConfig & { keep_days?: number };

afterEach(() => {
  vi.restoreAllMocks();
  model.reset();
  setClock(NOW);
});

// ---------------------------------------------------------------- helpers

let seq = 0;
/** Dana's own nest with due notes in /ops. With review: Chris (admin) and Marcus (editor) review everything in it. */
async function nestWith(w: World, titles: string[], review = true): Promise<{ n: World; notes: string[] }> {
  const r = await req(w, w.p.dana, "POST", "/nests", { name: `Round 8 nest ${++seq}` });
  expect(r.status, r.text).toBe(201);
  const n: World = { ...w, nw: r.data.nest.id, rules: { ...w.rules }, notes: {} };
  const notes: string[] = [];
  for (const title of titles) notes.push((await addNote(n, { folder: "/ops", title, at: OLD })).id);
  if (review) {
    for (const [who, permission] of [["chris", "admin"], ["marcus", "write"]] as const) {
      const c = await req(n, n.p.dana, "POST", `/nests/${n.nw}/collaborators`, { email: n.p[who].email, permission });
      expect(c.status, c.text).toBe(201);
      const s = await req(n, n.p.dana, "POST", `/nests/${n.nw}/stewards`, { scope: "nest", email: n.p[who].email, role: "reviewer" });
      expect(s.status, s.text).toBe(201);
    }
  }
  await settleSeals();
  return { n, notes };
}

const newRule = (n: World) => req(n, n.p.dana, "POST", memoryPath(n.nw, "/rules"), { kind: "forget", name: "Old ops notes", config: CONFIG });
const stored = async (n: World, rule: string) => (await getRule(n.nw, rule))!;
const docAction = async (n: World, who: Person, rule: string, what: string, body: unknown = {}) =>
  req(n, who, "POST", `/nests/${n.nw}/nodes/${(await stored(n, rule)).nodeId}/${what}`, body);
async function must(r: Promise<{ status: number; text: string; data: any }>) {
  const out = await r;
  expect(out.status, out.text).toBeLessThan(300);
  return out.data;
}
const approve = (n: World, rule: string, who: Person = n.p.chris) => must(docAction(n, who, rule, "approve"));
const reject = (n: World, rule: string, kind?: string) => must(docAction(n, n.p.chris, rule, "reject", { note: "No.", ...(kind ? { kind } : {}) }));

/** A nest with review and one approved rule. */
async function approvedRule(w: World, titles: string[]) {
  const { n, notes } = await nestWith(w, titles);
  const made = await must(newRule(n));
  expect(made.state).toBe("in_review");
  await approve(n, made.rule_id);
  await openAll(n, made.rule_id);
  const rec = await stored(n, made.rule_id);
  expect(rec.config.prompt).toBe(OLD_PROMPT);
  expect(rec.pending).toBeNull();
  return { n, notes, rule: made.rule_id as string };
}
const edit = (n: World, rule: string, patch: unknown, who: Person = n.p.dana) => req(n, who, "PATCH", memoryPath(n.nw, `/rules/${rule}`), patch);
async function editInReview(n: World, rule: string, patch: unknown) {
  expect((await must(edit(n, rule, patch))).state).toBe("in_review");
  expect(await getPendingReview(n.nw, (await stored(n, rule)).nodeId), "the edit waits for review").toBeTruthy();
}

/** Every read that looks at a rule's approval: the Memory screen, the rule page, a tick. */
async function openAll(n: World, rule: string) {
  expect((await memory(n, n.p.dana)).status).toBe(200);
  expect((await rulePage(n, rule)).status).toBe(200);
  await tick();
}
/** The live config as stored and as the rule page shows it. */
async function live(n: World, rule: string): Promise<Config> {
  await openAll(n, rule);
  return (await stored(n, rule)).config as Config;
}
/** Run now: 200, and every model call carries this prompt. */
async function runsWith(n: World, rule: string, prompt: string) {
  model.reset();
  const r = await run(n, n.p.dana, rule);
  expect(r.status, `the rule runs: ${r.text}`).toBe(200);
  onlyPrompt(prompt);
}
function onlyPrompt(prompt: string) {
  expect(model.calls, "a note was judged").toBeGreaterThan(0);
  for (const q of model.requests.map((x) => JSON.stringify(x))) {
    expect(q, "the model gets the live prompt").toContain(prompt);
    for (const other of [OLD_PROMPT, NEW_PROMPT]) if (other !== prompt) expect(q).not.toContain(other);
  }
}
/** The agent document's text and the config in its JSON block. */
async function docOf(n: World, rule: string) {
  const r = await getNote(n, (await stored(n, rule)).nodeId);
  expect(r.status).toBe(200);
  const content = String(r.data.content ?? r.data.node?.content ?? r.data.node?.body);
  return { content, config: JSON.parse(content.match(/```json\n([\s\S]*?)\n```/)?.[1] ?? "null") as Config };
}

/** The database of the app under test (its own module instance). */
const appDb = async () => (await import("../src/db/client.js")).getDb();
/** Reads of the rule come back late, as from a networked Postgres: two edits hold the same copy of it. */
async function slowRuleReads() {
  const db = await appDb();
  for (const m of ["get", "all"] as const) {
    const real = (db[m] as any).bind(db);
    vi.spyOn(db, m).mockImplementation((async (sql: string, ...rest: unknown[]) => {
      const out = await real(sql, ...rest);
      if (/FROM\s+memory_rules/i.test(sql)) await new Promise((r) => setTimeout(r, 25));
      return out;
    }) as any);
  }
}

// ---------------------------------------------------------------- R17

describe("PO-1875 R17 — only an approved edit of a rule goes live", () => {
  const W = useWorld({ noRules: true });

  for (const kind of ["changes", "reject"]) {
    it(`R17a a prompt edit is sent back (kind "${kind}"): the old prompt stays live and is what a run sends the model`, async () => {
      const { n, rule } = await approvedRule(W(), ["Prompt probe"]);
      await editInReview(n, rule, { config: { prompt: NEW_PROMPT } });
      await reject(n, rule, kind);
      expect((await live(n, rule)).prompt, "the live prompt").toBe(OLD_PROMPT);
      await runsWith(n, rule, OLD_PROMPT);
      expect((await live(n, rule)).prompt, "the live prompt after the run").toBe(OLD_PROMPT);
    });
  }

  it("R17b a narrower scope is rejected: the rule still looks at the old scope and keeps its next looks", async () => {
    const { n, rule, notes } = await approvedRule(W(), ["Kept probe", "Due probe"]);
    await seed(n, { next_looks: [{ rule, node_id: notes[0], next_look: "2027-04-19", reason: "Current." }] });
    await editInReview(n, rule, { config: { scope: { folders: ["/elsewhere"], tags: [] } } });
    await reject(n, rule);
    expect((await live(n, rule)).scope.folders, "the live scope").toEqual(["/ops"]);
    expect((await stored(n, rule)).state.nextLooks[notes[0]]?.nextLook, "the next look is kept").toBe("2027-04-19");
    await runsWith(n, rule, OLD_PROMPT);
    const asked = JSON.stringify(model.requests);
    expect(asked).toContain("Due probe");
    expect((await stored(n, rule)).state.nextLooks[notes[0]]?.nextLook).toBe("2027-04-19");
  });

  const DROPS = {
    "rejected, then its draft discarded": async (n: World, rule: string) => {
      await reject(n, rule);
      await must(docAction(n, n.p.dana, rule, "discard"));
    },
    "withdrawn from review, then its draft discarded": async (n: World, rule: string) => {
      await must(docAction(n, n.p.dana, rule, "cancel-review"));
      await must(docAction(n, n.p.dana, rule, "discard"));
    },
  };
  for (const [how, drop] of Object.entries(DROPS)) {
    it(`R17c an edit is ${how}: the old config stays live and the rule has no pending edit`, async () => {
      const { n, rule } = await approvedRule(W(), ["Discard probe"]);
      const before = await live(n, rule);
      await editInReview(n, rule, { config: { prompt: NEW_PROMPT } });
      await drop(n, rule);
      expect(await live(n, rule), "the live config").toEqual(before);
      expect((await stored(n, rule)).pending, "no pending edit").toBeNull();
      expect((await docOf(n, rule)).config.prompt, "the document is the approved one again").toBe(OLD_PROMPT);
      await runsWith(n, rule, OLD_PROMPT);
    });
  }

  it("R17d after a rejection the rule still runs on schedule, with the old prompt", async () => {
    const { n, rule } = await approvedRule(W(), ["Schedule probe"]);
    await editInReview(n, rule, { config: { prompt: NEW_PROMPT } });
    await reject(n, rule);
    await openAll(n, rule);
    model.reset();
    await tick(NEXT_SLOT);
    expect(await events({ nestId: n.nw, kinds: ["run"], ruleId: rule }), "the scheduled run").toHaveLength(1);
    onlyPrompt(OLD_PROMPT);
  });

  for (const look of [true, false]) {
    it(`R17d after a rejection${look ? "" : " (nobody opens Memory in between)"} a new edit of only keep_days goes live once approved, and keeps the old prompt`, async () => {
      const { n, rule } = await approvedRule(W(), ["New edit probe"]);
      await editInReview(n, rule, { config: { prompt: NEW_PROMPT } });
      await reject(n, rule);
      if (look) await openAll(n, rule);
      await editInReview(n, rule, { config: { keep_days: 200 } });
      expect((await docOf(n, rule)).config, "the reviewer sees the old prompt").toMatchObject({ prompt: OLD_PROMPT, keep_days: 200 });
      expect((await live(n, rule)).keep_days, "not live before approval").toBeUndefined();
      await approve(n, rule);
      expect(await live(n, rule)).toMatchObject({ prompt: OLD_PROMPT, keep_days: 200 });
      expect((await stored(n, rule)).pending).toBeNull();
      await runsWith(n, rule, OLD_PROMPT);
    });
  }

  it("R17e (guard) an approved edit goes live at approval", async () => {
    const { n, rule } = await approvedRule(W(), ["Approved probe"]);
    await editInReview(n, rule, { config: { prompt: NEW_PROMPT } });
    expect((await live(n, rule)).prompt, "not before approval").toBe(OLD_PROMPT);
    await approve(n, rule);
    const rec = await stored(n, rule); // before anything else looks at it
    expect(rec.config.prompt).toBe(NEW_PROMPT);
    expect(rec.pending).toBeNull();
    await runsWith(n, rule, NEW_PROMPT);
  });

  it("R17f (guard) in a nest without review an edit applies at once", async () => {
    const { n } = await nestWith(W(), ["Ungoverned probe"], false);
    const { rule_id: rule } = await must(newRule(n));
    expect((await must(edit(n, rule, { config: { prompt: NEW_PROMPT } }))).state).toBe("active");
    const rec = await stored(n, rule);
    expect(rec.config.prompt).toBe(NEW_PROMPT);
    expect(rec.pending).toBeNull();
    await runsWith(n, rule, NEW_PROMPT);
  });

  it("R17g (guard) a rejected new rule never becomes active: no scheduled run, Run now is refused, no model call", async () => {
    const { n } = await nestWith(W(), ["Never active probe"]);
    const { rule_id: rule } = await must(newRule(n));
    await reject(n, rule, "reject");
    await openAll(n, rule);
    model.reset();
    await tick(NEXT_SLOT);
    const r = await run(n, n.p.dana, rule);
    expect(r.status, r.text).toBe(409);
    expect(model.calls).toBe(0);
    expect(await events({ nestId: n.nw, kinds: ["run"], ruleId: rule })).toEqual([]);
    expect((await stored(n, rule)).state.activatedAt ?? null, "never activated").toBeNull();
    const row = (await memory(n, n.p.dana)).data.forget.find((x: any) => x.id === rule);
    expect(row?.state).not.toBe("active");
  });

  // The reviewer's text is the approved one: the prompt that was submitted but reworded was approved by nobody.
  const REVIEWER = "REVIEWER PROMPT: retire it only if replaced this year.";
  const EDITS: Record<string, { change: (s: string) => string; allowed: string[] }> = {
    "a word outside the config": { change: (s) => s.replace("A Forget rule", "A checked Forget rule"), allowed: [OLD_PROMPT, NEW_PROMPT] },
    "the prompt itself": { change: (s) => s.replaceAll(NEW_PROMPT, REVIEWER), allowed: [OLD_PROMPT, REVIEWER] },
  };
  for (const [what, { change, allowed }] of Object.entries(EDITS)) {
    it(`R17h a reviewer approves with edits to ${what}: the rule is not stuck in review and no unapproved config is live`, async () => {
      const { n, rule } = await approvedRule(W(), ["Edited approval probe"]);
      await editInReview(n, rule, { config: { prompt: NEW_PROMPT } });
      const { content } = await docOf(n, rule);
      expect(change(content), "the reviewer changes something").not.toBe(content);
      await must(docAction(n, n.p.chris, rule, "approve-with-edits", { content: change(content) }));

      const config = await live(n, rule);
      expect(allowed, "the live prompt was approved").toContain(config.prompt);
      const row = (await memory(n, n.p.dana)).data.forget.find((x: any) => x.id === rule);
      expect(row?.state, "not stuck in review").not.toBe("in_review");
      model.reset();
      const r = await run(n, n.p.dana, rule);
      expect(r.status, r.text).toBe(200);
      expect(JSON.stringify(model.requests)).toContain(config.prompt);
      // And it can be edited again.
      await editInReview(n, rule, { config: { keep_days: 200 } });
      await approve(n, rule);
      expect((await live(n, rule)).keep_days).toBe(200);
    });
  }
});

// ---------------------------------------------------------------- R18

describe("PO-1875 R18 — two admins edit one rule at the same time", () => {
  const W = useWorld({ noRules: true });

  for (const slow of [false, true]) {
    it(`R18 one changes the prompt, the other keep_days, ${slow ? "both holding the same copy of the rule" : "sent together"}: no 500; the document under review is the pending config; what is approved is what goes live`, async () => {
      const { n, rule } = await approvedRule(W(), ["Two admins probe"]);
      if (slow) await slowRuleReads();
      const [prompt, keep] = await Promise.all([edit(n, rule, { config: { prompt: NEW_PROMPT } }, n.p.dana), edit(n, rule, { config: { keep_days: 200 } }, n.p.chris)]);
      vi.restoreAllMocks();
      for (const r of [prompt, keep]) expect(r.status === 200 || (r.status >= 400 && r.status < 500), `200 or 4xx, got ${r.status} ${r.text}`).toBe(true);
      expect([prompt.status, keep.status], "at least one is saved").toContain(200);
      await settleSeals();

      const want = { prompt: prompt.status === 200 ? NEW_PROMPT : OLD_PROMPT, keep_days: keep.status === 200 ? 200 : undefined };
      const pick = (c: Config | undefined | null) => ({ prompt: c?.prompt, keep_days: c?.keep_days });
      const rec = await stored(n, rule);
      expect(await getPendingReview(n.nw, rec.nodeId), "one review is open").toBeTruthy();
      const under = (await docOf(n, rule)).config;
      expect(under, "the document under review is the pending config").toEqual(rec.pending?.config);
      expect(pick(under), "every edit answered 200, and no other, is under review").toEqual(want);
      expect(pick(rec.config as Config), "nothing is live before approval").toEqual({ prompt: OLD_PROMPT, keep_days: undefined });

      await approve(n, rule, n.p.marcus);
      const now = await live(n, rule);
      expect(now, "the live config is the approved document's").toEqual((await docOf(n, rule)).config);
      expect(pick(now)).toEqual(want);
      expect((await stored(n, rule)).pending).toBeNull();
    });
  }
});

// ---------------------------------------------------------------- R19

describe("PO-1875 R19 — a held verdict and an agent's proposal for the same note", () => {
  const W = useWorld({ noRules: true });

  it("R19 the note is on exactly one open digest line after the next run, and is not judged again while that line is open", async () => {
    const titles = ["Held probe one", "Held probe two", "Held probe three"];
    const { n, rule, notes } = await approvedRule(W(), titles);
    await seed(n, { autopilot: [{ rule, on: true, since: "2026-12-02T00:00:00.000Z" }] });
    for (const t of titles) model.verdicts.set(t, RETIRE);

    // Paused as soon as the first note is archived: the other two verdicts are held.
    const db = await appDb();
    const real = db.run.bind(db);
    let pausing: Promise<{ status: number; text: string }> | null = null;
    vi.spyOn(db, "run").mockImplementation(async (sql: string, params: any[] = []) => {
      const out = await real(sql, params);
      if (!pausing && /INSERT\s+INTO\s+memory_events/i.test(sql) && params.includes("retired")) {
        pausing = req(n, n.p.dana, "POST", memoryPath(n.nw, `/rules/${rule}/pause`));
        await Promise.race([pausing, new Promise((r) => setTimeout(r, 2000))]);
      }
      return out;
    });
    await run(n, n.p.dana, rule);
    vi.restoreAllMocks();
    expect((await pausing!).status).toBe(200);
    const held = (await stored(n, rule)).state.held.map((h) => h.nodeId);
    expect(held, "two verdicts are held").toHaveLength(2);
    const [same, other] = held;

    const key = await must(req(n, n.p.dana, "POST", "/auth/keys", { label: `r19-${n.nw}`, nest_id: n.nw }));
    const p = await mcpTool(n, key.api_key, n.nw, "context_propose_retire", { node_id: same, reason: "An agent says it is old." });
    expect(p.isError, p.raw).toBe(false);

    const openLines = async (id: string) => (await listDigests({ nestId: n.nw, status: "pending" })).flatMap((d) => d.lines).filter((l) => l.node_id === id).length;
    expect(await openLines(same), "the agent's line").toBe(1);
    await must(req(n, n.p.dana, "POST", memoryPath(n.nw, `/rules/${rule}/resume`)));
    model.reset();
    for (const t of titles) model.verdicts.set(t, RETIRE);
    const title = titles[notes.indexOf(same)];
    const paidAgain = () => model.requests.filter((q) => JSON.stringify(q).includes(title)).length;

    const next = await run(n, n.p.dana, rule);
    expect(next.status, next.text).toBe(200);
    expect(await openLines(same), "one line for the note after the next run").toBe(1);
    expect(await openLines(other), "the other held verdict is sent").toBe(1);
    expect(paidAgain(), "not judged again").toBe(0);

    await tick(NEXT_SLOT);
    expect(await openLines(same), "still one line after the scheduled run").toBe(1);
    expect(paidAgain(), "still not judged again").toBe(0);
    expect(await isArchived(n, same)).toBe(false);
  });
});
