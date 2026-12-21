/** A tag pill must never be wider than the card it sits on. */
import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { BlockedBadge, CommentBadge, StageIcon, TagPill, inviteEmail } from "./CardParts";

describe("TagPill", () => {
  it.each(["#a-very-long-unbroken-tag-name", "#surface:a-very-long-unbroken-tag-name"])(
    "%s shortens to fit and keeps its full name on hover",
    (tag) => {
      const h = renderToStaticMarkup(<TagPill tag={tag} />);
      expect(h).toContain("max-w-full");
      expect(h).toContain("truncate");
      expect(h).toContain(`title="${tag}"`);
    },
  );

  it("writes the tooltip the same way with or without a leading #", () => {
    expect(renderToStaticMarkup(<TagPill tag="projects" />)).toContain('title="#projects"');
    expect(renderToStaticMarkup(<TagPill tag="#projects" />)).toContain('title="#projects"');
  });
});

// PO-1210: the picker lists members only; a typed email is the way in.
describe("inviteEmail", () => {
  const people = [{ email: "Ada@acme.dev", name: "Ada" }];
  it("offers a full email that is not on the nest", () => {
    expect(inviteEmail(" New@Acme.dev ", people)).toBe("new@acme.dev");
  });
  it("offers nothing for a member, a partial name or a partial email", () => {
    expect(inviteEmail("ada@acme.dev", people)).toBeNull();
    expect(inviteEmail("ada", people)).toBeNull();
    expect(inviteEmail("new@acme", people)).toBeNull();
  });
});

describe("po-1215: CommentBadge", () => {
  const html = (counts?: { open: number; comments: number }) => renderToStaticMarkup(<CommentBadge counts={counts} />);
  it("shows nothing without comments", () => {
    expect(html()).toBe("");
    expect(html({ open: 0, comments: 0 })).toBe("");
  });
  it("shows the count, and says when a thread is unresolved", () => {
    expect(html({ open: 1, comments: 3 })).toContain("3 comments, 1 unresolved thread");
    expect(html({ open: 1, comments: 3 })).toContain("amber");
    expect(html({ open: 0, comments: 1 })).toContain("1 comment, all resolved");
    expect(html({ open: 0, comments: 1 })).not.toContain("amber");
  });
});

describe("po-1608: BlockedBadge is an icon with a count", () => {
  const html = (count: number) => renderToStaticMarkup(<BlockedBadge count={count} />);
  it("E6: shows the count and no Blocked text (board cards and My Work share it, E8)", () => {
    const out = html(1);
    expect(out).toContain(">1</span>");
    expect(out.replace(/(title|aria-label)="[^"]*"/g, "")).not.toContain("Blocked");
  });
  it("E7: the tooltip and label say what blocks it", () => {
    expect(html(1)).toContain('title="Blocked by 1 open task"');
    expect(html(1)).toContain('aria-label="Blocked by 1 open task"');
    expect(html(2)).toContain('title="Blocked by 2 open tasks"');
    expect(html(0)).toBe("");
  });
});

describe("po-1608: StageIcon", () => {
  const order = ["backlog", "in-progress", "in-review", "qa-staging", "ready-for-deployment", "qa-production", "done", "cancelled"];
  const doneTags = ["done", "cancelled"];
  const html = (stage: string | null, done = false) =>
    renderToStaticMarkup(<StageIcon stage={stage} done={done} order={order} doneTags={doneTags} />);
  it("E1: a middle stage is a filled slice in its colour, with the stage name as tooltip", () => {
    const out = html("in-review");
    expect(out).toContain('title="In review"');
    expect(out).toContain("text-violet-500");
    expect(out).toContain("<path");
  });
  it("E2: backlog is a dashed empty circle", () => {
    const out = html("backlog");
    expect(out).toContain("stroke-dasharray");
    expect(out).not.toContain("<path d=\"M8 8");
  });
  it("E3: done is a green check", () => {
    expect(html("done", true)).toContain("text-emerald-600");
  });
  it("E4: cancelled is a grey cross", () => {
    const out = html("cancelled", true);
    expect(out).toContain('title="Cancelled"');
    expect(out).toContain("text-muted-foreground");
    expect(out).not.toContain("text-emerald-600");
  });
  it("uses the nest's own name and colour for a stage", () => {
    const out = renderToStaticMarkup(
      <StageIcon stage="in-review" done={false} order={order} doneTags={doneTags} name="Code review" color="orange" />,
    );
    expect(out).toContain('title="Code review"');
    expect(out).toContain("text-orange-500");
  });
  it("a document with no stage keeps the plain empty circle", () => {
    expect(html(null)).toContain('title="No stage"');
  });
});
