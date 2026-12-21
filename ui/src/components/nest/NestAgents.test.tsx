/** The Agents section's note on the Collaborators tab (po-1803). */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AgentsNote, letGoConsequence } from "./NestAgents";

describe("po-1803: the Agents section explains agents", () => {
  it("says what an agent does, what it may do and what Let go removes", () => {
    const text = renderToStaticMarkup(<AgentsNote />).replace(/<[^>]+>/g, "").replace(/&rsquo;|’/g, "'");
    expect(text).toContain("reads documents");
    expect(text).toContain("editor of this nest only");
    expect(text).toContain("same review as a person's");
    expect(text).toContain("cannot approve or change who has access");
    expect(text).toContain("Let go removes its key and its access");
  });
});

describe("po-1804: Let go says what it removes before it happens", () => {
  it("names the agent, the nest and what stops, for each kind", () => {
    expect(letGoConsequence({ kind: "key", handle: "scout" }, "Fernhill")).toBe(
      "@scout is removed from Fernhill. Its key stops working, so it can no longer read documents, answer people or post here.",
    );
    expect(letGoConsequence({ kind: "watcher", handle: "w" }, "N")).toContain("stops running on its schedule");
    expect(letGoConsequence({ kind: "webhook", handle: "h" }, "N")).toContain("stops waking it");
    expect(letGoConsequence({ kind: "hootie", handle: "hootie" }, "N")).toContain("stops answering");
  });
});
