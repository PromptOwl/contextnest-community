/**
 * Memory, round 9 (PR #819): the approval gate of a Forget rule, part two.
 * Written from the examples (PO-1874 to PO-1879).
 *
 * - R20: an edit that was sent back, rejected or withdrawn, then resubmitted unchanged and approved, goes live.
 * - R21: a new rule approved with the reviewer's own wording never runs the wording it was submitted with.
 */
import { describe, it, expect, afterEach } from "vitest";
import {
  useWorld, memory, memoryPath, req, run, model, tick, setClock, addNote, getNote, rulePage, NOW,
  type World, type Person, type ForgetRuleConfig,
} from "./memory/fixture.js";
import { settleSeals } from "./helpers.js";
import { getRule } from "../src/memory/store.js";
import { getPendingReview } from "../src/governance/review-service.js";

const OLD = "2026-05-01T09:00:00.000Z";
const NEXT_SLOT = "2026-12-17T06:30:00.000Z";
const BASE = "BASE PROMPT: retire it if replaced.";
const NEW = "NEW PROMPT: retire every note.";
const SECOND = "SECOND PROMPT: retire it if nobody reads it.";
const REVIEWER = "REVIEWER PROMPT: retire it only if replaced this year.";
const FINAL = "FINAL PROMPT: retire it if it is a duplicate.";
const PROMPTS = [BASE, NEW, SECOND, REVIEWER, FINAL];
const CONFIG = { scope: { folders: ["/ops"], tags: [] }, due_when: { untouched_days: 90 }, prompt: BASE, cadence: { unit: "day", every: 1, at: "06:00" } } as ForgetRuleConfig;
type Config = ForgetRuleConfig & { keep_days?: number };

afterEach(() => {
  model.reset();
  setClock(NOW);
});

// ---------------------------------------------------------------- helpers

let seq = 0;
/** Dana's own nest with review on: Chris (admin) reviews everything in it. */
async function governedNest(w: World): Promise<World> {
  const r = await req(w, w.p.dana, "POST", "/nests", { name: `Round 9 nest ${++seq}` });
  expect(r.status, r.text).toBe(201);
  const n: World = { ...w, nw: r.data.nest.id, rules: { ...w.rules }, notes: {} };
  await must(req(n, n.p.dana, "POST", `/nests/${n.nw}/collaborators`, { email: n.p.chris.email, permission: "admin" }));
  await must(req(n, n.p.dana, "POST", `/nests/${n.nw}/stewards`, { scope: "nest", email: n.p.chris.email, role: "reviewer" }));
  return n;
}
async function must(r: Promise<{ status: number; text: string; data: any }>) {
  const out = await r;
  expect(out.status, out.text).toBeLessThan(300);
  return out.data;
}
const stored = async (n: World, rule: string) => (await getRule(n.nw, rule))!;
const docAction = async (n: World, who: Person, rule: string, what: string, body: unknown = {}) =>
  must(req(n, who, "POST", `/nests/${n.nw}/nodes/${(await stored(n, rule)).nodeId}/${what}`, body));
const approve = (n: World, rule: string) => docAction(n, n.p.chris, rule, "approve");
const underReview = async (n: World, rule: string) => !!(await getPendingReview(n.nw, (await stored(n, rule)).nodeId));

async function newRule(n: World): Promise<string> {
  const made = await must(req(n, n.p.dana, "POST", memoryPath(n.nw, "/rules"), { kind: "forget", name: "Old ops notes", config: CONFIG }));
  expect(made.state).toBe("in_review");
  return made.rule_id;
}
async function edit(n: World, rule: string, config: Partial<Config>) {
  const r = await must(req(n, n.p.dana, "PATCH", memoryPath(n.nw, `/rules/${rule}`), { config }));
  expect(r.state).toBe("in_review");
  expect(await underReview(n, rule), "the edit waits for review").toBe(true);
}
const openMemory = async (n: World, rule: string) => {
  expect((await memory(n, n.p.dana)).status).toBe(200);
  expect((await rulePage(n, rule)).status).toBe(200);
};
const rowOf = async (n: World, rule: string) => (await memory(n, n.p.dana)).data.forget.find((x: any) => x.id === rule);
/** The text of the agent document as it stands. */
async function docText(n: World, rule: string): Promise<string> {
  const r = await getNote(n, (await stored(n, rule)).nodeId);
  expect(r.status).toBe(200);
  return String(r.data.content ?? r.data.node?.content ?? r.data.node?.body);
}

