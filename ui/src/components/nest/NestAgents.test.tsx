/** The Agents section's note on the Collaborators tab (po-1803). */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AgentsNote } from "./NestAgents";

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
