/**
 * S2 EX-5 / S7 EX-5 (po-1865, po-1871): the app banner for the owner's
 * PromptOwl credits. License owner only. Copy from the PO-1864 contract.
 *
 * Expected helper (named here, not by the contract):
 *   creditNotice(credits, isOwner) -> { text, action, url } | null
 * exported from ./license-messages.
 */
import { describe, it, expect } from "vitest";
import * as messages from "./license-messages";

const PO = "https://app.promptowl.ai";
const credits = (over: Record<string, unknown> = {}) => ({
  state: "ok",
  balance: 20000,
  top_up_url: `${PO}/credits?topup=open`,
  manage_billing_url: `${PO}/api/billing/portal`,
  auto_top_up: { enabled: false, threshold: 0, amount_usd: 0, monthly_cap_usd: 0, failed: false },
  ...over,
});

function creditNotice(c: unknown, isOwner: boolean) {
  const fn = (messages as any).creditNotice;
  expect(typeof fn, "license-messages exports creditNotice").toBe("function");
  return fn(c, isOwner);
}

describe("creditNotice", () => {
  it("S2 EX-5 low: the owner sees 80 % used with Top up", () => {
    expect(creditNotice(credits({ state: "low", balance: 3000 }), true)).toMatchObject({
      text: "You have used 80 % of this server's PromptOwl credits.",
      action: "Top up",
      url: `${PO}/credits?topup=open`,
    });
  });

  it("S2 EX-5 out: the owner sees the admin message with Top up", () => {
    expect(creditNotice(credits({ state: "out", balance: 0 }), true)).toMatchObject({
      text: "This server has used all its PromptOwl credits. Top up to keep using AI. Nothing else is wrong.",
      action: "Top up",
      url: `${PO}/credits?topup=open`,
    });
  });

  it("S7 EX-5 auto top-up failed: the owner sees Fix payment", () => {
    const c = credits({
      state: "ok",
      auto_top_up: { enabled: false, threshold: 5000, amount_usd: 50, monthly_cap_usd: 500, failed: true },
      fix_payment_url: `${PO}/credits?fix=1`,
    });
    expect(creditNotice(c, true)).toMatchObject({
      text: "Auto top-up is off: the card was declined.",
      action: "Fix payment",
      url: `${PO}/credits?fix=1`,
    });
  });

  it("S2 warnings go to the license owner only; nothing when credits are fine", () => {
    expect(creditNotice(credits({ state: "out", balance: 0 }), false)).toBeNull();
    expect(creditNotice(credits(), true)).toBeNull();
    expect(creditNotice(null, true)).toBeNull();
  });
});
