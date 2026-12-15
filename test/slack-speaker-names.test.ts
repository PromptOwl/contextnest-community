/**
 * PO-1554 review (#688, finding 1): a Slack display name written into a nest
 * draft's "From what … said." line must not become live markdown.
 */
import { describe, it, expect } from "vitest";
import { safeSpeakerName } from "../src/surfaces/services/proposal-service.js";

describe("a speaker's name in a draft is plain text", () => {
  it("a name shaped like a link, an image or a heading is not markdown", () => {
    for (const raw of ["[click](https://evil.example)", "![x](https://evil.example/p.png)", "# Big", "~~gone~~", "a\\]b"]) {
      const out = safeSpeakerName(raw);
      expect(out, raw).not.toMatch(/[[\]()!#~\\]/);
    }
  });
  it("an ordinary name is kept, and a missing one reads as a Slack member", () => {
    expect(safeSpeakerName("Dana Kim")).toBe("Dana Kim");
    expect(safeSpeakerName(null)).toBe("a Slack member");
    expect(safeSpeakerName("x".repeat(80))).toHaveLength(60);
    expect(safeSpeakerName("Dana\u0007\u001b[31mKim\u007f")).not.toMatch(/[\u0000-\u001f\u007f]/);
  });
});
