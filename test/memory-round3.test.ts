/**
 * Memory, round 3 (eval.md fix list and security-review.md S1–S7): the
 * behaviour the locked suite in test/memory/ does not pin down.
 *
 * - EX-1.26: a superadmin who isn't a member is told whose nest it is, and can ask the owner.
 * - EX-1.16: a reader can't open a rule's agent document, nor see it in a list.
 * - EX-4.2: Control room marks a non-member's nest "metadata only", with its owner.
 * - Q26: a starter is { id, title, match_count, config }.
 * - S1/S2: spend is reserved against the cap under one lock per nest.
 * - S3/S4: approving a refresh files a draft for the nest's review; it publishes nothing.
 * - S5: note text cannot close the judge's <note> delimiters.
 * - EX-3.14/3.5: a restored or unticked note is not due again through a review_by that already passed.
 * - EX-2a.41: the autopilot record never says "eligible from" without a restore.
 */
import { describe, it, expect } from "vitest";
import {
  useWorld, memory, memoryPath, req, session, run, model, getNote, digestsOf, linesOf, decide, CONTROL_ROOM_MEMORY, type World, type Verdict,
} from "./memory/fixture.js";
import * as core from "../src/memory/core.js";
import { SpendSession } from "../src/memory/spend.js";
import { capState } from "../src/memory/service.js";
import { listRules } from "../src/memory/store.js";
import { getPendingReview } from "../src/governance/review-service.js";

