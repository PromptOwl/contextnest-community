/**
 * PO-1661 EX-1/EX-2: a Hootie reply still being written shows the working
 * line, then its words, marked busy; a settled reply renders as any message.
 */
import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { MessageRow } from "./MessageRow";

const base = {
  id: "m1",
  author: "hootie",
  author_name: "Hootie",
  actor: { human: "Alice Example", agent: "hootie", label: "Hootie, for Alice Example" },
  created_at: "2026-12-06 10:00:00.000",
  mentions: [],
  cards: [],
  reactions: [],
  model_answer: true as const,
};
const render = (m: Record<string, unknown>) => renderToStaticMarkup(<MessageRow message={{ ...base, ...m } as any} first />);

describe("PO-1661 MessageRow streaming", () => {
  it("EX-1 the working line, busy, before any words", () => {
    const h = render({ body: "Looking in the nest…", streaming: true });
    expect(h).toContain('data-testid="hootie-working"');
    expect(h).toContain('aria-busy="true"');
    expect(h).not.toContain("data-answer-text");
  });
  it("EX-2 the words so far, still busy", () => {
    const h = render({ body: "**CFO dinner —**", streaming: true });
    expect(h).toContain("data-answer-text");
    expect(h).toContain("<strong>CFO dinner —</strong>");
    expect(h).toContain('aria-busy="true"');
  });
  it("EX-3 settled: no busy mark", () => {
    const h = render({ body: "Done." });
    expect(h).not.toContain("aria-busy");
    expect(h).toContain("Done.");
  });
});
