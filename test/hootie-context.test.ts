/**
 * PO-1664 (Hootie consolidation 2/5), the context module's own rules:
 *   EX-2  one of five nests hangs: the first look returns the other four, within its budget
 *   EX-3  "what's waiting on me" names no one: no roster is read before round one;
 *         "give the SOP task to Dana" may (EX-4 is hootie-people.test.ts FU-1)
 */
import { describe, expect, it } from "vitest";
import { acrossNests, mayNameSomeone } from "../src/hootie/context.js";

describe("PO-1664 EX-2: a nest that hangs is left out, the rest answer in time", () => {
  it("returns the four that answer within the budget, not the one that hangs", async () => {
    const nests = ["a", "b", "c", "d", "hangs"].map((id) => ({ id, name: id, document_count: 3 }));
    const principal = { ranked: () => nests } as any;
    const started = Date.now();
    const got = await acrossNests(principal, (n: any) => (n.id === "hangs" ? new Promise<string>(() => {}) : Promise.resolve(n.id)), { ms: 200 });
    expect(got.map((g) => g.value).sort()).toEqual(["a", "b", "c", "d"]);
    expect(Date.now() - started).toBeLessThan(1000);
  });
});

describe("PO-1664 EX-3: rosters are read only when the message may name someone", () => {
  it("what's waiting on me names no one", () => {
    expect(mayNameSomeone("what's waiting on me")).toBe(false);
    expect(mayNameSomeone("what's on my plate today?")).toBe(false);
  });
  it("a name, an @tag or an email may", () => {
    expect(mayNameSomeone("give the incident SOP task to Dana")).toBe(true);
    expect(mayNameSomeone("ask @dana about it")).toBe(true);
    expect(mayNameSomeone("send it to dana@fernhill.test")).toBe(true);
  });
});