/** The prompts the model has been sent since the last reset. */
const sent = () => PROMPTS.filter((p) => model.requests.some((q) => JSON.stringify(q).includes(p)));
/** A new due note, so there is something to judge. */
let due = 0;
async function dueNote(n: World) {
  await addNote(n, { folder: "/ops", title: `Due note ${++due}`, at: OLD });
  await settleSeals();
  model.reset();
}
async function runsWith(n: World, rule: string, prompt: string) {
  await dueNote(n);
  const r = await run(n, n.p.dana, rule);
  expect(r.status, `the rule runs: ${r.text}`).toBe(200);
  expect(sent(), "the prompt the model is sent").toEqual([prompt]);
}

// ---------------------------------------------------------------- R20

describe("PO-1875 R20 — a closed edit, resubmitted and approved", () => {
  const W = useWorld({ noRules: true });

  async function liveRule() {
    const n = await governedNest(W());
    const rule = await newRule(n);
    await approve(n, rule);
    await openMemory(n, rule);
    expect((await stored(n, rule)).config.prompt).toBe(BASE);
    return { n, rule };
  }
  const sendBack = (n: World, rule: string) => docAction(n, n.p.chris, rule, "reject", { note: "Please check.", kind: "changes" });
  const CLOSE: Record<string, (n: World, rule: string) => Promise<unknown>> = {
    "sent back": sendBack,
    rejected: (n, rule) => docAction(n, n.p.chris, rule, "reject", { note: "No.", kind: "reject" }),
    withdrawn: (n, rule) => docAction(n, n.p.dana, rule, "cancel-review"),
  };
  const BETWEEN: Record<string, (n: World, rule: string) => Promise<unknown>> = {
    "Memory is opened": openMemory,
    "only a scheduler tick runs": () => tick(),
  };

  for (const [how, close] of Object.entries(CLOSE)) {
    for (const [what, between] of Object.entries(BETWEEN)) {
      it(`R20 an edit is ${how}, ${what}: BASE is live with no pending edit; the same draft resubmitted and approved makes NEW live`, async () => {
        const { n, rule } = await liveRule();
        await edit(n, rule, { prompt: NEW });
        await close(n, rule);
        expect(await underReview(n, rule)).toBe(false);
        await between(n, rule);

        const rec = await stored(n, rule);
        expect(rec.config.prompt, "BASE is live").toBe(BASE);
        expect(rec.pending, "no pending edit").toBeNull();
        await runsWith(n, rule, BASE);

        await docAction(n, n.p.dana, rule, "submit-review");
        expect(await underReview(n, rule), "the same draft is in review again").toBe(true);
        expect(await docText(n, rule)).toContain(NEW);
        expect((await stored(n, rule)).config.prompt, "not live before approval").toBe(BASE);
        await approve(n, rule);
        await between(n, rule);

        expect((await stored(n, rule)).config.prompt, "NEW is live after approval").toBe(NEW);
        expect((await stored(n, rule)).pending).toBeNull();
        await runsWith(n, rule, NEW);
      });
    }
  }

  it("R20b (guard) sent back, then a different edit (only keep_days) is saved and approved: the prompt is BASE, never NEW", async () => {
    const { n, rule } = await liveRule();
    await edit(n, rule, { prompt: NEW });
    await sendBack(n, rule);
    await openMemory(n, rule);
    await edit(n, rule, { keep_days: 200 });
    expect(await docText(n, rule), "NEW is not under review").not.toContain(NEW);
    await approve(n, rule);
    await openMemory(n, rule);
    expect((await stored(n, rule)).config).toMatchObject({ prompt: BASE, keep_days: 200 });
    await runsWith(n, rule, BASE);
  });

  it("R20d sent back, resubmitted, then keep_days is edited during that review: both edits are under review, and both go live", async () => {
    const { n, rule } = await liveRule();
    await edit(n, rule, { prompt: NEW });
    await sendBack(n, rule);
    await openMemory(n, rule);
    await docAction(n, n.p.dana, rule, "submit-review");
    await openMemory(n, rule);
    expect((await stored(n, rule)).pending?.config.prompt, "the resubmitted edit shows as pending").toBe(NEW);
    await edit(n, rule, { keep_days: 200 });
    expect(await docText(n, rule), "NEW is still under review").toContain(NEW);
    await approve(n, rule);
    await openMemory(n, rule);
    expect((await stored(n, rule)).config).toMatchObject({ prompt: NEW, keep_days: 200 });
    await runsWith(n, rule, NEW);
  });

  it("R20c (guard) sent back and never resubmitted: BASE stays live through several ticks and Memory reads", async () => {
    const { n, rule } = await liveRule();
    await edit(n, rule, { prompt: NEW });
    await sendBack(n, rule);
    await dueNote(n);
    for (const at of [NOW, NEXT_SLOT, "2026-12-18T06:30:00.000Z", "2026-12-19T06:30:00.000Z"]) {
      await tick(at);
      await openMemory(n, rule);
      const rec = await stored(n, rule);
      expect(rec.config.prompt, at).toBe(BASE);
      expect(rec.pending, at).toBeNull();
    }
    expect(sent(), "the scheduled runs send BASE only").toEqual([BASE]);
  });
});

