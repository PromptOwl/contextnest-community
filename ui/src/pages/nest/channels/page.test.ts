/**
 * PO-1627 follow-up (2026-12-05): the nest's header is the same in Chat,
 * Documents and Stream. Documents and Stream draw it with NestPageHeader (the
 * name at text-xl, the back arrow, the pin, the view switch); Chat drew its
 * own smaller row (text-base, no back arrow), so the name jumped in size and
 * place when switching views.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const src = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");
const chat = src("./page.tsx");
const nestView = src("../../../components/NestView.tsx");

describe("one nest header in all three views", () => {
  it("Chat draws its header with NestPageHeader, as Documents and Stream do", () => {
    expect(nestView).toMatch(/<NestPageHeader/);
    expect(chat).toMatch(/<NestPageHeader/);
  });
  it("Chat has no name of its own at another size", () => {
    expect(chat).not.toMatch(/<h1[^>]*text-base/);
  });
  it("Chat's header sits at the nest page's padding (px-8, pt-6), like Documents and Stream", () => {
    expect(chat).toMatch(/px-8 pt-6/);
  });
  it("the pin sits beside the name in Chat too", () => {
    expect(chat).toMatch(/<NestPinButton nestId=\{nest\.nestId\} variant="header"/);
  });
});
