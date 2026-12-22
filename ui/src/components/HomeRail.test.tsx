import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { HomeRailView } from "./HomeRail";
import { RAIL_EMPTY } from "../lib/home-rail";

// PO-1628 (One nest shape, story 4): the Home rail, top to bottom: My tasks,
// Needs your decision, Apps, Pinned nests (mock frame 1).

const noop = () => {};
const base = {
  today: "2026-12-04",
  loading: false,
  error: false,
  tasks: [],
  decisions: [],
  decisionTotal: 0,
  pinned: [],
  apps: null,
  markingDone: null,
  onOpenTask: noop,
  onMarkDone: noop,
  onOpenDecision: noop,
  onOpenNest: noop,
  onAllTasks: noop,
  onAllNests: noop,
  onRetry: noop,
};

const task = (title: string, nest: string, due: string | null) =>
  ({ nest_id: nest, nest_name: nest === "n1" ? "Fernhill" : "Juniper rollout", node_id: `nodes/${title}`, title, type: "task", due, priority: null, assigned_at: null, tags: [] }) as any;

describe("EX-20: the rail shows My tasks, Needs your decision, Apps, Pinned nests, in that order", () => {
  it("renders the four sections top to bottom", () => {
    const html = renderToStaticMarkup(<HomeRailView {...base} apps={<div>APP TILES</div>} />);
    const at = (s: string) => html.indexOf(s);
    expect(at("My tasks")).toBeGreaterThan(-1);
    expect(at("My tasks")).toBeLessThan(at("Needs your decision"));
    expect(at("Needs your decision")).toBeLessThan(at("Apps"));
    expect(at("Apps")).toBeLessThan(at("Pinned nests"));
    expect(html).toContain("APP TILES");
  });

  it("EX-30: each task shows its nest and its due day, with the count", () => {
    const html = renderToStaticMarkup(
      <HomeRailView {...base} tasks={[task("Redlines on the Bluewater DPA", "n1", "2026-12-04"), task("Kickoff deck", "n2", "2026-12-11")]} />,
    );
    expect(html).toContain("Redlines on the Bluewater DPA");
    expect(html).toContain("Fernhill");
    expect(html).toContain("Today");
    expect(html).toContain("Juniper rollout");
    expect(html).toContain("Dec 11");
    expect(html).toMatch(/data-testid="home-rail-tasks-count"[^>]*>2</);
  });

  it("a decision says what it is and where", () => {
    const html = renderToStaticMarkup(
      <HomeRailView
        {...base}
        decisions={[{ key: "k", kind: "external_edit", nest_id: "n1", nest_name: "Fernhill", node_id: "nodes/sop", title: "sops/customer-onboarding", sub: "Made outside the app · Fernhill", at: "x" }]}
        decisionTotal={1}
      />,
    );
    expect(html).toContain("sops/customer-onboarding");
    expect(html).toContain("Made outside the app · Fernhill");
    expect(html).toMatch(/data-testid="home-rail-decisions-count"[^>]*>1</);
  });

  // Recording 07 (2026-12-07): every count of what waits is the one number,
  // never the length of the rows read (My Work sends at most 100).
  it("the count is the total that waits, not the rows read", () => {
    const row = { key: "k", kind: "review" as const, nest_id: "n1", nest_name: "Fernhill", node_id: "nodes/a", title: "A", sub: "Draft · Fernhill", at: "x" };
    const html = renderToStaticMarkup(<HomeRailView {...base} decisions={[row]} decisionTotal={120} />);
    expect(html).toMatch(/data-testid="home-rail-decisions-count"[^>]*>120</);
    expect(html).toContain("119 more in each nest");
  });
});

describe("EX-22: empty sections say so in one line, no empty boxes", () => {
  it("shows the one-liners and no count badges", () => {
    const html = renderToStaticMarkup(<HomeRailView {...base} />);
    expect(html).toContain(RAIL_EMPTY.tasks);
    expect(html).toContain(RAIL_EMPTY.decisions);
    expect(html).toContain(RAIL_EMPTY.apps);
    expect(html).toContain(RAIL_EMPTY.pinned);
    expect(html).not.toContain("home-rail-tasks-count");
    expect(html).not.toContain("home-rail-decisions-count");
    expect(html).not.toContain("<ul");
  });

  it("a failed read says so with Retry, not an empty list", () => {
    const html = renderToStaticMarkup(<HomeRailView {...base} error />);
    expect(html).toContain("Couldn&#x27;t load");
    expect(html).toContain("Retry");
    expect(html).not.toContain(RAIL_EMPTY.tasks);
  });
});

describe("EX-23: a pinned nest shows its new and to-decide counts", () => {
  it('shows "3 new" and "2 to decide" on Fernhill, nothing on a quiet nest', () => {
    const html = renderToStaticMarkup(
      <HomeRailView
        {...base}
        pinned={[
          { id: "n1", name: "Fernhill", newCount: 3, decideCount: 2 },
          { id: "n3", name: "Board pack", newCount: 0, decideCount: 0 },
        ]}
      />,
    );
    expect(html).toContain("3 new");
    expect(html).toContain("2 to decide");
    expect(html).toContain("Board pack");
    expect(html.match(/ new</g)?.length).toBe(1);
  });
});

