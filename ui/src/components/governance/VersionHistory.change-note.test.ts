/** #768 W2-3: the history names the person and the verb, never a review id. */
import { describe, it, expect } from "vitest";
import { parseChangeNote } from "./VersionHistory";

describe("parseChangeNote", () => {
  it("labels a publish from review and from a batch, today's notes and the old ones alike", () => {
    // W3-2: today's notes read as written, the Stream's words ("Published by Rita").
    expect(parseChangeNote("Published by Rita").action?.label).toBe("Published by Rita");
    expect(parseChangeNote("Published in a batch by Rita").action?.label).toBe("Published in a batch by Rita");
    expect(parseChangeNote("Approved in bulk review").action?.label).toBe("Published in a batch");
    expect(parseChangeNote("Approved review request 1b2c3d4e-0000").action?.label).toBe("Published in review");
    expect(parseChangeNote("Rejected review request 1b2c3d4e-0000").action).toMatchObject({ label: "Review Rejected", rejected: true });
  });
  it("W3-2: names people by display name and says Published by, never Approved by", async () => {
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { createElement } = await import("react");
    const { VersionHistory } = await import("./VersionHistory");
    const html = renderToStaticMarkup(
      createElement(VersionHistory, {
        currentVersion: 3,
        approvedVersion: 3,
        versions: [
          { version: 3, editedBy: "rita@example.com", editedByName: "Rita Reviewer", editedAt: "2026-12-11 23:24:00", changeNote: "Published by Rita Reviewer", status: "published" },
          { version: 2, editedBy: "dana@example.com", editedByName: "Dana Editor", editedAt: "2026-12-11 23:23:00", status: "draft", resolvedBy: "rita@example.com", resolvedByName: "Rita Reviewer", resolutionStatus: "approved" },
        ],
      } as any),
    );
    expect(html).toContain("Published by Rita Reviewer");
    expect(html).toContain("Dana Editor");
    expect(html).not.toMatch(/Approved by/);
    // The email stays on hover only.
    expect(html.replace(/ title="[^"]*"/g, "")).not.toMatch(/@example\.com/);
  });
  it("leaves a person's own note alone", () => {
    expect(parseChangeNote("Tightened the intro")).toEqual({ note: "Tightened the intro" });
  });
});
