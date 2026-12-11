/**
 * One Setup page per nest (PO-1635, One nest shape story 3; mock frame 5).
 * Static render, like the other component tests here: which sections show,
 * in what order, what each says, and what an editor gets.
 */
import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { NestSetupPage, distillLabel } from "./NestSetupPage";
import type { NestSetupView } from "../../lib/api";

const noop = () => {};
const sections = (html: string) => [...html.matchAll(/data-testid="nest-setup-section-([a-z-]+)"/g)].map((m) => m[1]);

const owner: NestSetupView = {
  nest_id: "n1",
  role: "owner",
  sections: ["template", "sources", "agents", "access", "opens-on"],
  template: { blank: false, applied: [{ id: "operations", name: "Operations", purpose: "Processes, handoffs, owners and bottlenecks.", version: 1 }] },
  sources: {
    slack: { connected: true, can_connect: true, conversations: [{ name: "deals", kind: "public_channel", status: "active" }, { name: "support", kind: "public_channel", status: "active" }] },
    distills: [{ url: "https://fernhill.example/", status: "done", at: "2026-12-04T10:00:00.000Z", drafts: 9, runs: 1, mine: true }],
  },
  agents: { available: true, can_manage: true, list: [] },
  access: { visibility: "private", people: 5, review_on: true, can_change: true },
  opens_on: "chat",
};
const editor: NestSetupView = {
  ...owner,
  role: "editor",
  sections: ["sources", "agents", "access"],
  template: null,
  sources: { slack: null, distills: [] },
  agents: { available: true, can_manage: false, list: null },
  access: { ...owner.access, can_change: false },
  opens_on: null,
};

const page = (setup: NestSetupView | undefined, over: Partial<Parameters<typeof NestSetupPage>[0]> = {}) =>
  renderToStaticMarkup(
    <NestSetupPage
      nestName="Fernhill"
      setup={setup}
      onDone={noop}
      onDistill={noop}
      onEditReview={noop}
      agents={<div data-testid="slot-agents">AGENTS</div>}
      people={<div data-testid="slot-people">PEOPLE</div>}
      instructions={<div data-testid="slot-instructions">INSTRUCTIONS</div>}
      opensOn={<div data-testid="slot-opens-on">OPENS</div>}
      more={<div data-testid="slot-more">MORE</div>}
      {...over}
    />,
  );

describe("EX-14: an owner opens Setup", () => {
  it("five sections in order: Template, Sources, Agents, Who can read it, Where it opens", () => {
    const html = page(owner);
    expect(sections(html)).toEqual(["template", "sources", "agents", "access", "opens-on"]);
    const at = (s: string) => html.indexOf(s);
    expect(at("Template")).toBeLessThan(at("Sources: what fills this nest"));
    expect(at("Sources: what fills this nest")).toBeLessThan(at("Agents that keep it current"));
    expect(at("Agents that keep it current")).toBeLessThan(at("Who can read it, and how changes are reviewed"));
    expect(at("Who can read it, and how changes are reviewed")).toBeLessThan(at("Where it opens"));
  });

  it("has a Done button, and the template it started from", () => {
    const html = page(owner);
    expect(html).toContain('data-testid="nest-setup-done"');
    expect(html).toContain("Operations");
    expect(html).toContain("Operations · processes, handoffs, owners and bottlenecks.");
  });

  it("the moved panels render inside their sections: agents, where it opens, more settings", () => {
    const html = page(owner);
    expect(html).toContain("AGENTS");
    expect(html).toContain("OPENS");
    expect(html.indexOf("OPENS")).toBeGreaterThan(html.indexOf("Where it opens"));
  });

  it("Who can read it sums up the nest: Private, 5 people, review on, with links to people and review settings", () => {
    const html = page(owner);
    expect(html).toMatch(/Private · 5 people · drafts need a reviewer/);
    expect(html).toContain('data-testid="nest-setup-manage-people"');
    expect(html).toContain('data-testid="nest-setup-review-settings"');
  });

  it("Instructions for agents sits under Agents that keep it current, not under Who can read it", () => {
    const html = page(owner, { openPart: "instructions" });
    const agents = html.indexOf('data-testid="nest-setup-section-agents"');
    const access = html.indexOf('data-testid="nest-setup-section-access"');
    const link = html.indexOf('data-testid="nest-setup-instructions"');
    const panel = html.indexOf("INSTRUCTIONS");
    expect(link).toBeGreaterThan(agents);
    expect(link).toBeLessThan(access);
    expect(panel).toBeGreaterThan(agents);
    expect(panel).toBeLessThan(access);
  });

  it("More settings names what it holds, as it is given", () => {
    expect(page(owner, { moreParts: ["review and access", "team chat"] })).toMatch(/More settings.*: review and access, team chat/s);
    expect(page(owner, { moreParts: [] })).not.toContain("More settings<span");
  });

  it("a link to a part opens that part (EX-5): ?tab=collaborators shows the people", () => {
    expect(page(owner)).not.toContain("PEOPLE");
    expect(page(owner, { openPart: "collaborators" })).toContain("PEOPLE");
    expect(page(owner, { openPart: "instructions" })).toContain("INSTRUCTIONS");
    expect(page(owner, { openPart: "settings" })).toContain("MORE");
  });
});

