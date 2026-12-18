/**
 * The stewardship caveat on Setup → Who can read it → Manage people
 * (PO-1635 follow-up): with stewardship off it points at where the switch is
 * now, Review settings in that same section, not the retired "Nest settings".
 */
import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { OneOnOneNote, StewardshipNote } from "./CollaboratorsTab";

const noop = () => {};
const text = (html: string) => html.replace(/<[^>]+>/g, "").replace(/&amp;/g, "&");

describe("StewardshipNote", () => {
  it("an owner or admin with stewardship off is pointed at Review settings, with the button that opens it", () => {
    const html = renderToStaticMarkup(<StewardshipNote stewardshipEnabled={false} canManageGovernance onOpenSettings={noop} />);
    expect(text(html)).toContain("Turn on Stewardship & review in Review settings, under Who can read it, to use stewards.");
    expect(html).toMatch(/<button[^>]*data-testid="collaborators-open-review-settings"[^>]*>Review settings<\/button>/);
    expect(text(html)).not.toContain("Nest settings");
  });

  it("someone who cannot change it is told where an owner or admin does", () => {
    const html = renderToStaticMarkup(<StewardshipNote stewardshipEnabled={false} canManageGovernance={false} onOpenSettings={noop} />);
    expect(text(html)).toContain("an owner or admin can turn it on in Setup → Who can read it → Review settings.");
    expect(text(html)).not.toContain("Nest settings");
  });

  it("with stewardship on, it names the Reviewer switch and nothing about turning it on", () => {
    const html = renderToStaticMarkup(<StewardshipNote stewardshipEnabled canManageGovernance onOpenSettings={noop} />);
    expect(text(html)).toContain("Use the Reviewer switch");
    expect(text(html)).not.toContain("Turn on");
  });
});

describe("OneOnOneNote (po-1774)", () => {
  const people = [
    { email: "alex@fernhill.test", name: "Alex Rivera" },
    { email: "dana@fernhill.test", name: null },
  ];

  it("a stopped one-on-one says it is read-only and names both readers, with no access error", () => {
    const t = text(renderToStaticMarkup(<OneOnOneNote stopped people={people} />));
    expect(t).toContain("This shared nest was stopped. It is read-only");
    expect(t).toContain("Both people in the conversation can still read it: Alex Rivera and dana@fernhill.test.");
    expect(t).not.toContain("don't have access");
    expect(t).not.toContain("Nobody's been added yet");
  });

  it("a running one-on-one names its readers too", () => {
    const t = text(renderToStaticMarkup(<OneOnOneNote stopped={false} people={people} />));
    expect(t).toContain("shared by the two people in a direct conversation");
    expect(t).not.toContain("stopped");
  });
});