describe("PO-1634 EX-28: documents pinned to Home show under Pinned as list rows", () => {
  it("draws Pinned between Apps and Pinned nests, one row per document with its nest", () => {
    const html = renderToStaticMarkup(
      <HomeRailView
        {...base}
        apps={<div>APP TILES</div>}
        pinnedDocs={[{ nest_id: "n1", nest_name: "Fernhill", node_id: "nodes/icp", title: "ICP", type: "document", pinned_at: "x" }]}
      />,
    );
    const at = (s: string) => html.indexOf(s);
    expect(at("APP TILES")).toBeLessThan(at('data-testid="home-rail-pinned-docs"'));
    expect(at('data-testid="home-rail-pinned-docs"')).toBeLessThan(at("Pinned nests"));
    expect(html).toContain("ICP");
    expect(html).toContain("Fernhill");
  });

  it("EX-29: with no pinned documents (or none the viewer may still read) there is no Pinned section and no count", () => {
    const html = renderToStaticMarkup(<HomeRailView {...base} pinnedDocs={[]} />);
    expect(html).not.toContain("home-rail-pinned-docs");
  });
});

describe("PO-2033: Visit PromptOwl closes the rail, whatever the state of its data", () => {
  const TEST_ID = 'data-testid="home-rail-visit-promptowl"';

  /** The link's opening tag, its name for a screen reader, and what is drawn after it. */
  const visitLink = (html: string) => {
    const found = [...html.matchAll(/<a\b[^>]*>/g)].find((m) => m[0].includes(TEST_ID));
    expect(found, "the rail has no Visit PromptOwl link").toBeDefined();
    const tag = found![0];
    const start = found!.index!;
    const end = html.indexOf("</a>", start);
    const text = html.slice(start + tag.length, end).replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim();
    const attr = (name: string) => tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1];
    return { start, attr, text, name: attr("aria-label") ?? text, after: html.slice(end + "</a>".length) };
  };

  const expectWorkingLink = (html: string) => {
    const link = visitLink(html);
    expect(link.attr("href")).toMatch(/^https:\/\/promptowl\.ai\/?$/);
    expect(link.attr("target")).toBe("_blank");
    expect(link.attr("rel")?.split(" ")).toContain("noopener");
    expect(link.text).toContain("Visit PromptOwl");
    expect(link.name).toBe("Visit PromptOwl (opens in a new tab)");
    return link;
  };

  it("PO-2033 EX-1: Visit PromptOwl is the last item, below Pinned nests", () => {
    const html = renderToStaticMarkup(
      <HomeRailView
        {...base}
        tasks={[task("Redlines", "n1", "2026-12-04"), task("Kickoff deck", "n2", "2026-12-11"), task("Renewal", "n1", null)]}
        pinnedDocs={[{ nest_id: "n1", nest_name: "Fernhill", node_id: "nodes/icp", title: "ICP", type: "document", pinned_at: "x" }]}
        pinned={[
          { id: "n1", name: "Fernhill", newCount: 0, decideCount: 0 },
          { id: "n3", name: "Board pack", newCount: 0, decideCount: 0 },
        ]}
      />,
    );
    const link = visitLink(html);
    expect(html.indexOf("Pinned nests")).toBeGreaterThan(-1);
    expect(html.lastIndexOf("Board pack")).toBeGreaterThan(html.indexOf("Pinned nests"));
    expect(link.start).toBeGreaterThan(html.lastIndexOf("Board pack"));
    // Only closing tags are left: nothing is drawn below it.
    expect(link.after).toMatch(/^(<\/\w+>)+$/);
  });

  it("PO-2033 EX-3: shows below the empty sections", () => {
    const html = renderToStaticMarkup(<HomeRailView {...base} />);
    const link = expectWorkingLink(html);
    for (const line of [RAIL_EMPTY.tasks, RAIL_EMPTY.decisions, RAIL_EMPTY.apps, RAIL_EMPTY.pinned]) {
      expect(html).toContain(line);
      expect(link.start).toBeGreaterThan(html.lastIndexOf(line));
    }
  });

  it("PO-2033 EX-4: shows with its link while tasks and decisions load", () => {
    const html = renderToStaticMarkup(<HomeRailView {...base} loading />);
    expect(html).not.toContain(RAIL_EMPTY.tasks); // still loading, not empty
    expectWorkingLink(html);
  });

  it('PO-2033 EX-5: shows with its link when the read fails, beside "Couldn\'t load this." and Retry', () => {
    const html = renderToStaticMarkup(<HomeRailView {...base} error />);
    // My tasks and Needs your decision each say so.
    expect(html.match(/Couldn&#x27;t load this\./g)).toHaveLength(2);
    expect(html.match(/Retry/g)).toHaveLength(2);
    expectWorkingLink(html);
  });
});