describe("EX-16: Slack is connected", () => {
  it("the Slack source shows its channels", () => {
    const html = page(owner);
    expect(html).toContain('data-testid="nest-setup-source-slack"');
    expect(html).toContain("#deals, #support");
    expect(html).toContain("Connected");
  });

  it("a distilled site shows where, when, how many drafts, and Distill again", () => {
    const html = page(owner);
    expect(html).toContain('data-testid="nest-setup-source-distill"');
    expect(html).toContain("fernhill.example");
    expect(html).toContain("9 drafts");
    expect(html).toContain("Distill again");
  });

  it("Add a source offers only sources that exist: no Connect for plugins that are not built", () => {
    const html = page(owner);
    expect(html).toContain('data-testid="nest-setup-add-source"');
    expect(html).not.toMatch(/GitHub sync|Fireflies|Google Drive|Notion|Linear/);
  });
});

describe("EX-15 (denied): an editor opens Setup", () => {
  it("sees Sources, Agents and Who can read it; no Template and no Where it opens", () => {
    const html = page(editor);
    expect(sections(html)).toEqual(["sources", "agents", "access"]);
    expect(html).not.toContain("OPENS");
    expect(html).not.toContain("Operations");
  });

  it("Who can read it is read-only: no review settings, a line that says who changes it", () => {
    const html = page(editor);
    expect(html).not.toContain('data-testid="nest-setup-review-settings"');
    expect(html).toContain("Only an owner or admin changes who can read it");
    expect(html).toContain('data-read-only="true"');
  });

  it("numbers the sections it shows 1, 2, 3", () => {
    const nums = [...page(editor).matchAll(/data-testid="nest-setup-num"[^>]*>(\d)</g)].map((m) => m[1]);
    expect(nums).toEqual(["1", "2", "3"]);
  });
});

// Red team 2026-12-07 (HIGH): the page drew sections from the app's own guess
// and had no error state, so a refused read was a spinner for ever.
describe("the page shows what the server answered, and says so when it refused", () => {
  it("the sections are the server's list, whatever the app would have guessed", () => {
    const html = page({ ...owner, sections: ["sources", "access"] });
    expect(sections(html)).toEqual(["sources", "access"]);
  });

  it("Who can read it is read-only when the server says this person cannot change it", () => {
    const html = page({ ...owner, access: { ...owner.access, can_change: false } });
    expect(html).toContain('data-read-only="true"');
    expect(html).not.toContain('data-testid="nest-setup-review-settings"');
  });

  it("while it loads: a spinner and no sections yet", () => {
    const html = page(undefined);
    expect(html).toContain('aria-label="Loading Setup"');
    expect(sections(html)).toEqual([]);
    expect(html).not.toContain('data-testid="nest-setup-more"');
  });

  it("(denied) a refused read shows the server's reason and Done, not a spinner, no sections, no settings", () => {
    const html = page(undefined, { error: "Setup is for the nest's owners and editors. Ask an owner or editor of this nest." });
    expect(html).toContain('data-testid="nest-setup-error"');
    expect(html).toContain("Setup is for the nest&#x27;s owners and editors.");
    expect(html).toContain('data-testid="nest-setup-done"');
    expect(html).not.toContain('aria-label="Loading Setup"');
    expect(sections(html)).toEqual([]);
    expect(html).not.toContain("MORE");
    expect(html).not.toContain('data-testid="nest-setup-more"');
  });

  it("a read that failed for another reason offers Try again", () => {
    const html = page(undefined, { error: "Could not load Setup.", onRetry: noop });
    expect(html).toContain('data-testid="nest-setup-retry"');
  });
});

describe("distill labels", () => {
  it("names a site by its host and a GitHub repo by owner/name", () => {
    expect(distillLabel("https://fernhill.example/")).toEqual({ kind: "site", name: "fernhill.example" });
    expect(distillLabel("https://github.com/PromptOwl/fernhill-docs")).toEqual({ kind: "repo", name: "PromptOwl/fernhill-docs" });
  });
});
