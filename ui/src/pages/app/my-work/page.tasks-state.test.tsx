/**
 * po-1611: My Work Tasks tab cold-load / reload state checks.
 * Ensures the liveWork merge preserves data cleanly and MyWorkPage never
 * leaves the Tasks tab blank while loading or on error.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { mergeLiveWork } from "../../../lib/my-work-inbox";

describe("po-1611 My Work cold-load guards", () => {
  it("mergeLiveWork replaces items/waiting/assigned when liveWork resolves", () => {
    const prev = { items: [], waiting: [], assigned: [] } as any;
    const live = {
      items: [],
      waiting: [],
      assigned: [{ nest_id: "n1", nest_name: "Core", node_id: "nodes/t1", title: "Fix reload" }],
      notifications: [],
    } as any;
    const merged = mergeLiveWork(prev, live);
    expect(merged.assigned).toHaveLength(1);
    expect(merged.assigned?.[0].title).toBe("Fix reload");
  });

  it("MyWorkPage clears workLoading/workError on liveWork, guards stale loadWork, and renders loading/error states on Tasks tab", () => {
    const src = readFileSync(resolve(__dirname, "page.tsx"), "utf8");
    // liveWork effect clears loading & error states so Tasks never stays blank.
    expect(src).toMatch(/setWork\(\(prev\)\s*=>\s*mergeLiveWork\(prev,\s*liveWork\)\);[\s\S]{0,220}setWorkLoading\(false\);[\s\S]{0,80}setWorkError\(false\);/);
    // loadWork uses a sequence guard and avoids blanking when liveWork exists.
    expect(src).toContain("loadSeqRef");
    expect(src).toContain("if (!liveWork) setWorkLoading(true);");
    // Tasks tab renders explicit loading & error+Retry states instead of nothing.
    expect(src).toContain('data-testid="my-work-tasks-loading"');
    expect(src).toContain('data-testid="my-work-tasks-error"');
    expect(src).toContain("<AssignedTasks");
  });
});
