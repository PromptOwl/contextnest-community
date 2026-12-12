/**
 * PO-1644 follow-up FU-3: what a confirm card says, from the action's own
 * arguments — one presentation layer (src/hootie/present.ts) over the MCP
 * registry's titles, with a per-op map for the ops people meet most and a
 * generic fallback for every other tool. The card component only draws it.
 */
import { describe, expect, it } from "vitest";
import { presentAction } from "../src/hootie/present.js";
import { PIN_WORDS, ROLE_WORDS } from "../src/shared/glossary-words.js";

const known = {
  titleOf: (id: string) => ({ "nodes/views/launch-board": "Launch board", "nodes/tasks/sop": "Update the incident escalation SOP", "nodes/notes": "Ops notes" })[id] ?? null,
  typeOf: (id: string) => (id.startsWith("nodes/tasks/") ? "task" : id.startsWith("nodes/views/") ? "view" : "document"),
  personOf: (email: string) => ({ "dana@fernhill.test": "Dana Okafor" })[email] ?? null,
};
const show = (tool: string, args: Record<string, unknown>, nestName = "Fernhill") => presentAction({ tool, args, nestName, ...known });
const pairs = (p: ReturnType<typeof show>) => p.fields.map((f) => `${f.label}: ${f.value}`);

describe("FU-3: plain language on the card", () => {
  it("a pin for everyone: 'Pin for everyone' (the pin menu's words), the app's title, no Node / Target / Pinned rows", () => {
    const p = show("context_app_pin", { nest: "n1", node: "nodes/views/launch-board", target: "nest", pinned: true });
    expect(p.title).toBe(PIN_WORDS.everyone);
    expect(p.title).toBe("Pin for everyone");
    expect(pairs(p)).toEqual(["App: Launch board"]);
    expect(JSON.stringify([p.title, pairs(p)])).not.toMatch(/Pinned|Target|true|nodes\//);
  });

  it("W-1: a pin to Home and an unpin use the glossary's words, the same as the pin menus", () => {
    expect(show("context_app_pin", { nest: "n1", node: "nodes/views/launch-board", target: "home" }).title).toBe("Pin to my Home");
    expect(show("context_app_pin", { nest: "n1", node: "nodes/views/launch-board", target: "home", pinned: false }).title).toBe("Unpin from my Home");
    expect(show("context_app_pin", { nest: "n1", node: "nodes/views/launch-board", target: "nest", pinned: false }).title).toBe("Unpin for everyone");
  });

  it("W-1: a share card names the role the way the Share dialog does (Viewer, Editor, Admin)", () => {
    for (const [permission, word] of Object.entries(ROLE_WORDS)) {
      expect(pairs(show("context_share_nest", { nest: "n1", email: "dana@fernhill.test", permission }))).toContain(`As: ${word}`);
    }
    expect(ROLE_WORDS.read).toBe("Viewer");
  });

  it("task fields: reassign, unassign, due, priority; the person's name, not their email", () => {
    const r = show("context_update", { nest: "n1", id: "nodes/tasks/sop", assignee: "dana@fernhill.test" });
    expect(r.title).toBe("Reassign task");
    expect(pairs(r)).toEqual(["Task: Update the incident escalation SOP", "Assign to: Dana Okafor"]);
    expect(show("context_update", { nest: "n1", id: "nodes/tasks/sop", assignee: null }).title).toBe("Unassign task");
    expect(show("context_update", { nest: "n1", id: "nodes/tasks/sop", due: "2026-12-12" }).title).toBe("Change due date");
    expect(show("context_update", { nest: "n1", id: "nodes/tasks/sop", priority: "high" }).title).toBe("Change priority");
    expect(show("context_update", { nest: "n1", id: "nodes/notes", content: "x" }).title).toBe("Edit document");
  });

  it("an email nobody resolved stays as written (never invented)", () => {
    expect(pairs(show("context_update", { nest: "n1", id: "nodes/tasks/sop", assignee: "x@y.test" }))).toContain("Assign to: x@y.test");
  });

  it("create says what it creates", () => {
    expect(show("context_create", { nest: "n1", title: "Kickoff", type: "task", content: "x" }).title).toBe("Create task");
    expect(show("context_create", { nest: "n1", title: "Kickoff", content: "x" }).title).toBe("Create document");
  });

  it("the generic fallback: the registry's title, human labels, internal booleans hidden, ids as titles", () => {
    const p = show("context_add_relation", { nest: "n1", id: "nodes/notes", target: "nodes/tasks/sop", relation: "blocks", bidirectional: true });
    expect(p.title).toBe("Add task relation");
    expect(JSON.stringify([p.title, pairs(p)])).not.toMatch(/true|nodes\//);
    expect(pairs(p)).toContain("Relation: blocks");
  });

  it("an access change carries the line that says who it changes", () => {
    const p = show("context_set_visibility", { nest: "n1", visibility: "org" });
    expect(p.caution).toBe("This changes who can see Fernhill: anyone signed in to this server could open it.");
    expect(p.title).toBe("Change who can see Fernhill");
  });
});

describe("FU-3: a task picked by its title is still called a task", () => {
  it("context_update selecting by title reads 'Reassign task'", () => {
    const p = presentAction({ tool: "context_update", args: { nest: "n1", title: "Update the incident escalation SOP", assignee: "dana@fernhill.test" }, nestName: "Fernhill", ...known, typeOf: (ref) => (ref === "Update the incident escalation SOP" ? "task" : null) });
    expect(p.title).toBe("Reassign task");
    expect(p.fields.map((f) => `${f.label}: ${f.value}`)).toEqual(["Task: Update the incident escalation SOP", "Assign to: Dana Okafor"]);
  });
});

describe("FU-3: boards and enums read as words", () => {
  it("a board's id shows as its name; a visibility as who could open it", () => {
    const p = presentAction({ tool: "context_app_pin", args: { nest: "n1", board: "0764f72d-7696-4501-8399-a5633338b79b", target: "nest" }, nestName: "Fernhill", ...known, titleOf: (id) => (id === "0764f72d-7696-4501-8399-a5633338b79b" ? "Launch board" : null) });
    expect(p.fields.map((f) => `${f.label}: ${f.value}`)).toEqual(["Board: Launch board"]);
    const unknown = presentAction({ tool: "context_app_pin", args: { nest: "n1", board: "0764f72d-7696-4501-8399-a5633338b79b", target: "nest" }, nestName: "Fernhill", ...known });
    expect(JSON.stringify(unknown.fields)).not.toContain("0764f72d");
    // A board picked by id is what the change is aimed at: not editable.
    expect(p.fields[0].editable).toBe(false);
    expect(show("context_set_visibility", { nest: "n1", visibility: "org" }).fields[0].value).toBe("Anyone signed in to this server");
  });
});
