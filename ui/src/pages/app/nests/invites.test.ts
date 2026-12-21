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

describe("review (rollup 13): a shared nest can still be left", () => {
  it("a shared nest's card has Leave nest, confirmed, through POST /me/nests/:id/leave", () => {
    const src = readFileSync(new URL("./page.tsx", import.meta.url), "utf8");
    expect(src).toMatch(/isShared && \(\s*<button[\s\S]*?data-testid="nest-leave"/);
    expect(src).toContain('data-testid="nest-leave-confirm"');
    expect(src).toContain("api.leaveNest(target.id)");
    const api = readFileSync(new URL("../../../lib/api.ts", import.meta.url), "utf8");
    expect(api).toContain("/me/nests/${nestId}/leave");
  });
});