// ---------------------------------------------------------------- R21

describe("PO-1875 R21 — a new rule's first approval", () => {
  const W = useWorld({ noRules: true });

  /** Dana's own edit of her rule before anyone reviewed it. */
  async function secondDraft(n: World, rule: string) {
    await edit(n, rule, { prompt: SECOND });
    expect(await docText(n, rule)).toContain(SECOND);
  }

  /** Chris approves with edits: every mention of the submitted prompt becomes his own. */
  async function approveReworded(n: World, rule: string, submitted: string) {
    const text = await docText(n, rule);
    expect(text).toContain(submitted);
    await docAction(n, n.p.chris, rule, "approve-with-edits", { content: text.replaceAll(submitted, REVIEWER) });
    const approved = await docText(n, rule);
    expect(approved).toContain(REVIEWER);
    for (const p of [BASE, SECOND]) expect(approved).not.toContain(p);
  }

  /** Active with the approved wording, or not active at all; never a wording the approved document doesn't have. */
  async function onlyApprovedWording(n: World, rule: string) {
    await dueNote(n);
    await tick(NEXT_SLOT);
    await run(n, n.p.dana, rule);
    expect(sent().filter((p) => p !== REVIEWER), "prompts sent that are not in the approved document").toEqual([]);
    if ((await rowOf(n, rule)).state === "active") expect((await stored(n, rule)).config.prompt, "the live prompt is the approved one").toBe(REVIEWER);
    setClock(NOW);
  }

  async function finalEditWorks(n: World, rule: string) {
    await edit(n, rule, { prompt: FINAL });
    expect(await docText(n, rule)).toContain(FINAL);
    await approve(n, rule);
    await openMemory(n, rule);
    expect((await stored(n, rule)).config.prompt, "FINAL is live").toBe(FINAL);
    expect((await rowOf(n, rule)).state).toBe("active");
    await runsWith(n, rule, FINAL);
  }

  it("R21a a new rule is approved with the reviewer's own prompt: BASE is never live or sent; a later edit to FINAL, approved, is active and runs", async () => {
    const n = await governedNest(W());
    const rule = await newRule(n);
    await approveReworded(n, rule, BASE);
    await onlyApprovedWording(n, rule);
    await finalEditWorks(n, rule);
  });

  it("R21b a new rule is edited to SECOND, then approved with the reviewer's own prompt: neither BASE nor SECOND is live or sent; a later edit to FINAL, approved, is active and runs", async () => {
    const n = await governedNest(W());
    const rule = await newRule(n);
    await secondDraft(n, rule);
    await approveReworded(n, rule, SECOND);
    await onlyApprovedWording(n, rule);
    await finalEditWorks(n, rule);
  });

  it("R21c (guard) a new rule approved as submitted is active and runs", async () => {
    const n = await governedNest(W());
    const rule = await newRule(n);
    await approve(n, rule);
    expect((await rowOf(n, rule)).state).toBe("active");
    await runsWith(n, rule, BASE);
  });

  it("R21d (guard) a new rule edited by its author before review, then approved as submitted, is active with the edited prompt", async () => {
    const n = await governedNest(W());
    const rule = await newRule(n);
    await secondDraft(n, rule);
    await approve(n, rule);
    expect((await rowOf(n, rule)).state).toBe("active");
    expect((await stored(n, rule)).config.prompt).toBe(SECOND);
    await runsWith(n, rule, SECOND);
  });
});
