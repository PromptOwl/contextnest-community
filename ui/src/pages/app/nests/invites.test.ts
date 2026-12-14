import { describe, it, expect } from "vitest";
import { readFileSync, existsSync } from "node:fs";

describe("PO-1853 EX-12: being added is not an invite to accept", () => {
  it("PO-1853 EX-12: All nests lists every nest the person was added to; no Pending invites card, no Accept/Decline gate", () => {
    const src = readFileSync(new URL("./page.tsx", import.meta.url), "utf8");
    expect(src).not.toMatch(/pendingInviteNestIds|PendingInvites|InviteActions/);
    expect(src).toContain("const allNests = nestsData?.nests ?? [];");
    expect(existsSync(new URL("../../../lib/pending-invites.ts", import.meta.url))).toBe(false);
  });
});
