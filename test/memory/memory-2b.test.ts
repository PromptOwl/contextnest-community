/**
 * Story 2b: Hootie sets up rules and stamps review_by (EX-2b.1 to EX-2b.12).
 * Hootie's model is scripted (src/hootie/model.ts streamRound); the card, the
 * confirm and every write are the server's. Tool names Hootie uses are assumed
 * (questions.md Q11). Written blind to the implementation.
 */
import { describe, it, expect } from "vitest";
import {
  useWorld, memory, memoryPath, req, hootie, hootieChat, hootieConfirm, getNote, core, model, agentTool, jsonRequestAs,
  RULES, type World,
} from "./fixture.js";

const ACME = "Acme Logistics — contract terms";
const QUARTERLY = {
  kind: "forget",
  name: "Superseded pricing notes, quarterly",
  config: {
    scope: { folders: ["/pricing"], tags: [] },
    due_when: { untouched_days: 90, review_by_passed: true },
    prompt: "Retire anything superseded. Keep the rest.",
    cadence: { unit: "quarter", every: 1, weekday: "mon", at: "06:00" },
  },
};
const ASK = "every quarter, check pricing notes older than 90 days; retire anything superseded. also the Acme contract terms are valid until March";

const cardText = (c: any) => JSON.stringify(c ?? null);
const reviewByOf = (node: any) => node?.fields?.review_by ?? node?.custom_fields?.review_by ?? node?.frontmatter?.review_by ?? null;

function scriptTwoChanges(w: World) {
  hootie.rounds = [
    {
      text: "Here is the rule and the date.",
      calls: [
        { name: "context_memory_rules", input: { nest: w.nw, action: "create", ...QUARTERLY } },
        { name: "context_update", input: { node_id: w.notes[ACME].id, fields: { review_by: "2027-03-31" } } },
      ],
    },
  ];
}

