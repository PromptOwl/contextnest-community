/**
 * UI logic for self-hosted pays for itself (S2 out of credits, S5 seat copy,
 * S6 Buy Self-Hosted, S4 EX-7 Buy seats). Pure functions in license-messages.ts;
 * the copy must equal the server's (src/shared/credits-copy.ts).
 * Contract: .claude/scratch/contract.md.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";
import type { AdminLicense } from "./api";
import * as messages from "./license-messages";

const m = messages as any;
const TOP_UP = "https://app.promptowl.ai/billing/top-up?k=wxyz";
const BUY = "https://app.promptowl.ai/community-license?plan=self-hosted&key=wxyz";
const SEAT_LINE = "$10 a seat for everyone with access to your private nests. AI agents and public nests are free.";
const ROOT = join(__dirname, "..", "..", "..");

function lic(over: Record<string, unknown> = {}): AdminLicense {
  return {
    valid: true,
    tier: "team",
    org: "Acme",
    owner_email: "owner@acme.com",
    suspended: false,
    suspended_reason: null,
    trial: false,
    expires_at: null,
    days_left: null,
    reason: null,
    grace_ends_at: null,
    contact: { url: "https://example.com/talk", email: "sales@example.com" },
    seats: { licensed: 30, used: 12, over_limit: false, at_limit: false },
    pending_rejections: 0,
    last_checked_at: null,
    plan: "self_hosted",
    manage_url: BUY,
    credits: null,
    ...over,
  } as unknown as AdminLicense;
}
const wallet = (over: Record<string, unknown> = {}) => ({ balance: 3, low: false, empty: false, top_up_url: TOP_UP, ...over });

describe("S2: the out-of-credits copy is the server's", () => {
  it("S2 copy: OUT_OF_CREDITS_ADMIN / OUT_OF_CREDITS_MEMBER equal src/shared/credits-copy.ts", async () => {
    const serverCopy = await import("../../../src/shared/credits-copy");
    expect(m.OUT_OF_CREDITS_ADMIN).toBe((serverCopy as any).OUT_OF_CREDITS_ADMIN);
    expect(m.OUT_OF_CREDITS_MEMBER).toBe((serverCopy as any).OUT_OF_CREDITS_MEMBER);
    expect(m.OUT_OF_CREDITS_ADMIN).toBe("This server has used all its PromptOwl credits. Top up to keep using AI. Nothing else is wrong.");
    expect(m.OUT_OF_CREDITS_MEMBER).toBe("AI is paused on this server until your admin adds credits. They've been told.");
  });
});

describe("S2 EX-1/2/3: the refusal a person sees", () => {
  it("S2 EX-1: an admin's 402 shows the message with Top up and Turn on auto top-up, both to top_up_url", () => {
    const n = m.outOfCreditsActions({ code: "out_of_credits", error: m.OUT_OF_CREDITS_ADMIN, top_up_url: TOP_UP });
    expect(n.message).toBe(m.OUT_OF_CREDITS_ADMIN);
    expect(n.actions.map((a: any) => a.label)).toEqual(["Top up", "Turn on auto top-up"]);
    for (const a of n.actions) expect(a.url).toBe(TOP_UP);
  });

  it("S2 EX-3: Top up opens top_up_url in a new tab", () => {
    const n = m.outOfCreditsActions({ code: "out_of_credits", error: m.OUT_OF_CREDITS_ADMIN, top_up_url: TOP_UP });
    expect(n.actions[0]).toMatchObject({ label: "Top up", url: TOP_UP, target: "_blank" });
  });

  it("S2 EX-2 (denied): anyone else sees the member message only, no buttons", () => {
    const n = m.outOfCreditsActions({ code: "out_of_credits", error: m.OUT_OF_CREDITS_MEMBER });
    expect(n.message).toBe(m.OUT_OF_CREDITS_MEMBER);
    expect(n.actions).toEqual([]);
  });

  it("S2 EX-2 (denied): a non-http top_up_url is never offered as a button", () => {
    const n = m.outOfCreditsActions({ code: "out_of_credits", error: m.OUT_OF_CREDITS_ADMIN, top_up_url: "javascript:alert(1)" });
    expect(n.actions).toEqual([]);
  });

  it("S2: anything that is not out_of_credits is not handled here", () => {
    expect(m.outOfCreditsActions({ code: "plan_limit", error: "x" })).toBeNull();
  });
});

describe("S2 EX-5: the admin banner's credits notice", () => {
  it("S2 EX-5: low → a 'running low' notice with Top up to top_up_url", () => {
    const n = m.creditsNotice(lic({ credits: wallet({ low: true }) }));
    expect(n).not.toBeNull();
    expect(n.id).toBe("credits-low");
    expect(n.body).toMatch(/running low/i);
    expect(n.cta).toBe("Top up");
    expect(n.url).toBe(TOP_UP);
  });

  it("S2 EX-5: empty → the admin message, a different id, so dismissing low does not hide empty", () => {
    const low = m.creditsNotice(lic({ credits: wallet({ low: true }) }));
    const empty = m.creditsNotice(lic({ credits: wallet({ low: true, empty: true, balance: 0 }) }));
    expect(empty.id).not.toBe(low.id);
    expect(empty.body).toBe(m.OUT_OF_CREDITS_ADMIN);
    expect(empty.cta).toBe("Top up");
    expect(messages.isDismissed(empty, { id: low.id, at: Date.now() })).toBe(false);
  });

  it("S2 EX-5 (denied): no wallet, a healthy wallet, or no admin licence (non-admins) → no credits notice", () => {
    expect(m.creditsNotice(lic({ credits: null }))).toBeNull();
    expect(m.creditsNotice(lic({ credits: wallet() }))).toBeNull();
    expect(m.creditsNotice(null)).toBeNull();
  });
});

describe("S6 / S4 EX-7: Buy Self-Hosted links", () => {
  it("S6 EX-3: a Free server's License tab offers 'Upgrade to Self-Hosted' to manage_url", () => {
    expect(m.billingLink(lic({ plan: "free" }))).toEqual({ label: "Upgrade to Self-Hosted", url: BUY });
  });

  it("S6 EX-3b: a paid self_hosted server offers 'Manage billing' to the same URL", () => {
    expect(m.billingLink(lic({ plan: "self_hosted" }))).toEqual({ label: "Manage billing", url: BUY });
  });

  it("S6 EX-3 (denied): no manage_url (no key) → no button", () => {
    expect(m.billingLink(lic({ plan: "free", manage_url: null }))).toBeNull();
  });

  it("S4 EX-7: the plan-limit notice shows 'Buy seats' to upgrade_url when the body carries it", () => {
    expect(m.planLimitAction({ code: "plan_limit", error: "x", upgrade_url: BUY })).toEqual({ label: "Buy seats", url: BUY });
  });

  it("S4 EX-7 (denied): without upgrade_url (non-admins) there is no Buy seats button", () => {
    expect(m.planLimitAction({ code: "plan_limit", error: "x" })).toBeNull();
  });
});

describe("S5: seat copy", () => {
  it("S5 copy: SEAT_TOOLTIP says private-nest access is a $10 seat and never that readers/viewers are free", () => {
    expect(m.SEAT_TOOLTIP).toContain(SEAT_LINE);
    expect(m.SEAT_TOOLTIP).not.toMatch(/(viewers|readers)[^.]*\bfree\b/i);
  });

  it("S5 copy: Settings → License (LicensePanel.tsx) never says viewers or readers are free", () => {
    const panel = readFileSync(join(ROOT, "ui/src/pages/app/settings/LicensePanel.tsx"), "utf8");
    expect(panel).not.toMatch(/(viewers|readers)[^.`]*\bare free\b/i);
    expect(panel).toMatch(/SEAT_TOOLTIP/);
  });

  it("S5 copy: LICENSING.md carries the seat line and says BYOK is Enterprise only", () => {
    const doc = readFileSync(join(ROOT, "LICENSING.md"), "utf8");
    expect(doc).toContain(SEAT_LINE);
    expect(doc).toMatch(/BYOK[^.]*Enterprise only/i);
  });
});