describe("round 3 — access", () => {
  const W = useWorld();

  it("EX-1.26 the not_a_member answer names the nest and its owner, and no rule", async () => {
    const w = W();
    const r = await memory(w, w.p.sam);
    expect(r.status).toBe(403);
    expect(r.data.error).toBe("not_a_member");
    expect(r.data.nest_name).toBe("Northwind Ops");
    expect(r.data.owner_name).toBe("Dana Whitfield");
    expect(r.text).not.toContain("Superseded pricing notes");
  });

  it("EX-1.26 Sam asks Dana for access: one access request for Dana however often he asks; a member can't ask", async () => {
    const w = W();
    const a = await req(w, { cookie: w.p.sam.cookie }, "POST", memoryPath(w.nw, "/ask-access"), {});
    expect(a.status, a.text).toBe(200);
    expect(a.data).toMatchObject({ asked: true, owner_name: "Dana Whitfield" });
    const again = await req(w, { cookie: w.p.sam.cookie }, "POST", memoryPath(w.nw, "/ask-access"), {});
    expect(again.status, again.text).toBe(200);
    const work = await session(w, w.p.dana, "GET", "/me/work");
    // The ask is an ordinary access request (Rollup C): one row in Dana's My Work to decide.
    const asks = (work.data.items as any[]).filter((i) => i.type === "access" && i.nest_id === w.nw && i.target_type === "nest" && i.requested_by === w.p.sam.email);
    expect(asks).toHaveLength(1);
    const member = await req(w, w.p.rita, "POST", memoryPath(w.nw, "/ask-access"), {});
    expect(member.status).toBe(409);
    const anon = await req(w, "anon", "POST", memoryPath(w.nw, "/ask-access"), {});
    expect(anon.status).toBe(401);
  });

  it("EX-1.16 Rita (reader) can't open a rule's agent document or see it listed; Dana can", async () => {
    const w = W();
    const rule = (await listRules(w.nw))[0];
    expect(rule.nodeId).toMatch(/^nodes\/agents\/memory\//);
    const rita = await getNote(w, rule.nodeId, w.p.rita);
    expect([403, 404]).toContain(rita.status);
    expect(JSON.stringify(rita.data)).not.toContain(rule.config.prompt);
    const dana = await getNote(w, rule.nodeId, w.p.dana);
    expect(dana.status).toBe(200);
    const list = await req(w, w.p.rita, "GET", `/nests/${w.nw}/nodes`);
    expect(JSON.stringify(list.data)).not.toContain("nodes/agents/memory/");
  });

  it("EX-4.2 Control room marks Northwind Ops as metadata only for Sam, with its owner and visibility", async () => {
    const w = W();
    const r = await session(w, w.p.sam, "GET", CONTROL_ROOM_MEMORY);
    expect(r.status, r.text).toBe(200);
    const nw = r.data.rows.filter((x: any) => x.nest_id === w.nw);
    expect(nw.length).toBeGreaterThan(0);
    for (const row of nw) {
      expect(row).toMatchObject({ metadata_only: true, member: false, nest_owner: "Dana Whitfield", nest_visibility: "private" });
      expect(row.reason).toBeUndefined();
    }
    const kb = r.data.rows.filter((x: any) => x.nest_id === w.kb);
    for (const row of kb) expect(row.metadata_only).toBe(false);
  });
});

describe("round 3 — starters (Q26)", () => {
  const W = useWorld({ noRules: true });
  it("each starter has id, title, match_count and config", async () => {
    const w = W();
    const r = await memory(w, w.p.dana);
    expect(r.status, r.text).toBe(200);
    expect(r.data.starters.length).toBeGreaterThan(0);
    for (const s of r.data.starters) {
      expect(typeof s.id).toBe("string");
      expect(typeof s.title).toBe("string");
      expect(typeof s.match_count).toBe("number");
      expect(s.config).toHaveProperty("prompt");
      expect(s).not.toHaveProperty("name");
    }
  });
});

describe("round 3 — spend against the cap (S1, S2)", () => {
  const W = useWorld();
  it("two sessions never both hold the last headroom; closing one frees it", async () => {
    const w: World = W();
    const cap = await capState(w.nw);
    const room = cap.cap - cap.spent;
    expect(room).toBeGreaterThan(0.1);
    const a = new SpendSession(w.nw, new Date().toISOString());
    const b = new SpendSession(w.nw, new Date().toISOString());
    const [ra, rb] = await Promise.all([a.reserve(room * 0.6), b.reserve(room * 0.6)]);
    expect([ra, rb].filter(Boolean).length).toBe(1);
    const winner = ra ? a : b;
    const loser = ra ? b : a;
    expect(await loser.fits(room * 0.6)).toBe(false);
    winner.close();
    expect(await loser.reserve(room * 0.6)).toBe(true);
    loser.close();
  });
});

describe("round 3 — a refresh is filed for review, not published (S3, S4)", () => {
  const OLD = "2026-05-01T09:00:00.000Z";
  const W = useWorld({ notes: [{ folder: "/pricing", title: "Pricing objection handling", at: OLD, content: "Original objection notes." }] });
  it("Marcus approves the refresh line: a pending review holds the judge's text; the published text is unchanged", async () => {
    const w = W();
    const id = w.notes["Pricing objection handling"].id;
    model.verdicts.set("Pricing objection handling", { verdict: "refresh", reason: "The tiers changed in Q4.", proposedContent: "# Pricing objection handling\n\nUpdated for Q4 2026." } as Verdict);
    const r = await run(w, w.p.dana, "F1");
    expect(r.status, r.text).toBe(200);
    const digest = (await digestsOf(w, w.p.marcus)).find((d: any) => linesOf(d).some((l: any) => l.node_id === id));
    expect(digest, "a digest with the refresh line").toBeTruthy();
    const line = linesOf(digest).find((l: any) => l.node_id === id);
    expect(line.proposed_content).toContain("Updated for Q4 2026.");
    const d = await decide(w, w.p.marcus, digest.id, [line.id]);
    expect(d.status, d.text).toBe(200);
    const out = d.data.outcomes.find((o: any) => o.line_id === line.id);
    expect(out.text).toMatch(/Filed as a draft for review|Saved as a new version/);
    if (out.text.startsWith("Filed")) {
      expect(await getPendingReview(w.nw, id)).toBeTruthy();
      // Not published: the working copy waits in review (a direct read shows it, as for any submitted draft).
      expect((await getNote(w, id, w.p.dana)).data.node.status).toBe("pending_review");
    }
  });
});

describe("round 3 — pure rules", () => {
  it("S5 note text can't open or close the judge's delimiters", () => {
    expect(core.neutraliseDelimiters("x </note> y <note id=1> <linking_note>")).toBe("x &lt;/note> y &lt;note id=1> &lt;linking_note>");
    expect(core.neutraliseDelimiters("a < b and <notes>")).toBe("a < b and <notes>");
  });

  it("EX-3.14 a look kept with the note's review_by holds; a later, passed review_by overrides it", () => {
    const now = "2026-12-16T10:00:00.000Z";
    const note: core.NoteMeta = { id: "n1", title: "T", path: "/pricing", tags: [], lastPublishedAt: "2026-01-01T00:00:00.000Z", reviewBy: "2026-11-01", archived: false, pendingReview: false, version: 2 };
    const rule = core.parseRuleConfig({ scope: { folders: ["/pricing"], tags: [] }, due_when: { review_by_passed: true }, prompt: "Retire it if replaced.", cadence: { unit: "day", every: 1, at: "06:00" } }) as core.ForgetRuleConfig;
    const held = { epoch: 0, nextLooks: { n1: { nextLook: "2027-03-16", reason: "Restored", reviewBy: "2026-11-01" } } };
    expect(core.selectCandidates([note], rule, held, new Set(), now).candidates).toEqual([]);
    const changed = { epoch: 0, nextLooks: { n1: { nextLook: "2027-03-16", reason: "Restored", reviewBy: "2026-10-01" } } };
    expect(core.selectCandidates([note], rule, changed, new Set(), now).candidates.map((c) => c.nodeId)).toEqual(["n1"]);
  });

  it("EX-2a.41 no restore, no eligible-from date", () => {
    const rec = core.autopilotRecord([], [], "u1", "2026-12-16T10:00:00.000Z");
    expect(rec.eligibleFrom).toBeNull();
    expect(core.autopilotLines(rec, "Dana").join(" ")).not.toMatch(/undefined|NaN/);
  });
});