describe("story 2b — Hootie in Northwind Ops", () => {
  const W = useWorld({
    notes: [
      { folder: "/pricing", title: "Q3 2026 pricing — Growth add-ons", at: "2026-07-01T09:00:00.000Z" },
      { folder: "/pricing", title: "Reseller margin — 25% (draft)", at: "2026-06-01T09:00:00.000Z" },
      { folder: "/pricing", title: "Q4 2026 pricing", at: "2026-09-01T09:00:00.000Z" },
      { folder: "/customers", title: ACME, at: "2026-09-01T09:00:00.000Z" },
    ],
  });
  let card: any;

  it("EX-2b.1 Dana, 16 lines left, tells Hootie the quarterly pricing rule and the Acme date: one Confirm card with 2 changes (Looks at /pricing; Due when \"Untouched for 90 days, or review_by passed\"; the prompt; \"Every quarter, first Monday, 06:00 UTC · First run Mon Jan 4, 2027\"; \"Marcus Lee, steward of /pricing\"; \"Uses the nest review budget: 25 a week · 16 left\"; review_by on \"Acme Logistics — contract terms\": Mar 31, 2027); footer \"Confirm 2 changes\" and \"Cancel\"", async () => {
    const w = W();
    scriptTwoChanges(w);
    const r = await hootieChat(w, w.p.dana, ASK);
    expect(r.status).toBe(200);
    expect(r.cards.length, r.text.slice(0, 600)).toBe(1);
    card = r.cards[0];
    expect(card.actions.length).toBe(2);
    const t = cardText(card);
    for (const s of [
      "/pricing",
      "Untouched for 90 days, or review_by passed",
      "Retire anything superseded. Keep the rest.",
      "Every quarter, first Monday, 06:00 UTC · First run Mon Jan 4, 2027",
      "Marcus Lee, steward of /pricing",
      "Uses the nest review budget: 25 a week · 16 left",
      ACME,
      "Mar 31, 2027",
      "Confirm 2 changes",
      "Cancel",
    ]) expect(t, s).toContain(s);
  });

  it("EX-2b.2 the card from EX-2b.1 is showing and nothing is confirmed: no agent document exists and the Acme note has no new review_by", async () => {
    const w = W();
    expect((await memory(w, w.p.dana)).data.forget.some((x: any) => x.name === QUARTERLY.name)).toBe(false);
    expect(reviewByOf((await getNote(w, w.notes[ACME].id)).data.node)).toBeNull();
  });

  it("EX-2b.3 Dana clicks \"Confirm 2 changes\": one Forget rule is created through POST /api/nests/nw/memory/rules and enters review; review_by = 2027-03-31 is set on the Acme note through the existing edit path; the Done card links to the rule page", async () => {
    const w = W();
    expect(card, "the card from EX-2b.1").toBeTruthy();
    const r = await hootieConfirm(w, w.p.dana, card);
    expect(r.status, r.text).toBe(200);
    const rows = (await memory(w, w.p.dana)).data.forget.filter((x: any) => x.name === QUARTERLY.name);
    expect(rows.length).toBe(1);
    expect(rows[0].state).toBe("in_review");
    expect(reviewByOf((await getNote(w, w.notes[ACME].id)).data.node)).toMatch(/^2027-03-31/);
    expect(r.text).toContain(`/setup/memory/${rows[0].id}`);
  });

  it("EX-2b.4 the card from EX-2b.1; Dana clicks Cancel: nothing is written and Hootie replies that nothing changed", async () => {
    const w = W();
    hootie.rounds = [{ text: "Here it is.", calls: [{ name: "context_memory_rules", input: { nest: w.nw, action: "create", ...QUARTERLY, name: "Cancelled rule" } }] }];
    const r = await hootieChat(w, w.p.dana, ASK);
    expect(r.cards.length).toBe(1);
    const cancel = await w.app.request("/hootie/confirm", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: w.p.dana.cookie },
      // Q11: Cancel is sent as a confirm that approves nothing.
      body: JSON.stringify({ batch: r.cards[0].batch, approve: [] }),
    });
    const text = await cancel.text();
    expect(cancel.status, text).toBe(200);
    expect(text).toMatch(/nothing (was )?changed/i);
    expect((await memory(w, w.p.dana)).data.forget.some((x: any) => x.name === "Cancelled rule")).toBe(false);
  });

  it("EX-2b.6 Dana asks Hootie to capture \"Brightline's 10% discount is valid through Feb 28\": the capture card shows \"review_by: Feb 28, 2027\" as an editable date; the note is saved with review_by 2027-02-28 only when she confirms", async () => {
    const w = W();
    const title = "Brightline 10% discount";
    hootie.rounds = [{ text: "I'll capture that.", calls: [{ name: "context_create", input: { title, content: "Brightline's 10% discount is valid through Feb 28", folder: "customers" } }] }];
    const r = await hootieChat(w, w.p.dana, "capture: Brightline's 10% discount is valid through Feb 28");
    expect(r.cards.length).toBe(1);
    expect(cardText(r.cards[0])).toContain("review_by: Feb 28, 2027");
    expect(cardText(r.cards[0])).toContain("2027-02-28");
    const search = await jsonRequestAs(w, w.p.dana, "GET", `/nests/${w.nw}/search?q=Brightline`);
    expect(JSON.stringify(search.data)).not.toContain(title);
    const ok = await hootieConfirm(w, w.p.dana, r.cards[0]);
    expect(ok.status, ok.text).toBe(200);
    const id = JSON.stringify(ok.data).match(/nodes\/customers\/[a-z0-9-]+/)?.[0];
    expect(id, ok.text).toBeTruthy();
    expect(reviewByOf((await getNote(w, id!)).data.node)).toMatch(/^2027-02-28/);
  });

  it("EX-2b.7 Dana asks Hootie to capture \"Brightline prefers email for a while\": resolveReviewBy returns no date; the card shows \"No end date found. Add one?\" with an empty date; nothing is stamped unless she fills it", async () => {
    const { resolveReviewBy } = await core();
    expect(resolveReviewBy("Brightline prefers email for a while", "2026-12-16", "UTC")).toBeNull();
    const w = W();
    hootie.rounds = [{ text: "Capturing.", calls: [{ name: "context_create", input: { title: "Brightline contact preference", content: "Brightline prefers email for a while", folder: "customers" } }] }];
    const r = await hootieChat(w, w.p.dana, "capture: Brightline prefers email for a while");
    expect(r.cards.length).toBe(1);
    expect(cardText(r.cards[0])).toContain("No end date found. Add one?");
    const ok = await hootieConfirm(w, w.p.dana, r.cards[0]);
    const id = JSON.stringify(ok.data).match(/nodes\/customers\/[a-z0-9-]+/)?.[0];
    expect(id, ok.text).toBeTruthy();
    expect(reviewByOf((await getNote(w, id!)).data.node)).toBeNull();
  });

  it("EX-2b.8 Tom (editor) asks Hootie \"set up a rule to forget old meeting notes\": Hootie replies \"I can't set this up for you: only owners and admins add or change rules in Northwind Ops, and you're an editor.\"; no Confirm card; no agent document", async () => {
    const w = W();
    hootie.rounds = [{ text: "", calls: [{ name: "context_memory_rules", input: { nest: w.nw, action: "create", kind: "forget", name: "Old meeting notes", config: RULES.F3.config } }] }];
    const r = await hootieChat(w, w.p.tom, "set up a rule to forget old meeting notes");
    expect(r.cards).toEqual([]);
    expect(r.text).toContain("I can't set this up for you: only owners and admins add or change rules in Northwind Ops, and you're an editor.");
    expect((await memory(w, w.p.dana)).data.forget.some((x: any) => x.name === "Old meeting notes")).toBe(false);
  });

  it("EX-2b.10 the card from EX-2b.1; Dana clicks \"Show 3 sample verdicts\": 3 real notes — Retire \"Q3 2026 pricing — Growth add-ons\" (Superseded by \"Q4 2026 pricing\"), Retire \"Reseller margin — 25% (draft)\", Keep \"Q4 2026 pricing\" (Current. Nothing supersedes it.); no Refresh or Merge; nothing written", async () => {
    const w = W();
    model.verdicts.set("Q3 2026 pricing — Growth add-ons", { verdict: "retire", reason: 'Superseded by "Q4 2026 pricing"', newerNodeId: w.notes["Q4 2026 pricing"].id });
    model.verdicts.set("Reseller margin — 25% (draft)", { verdict: "retire", reason: "A draft that never shipped." });
    model.verdicts.set("Q4 2026 pricing", { verdict: "keep", reason: "Current. Nothing supersedes it." });
    const before = (await memory(w, w.p.dana)).data;
    const r = await req(w, w.p.dana, "POST", memoryPath(w.nw, "/preview"), { draft: QUARTERLY.config, sample_size: 3 });
    expect(r.status, r.text).toBe(200);
    const byTitle = Object.fromEntries(r.data.samples.map((s: any) => [s.title, s]));
    expect(Object.keys(byTitle).sort()).toEqual(["Q3 2026 pricing — Growth add-ons", "Q4 2026 pricing", "Reseller margin — 25% (draft)"]);
    expect(byTitle["Q3 2026 pricing — Growth add-ons"].verdict).toBe("retire");
    expect(byTitle["Q3 2026 pricing — Growth add-ons"].reason).toContain('Superseded by "Q4 2026 pricing"');
    expect(byTitle["Reseller margin — 25% (draft)"].verdict).toBe("retire");
    expect(byTitle["Q4 2026 pricing"].verdict).toBe("keep");
    expect(byTitle["Q4 2026 pricing"].reason).toBe("Current. Nothing supersedes it.");
    for (const s of r.data.samples) expect(["retire", "keep"]).toContain(s.verdict);
    const after = (await memory(w, w.p.dana)).data;
    expect(after.forget.length).toBe(before.forget.length);
    expect(after.settings.used_this_week).toBe(before.settings.used_this_week);
  });

  it("EX-2b.11 Dana confirms the card from EX-2b.1 and the save fails: the card stays open with \"Couldn't save. Nothing was changed. Try again.\"; neither the rule nor the review_by change is written (both apply together or not at all)", async () => {
    const w = W();
    // The rule change is made to fail by archiving the note the second change targets
    // before the confirm (questions.md Q12: a 500 cannot be forced blind).
    const target = w.notes["Reseller margin — 25% (draft)"].id;
    hootie.rounds = [{
      text: "Two changes.",
      calls: [
        { name: "context_memory_rules", input: { nest: w.nw, action: "create", ...QUARTERLY, name: "Atomic rule" } },
        { name: "context_update", input: { node_id: target, fields: { review_by: "2027-03-31" } } },
      ],
    }];
    const r = await hootieChat(w, w.p.dana, ASK + " Also, the Reseller margin — 25% (draft) note is valid until March.");
    expect(r.cards.length).toBe(1);
    await jsonRequestAs(w, w.p.dana, "POST", `/nests/${w.nw}/nodes/${target}/archive`, {});
    const ok = await hootieConfirm(w, w.p.dana, r.cards[0]);
    expect(ok.text).toContain("Couldn't save. Nothing was changed. Try again.");
    expect((await memory(w, w.p.dana)).data.forget.some((x: any) => x.name === "Atomic rule")).toBe(false);
  });

  it("EX-2b.12 an agent with key k-owner calls propose_new for \"Acme 2027 contract summary\" with review_by \"2027-01-31\": the proposal carries custom field review_by = 2027-01-31; after approval the note has review_by 2027-01-31", async () => {
    const w = W();
    const r = await agentTool(w, w.keys.owner, "propose_new", { title: "Acme 2027 contract summary", content: "Summary of the 2027 Acme contract.", folder: "customers", review_by: "2027-01-31" });
    expect(r.isError, r.raw).toBe(false);
    expect(r.raw).toContain("2027-01-31");
    const id = r.raw.match(/nodes\/customers\/acme-2027-contract-summary[a-z0-9-]*/)?.[0] ?? "nodes/customers/acme-2027-contract-summary";
    const approve = await jsonRequestAs(w, w.p.chris, "POST", `/nests/${w.nw}/nodes/${id}/approve`, {});
    expect(approve.status, JSON.stringify(approve.data)).toBeLessThan(300);
    expect(reviewByOf((await getNote(w, id)).data.node)).toMatch(/^2027-01-31/);
  });
});

describe("story 2b — pure core", () => {
  it("EX-2b.5 resolveReviewBy in UTC: \"valid until March\" on 2026-12-16 → 2027-03-31, on 2026-04-10 → 2027-03-31, on 2026-03-05 → 2026-03-31; \"for 6 months\" on 2026-12-16 → 2027-06-16", async () => {
    const { resolveReviewBy } = await core();
    expect(resolveReviewBy("valid until March", "2026-12-16", "UTC")).toBe("2027-03-31");
    expect(resolveReviewBy("valid until March", "2026-04-10", "UTC")).toBe("2027-03-31");
    expect(resolveReviewBy("valid until March", "2026-03-05", "UTC")).toBe("2026-03-31");
    expect(resolveReviewBy("for 6 months", "2026-12-16", "UTC")).toBe("2027-06-16");
  });
});

describe("story 2b — starter in Fresh Ops", () => {
  const notes = Array.from({ length: 12 }, (_, i) => ({ folder: "/ops", title: `Expired rota ${i + 1}`, at: "2026-10-01T09:00:00.000Z", review_by: "2026-11-30" }));
  const W = useWorld({ noRules: true, nestName: "Fresh Ops", notes });

  it("EX-2b.9 Dana of \"Fresh Ops\" (12 notes past review_by, N = 25, 0 used) clicks \"Set up with Hootie\" on \"Watch expired review_by dates\": one Confirm card — Due when \"review_by date has passed\"; the starter prompt; \"Daily 06:00 UTC\"; \"12 match\"; Reviewer \"The steward of each note's folder, falling back to Dana Whitfield\"; Budget \"25 a week · 25 left\"", async () => {
    const w = W();
    const starter = (await memory(w, w.p.dana)).data?.starters?.find((s: any) => JSON.stringify(s).includes("Watch expired review_by dates"));
    expect(starter, "the starter").toBeTruthy();
    hootie.rounds = [{ text: "Here is the starter.", calls: [{ name: "context_memory_rules", input: { nest: w.nw, action: "create", kind: "forget", name: "Watch expired review_by dates", config: starter.config } }] }];
    const r = await hootieChat(w, w.p.dana, "Set up with Hootie: Watch expired review_by dates", { memory_starter: starter.id });
    expect(r.cards.length).toBe(1);
    const t = cardText(r.cards[0]);
    for (const s of [
      "review_by date has passed",
      "Retire a note whose review_by has passed if a newer note replaces it. Otherwise ask its owner to refresh it.",
      "Daily 06:00 UTC",
      "12 match",
      "The steward of each note's folder, falling back to Dana Whitfield",
      "25 a week · 25 left",
    ]) expect(t, s).toContain(s);
  });
});
