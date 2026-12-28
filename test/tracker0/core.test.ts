/**
 * Tracker 0 — the pure core, from the public signatures (no server, no DOM).
 *
 *   core.ts:  CAPS.TASK_EXCERPT_CHARS, VIEW_TASK_FIELDS, taskExcerpt, stageOf,
 *             visibleRank, orderTaskRows, projectTaskRow
 *   write.ts: WRITE_CAPS.MAX_TASK_OPS, WRITE_CAPS.SERVER_PER_MINUTE, viaHeader,
 *             parseViaHeader
 *   board-service.ts: mergeRank
 *   engine: VIEW_TASK_FIELDS (Community imports it; answers QE2)
 *
 * Each test carries the id of the example row whose rule it computes; the same
 * row is also covered end to end in serving / bridge / rest / mcp tests.
 */
import { describe, it, expect } from "vitest";
import * as core from "../../src/views/core.js";
import * as write from "../../src/views/write.js";
import * as boards from "../../src/nests/board-service.js";
import * as engine from "@promptowl/contextnest-engine";
import { T1, T2, T3, T4, V, A, VIA, T1_BODY, T1_EXCERPT, T2_BODY, TASK_FIELDS } from "./fixture.js";

const c = core as any;
const w = write as any;
const b = boards as any;

const fn = (mod: any, name: string) => {
  expect(typeof mod[name], `${name} is exported`).toBe("function");
  return mod[name] as (...a: any[]) => any;
};

const row = (over: Record<string, unknown>) => ({
  id: T1,
  title: "Fix login",
  status: "published",
  stage: "todo",
  assignee: "ana@t.test",
  due: "2026-12-20",
  priority: "high",
  parent: null,
  tags: ["#tracker", "#stage:todo", "#ticket:trk-1"],
  ticket: "TRK-1",
  fields: { estimate: 3, severity: "high", qa_url: null, age: 60 },
  version: 4,
  updated_at: "2026-12-15T10:00:00Z",
  excerpt: T1_EXCERPT,
  excerpt_truncated: true,
  body: T1_BODY,
  ...over,
});

describe("core constants", () => {
  it("EX-3 core: CAPS.TASK_EXCERPT_CHARS is 280", () => {
    expect(c.CAPS?.TASK_EXCERPT_CHARS).toBe(280);
  });

  it("EX-1 core: VIEW_TASK_FIELDS is title, body, excerpt, status, stage, columns, rank_key, rank, assignee, due, priority, parent, tags, ticket, fields, version, updated_at", () => {
    expect([...(c.VIEW_TASK_FIELDS ?? [])]).toEqual(TASK_FIELDS);
  });

  it("EX-1 core: core.VIEW_TASK_FIELDS is the engine's exported list, imported rather than redefined (one list)", () => {
    const fromEngine = (engine as any).VIEW_TASK_FIELDS;
    expect(Array.isArray(fromEngine), "the engine exports VIEW_TASK_FIELDS").toBe(true);
    expect(c.VIEW_TASK_FIELDS).toBe(fromEngine);
  });

  it("EX-57 core: WRITE_CAPS.MAX_TASK_OPS is 1", () => {
    expect(w.WRITE_CAPS?.MAX_TASK_OPS).toBe(1);
  });

  it("EX-60 core: WRITE_CAPS.SERVER_PER_MINUTE is 60", () => {
    expect(w.WRITE_CAPS?.SERVER_PER_MINUTE).toBe(60);
  });
});

describe("taskExcerpt", () => {
  it("EX-3 core: T1's 400-code-point body gives its first 280 code points and truncated:true; T2's 40-code-point body is whole and truncated:false", () => {
    const taskExcerpt = fn(c, "taskExcerpt");
    expect([...T1_BODY]).toHaveLength(400);
    expect([...T2_BODY]).toHaveLength(40);
    const one = taskExcerpt(T1_BODY);
    expect(one).toEqual({ excerpt: T1_EXCERPT, truncated: true });
    expect([...one.excerpt]).toHaveLength(280);
    // Code points, not UTF-16 units: the astral 280th character stays whole.
    expect(one.excerpt.endsWith("😀")).toBe(true);
    expect(taskExcerpt(T2_BODY)).toEqual({ excerpt: T2_BODY, truncated: false });
  });
});

describe("stageOf", () => {
  it('EX-2 core: tags #tracker, #stage:todo, #ticket:trk-1 under the `stage` namespace are stage "todo"', () => {
    const stageOf = fn(c, "stageOf");
    const rules = { default_stage_tag: "stage:todo", exclusive_namespaces: ["stage"] };
    expect(stageOf(["#tracker", "#stage:todo", "#ticket:trk-1"], rules)).toBe("todo");
    expect(stageOf(["#tracker", "#stage:doing"], rules)).toBe("doing");
    expect(stageOf(["#tracker"], rules)).toBeNull();
  });
});

describe("visibleRank", () => {
  it("EX-14 core: T1 alone in tag:stage::todo has rank 0; T2, not ranked, has rank null", () => {
    const visibleRank = fn(c, "visibleRank");
    const readable = new Set([T1, T2]);
    expect(visibleRank([T1], T1, readable)).toBe(0);
    expect(visibleRank([T1], T2, readable)).toBeNull();
  });

  it("EX-15 core: ranks [T3, T1] with T3 unreadable (the folder grantee gr) give T1 rank 0", () => {
    const visibleRank = fn(c, "visibleRank");
    expect(visibleRank([T3, T1], T1, new Set([T1, T2]))).toBe(0);
  });
});

describe("orderTaskRows", () => {
  it("EX-18 core: with no board, rows go newest updated_at first, ties by id ascending", () => {
    const orderTaskRows = fn(c, "orderTaskRows");
    const rows = [
      row({ id: "nodes/b", updated_at: "2026-12-14T09:00:00Z" }),
      row({ id: "nodes/c", updated_at: "2026-12-15T10:00:00Z" }),
      row({ id: "nodes/a", updated_at: "2026-12-14T09:00:00Z" }),
      row({ id: "nodes/d", updated_at: "2026-12-16T00:00:00Z" }),
    ];
    expect(orderTaskRows(rows).map((r: any) => r.id)).toEqual(["nodes/d", "nodes/c", "nodes/a", "nodes/b"]);
  });
});

describe("projectTaskRow", () => {
  it('EX-6 core: fields ["title","due"] project a row to exactly {id, title, due}', () => {
    const projectTaskRow = fn(c, "projectTaskRow");
    expect(projectTaskRow(row({}), ["title", "due"], false)).toEqual({ id: T1, title: "Fix login", due: "2026-12-20" });
  });

  it('EX-4 core: fields ["title","body"] project to {id, title, body} with all 400 code points', () => {
    const projectTaskRow = fn(c, "projectTaskRow");
    expect(projectTaskRow(row({}), ["title", "body"], false)).toEqual({ id: T1, title: "Fix login", body: T1_BODY });
  });

  it("EX-3 core: excerpt brings excerpt_truncated with it, and no body", () => {
    const projectTaskRow = fn(c, "projectTaskRow");
    const out = projectTaskRow(row({}), ["title", "excerpt"], false);
    expect(out).toEqual({ id: T1, title: "Fix login", excerpt: T1_EXCERPT, excerpt_truncated: true });
    expect(out).not.toHaveProperty("body");
  });

  it("EX-2 core: a projected row never carries author, collaborators or last_edit", () => {
    const projectTaskRow = fn(c, "projectTaskRow");
    const out = projectTaskRow(
      row({ author: "o@t.test", collaborators: ["ed@t.test"], last_edit: { by: "o@t.test" } }),
      TASK_FIELDS.filter((f) => !["body", "columns", "rank_key", "rank"].includes(f)),
      false,
    );
    for (const k of ["author", "collaborators", "last_edit"]) expect(out).not.toHaveProperty(k);
    expect(out).toMatchObject({ id: T1, title: "Fix login", ticket: "TRK-1", version: 4 });
  });
});

describe("via header", () => {
  it("EX-28 core: viaHeader(V@2, A@1, h, t) is nodes/tracker/board-view@2;nodes/tracker/app@1;h;t and parses back", () => {
    const viaHeader = fn(w, "viaHeader");
    const parseViaHeader = fn(w, "parseViaHeader");
    expect(viaHeader({ id: V, version: 2 }, { id: A, version: 1 }, "h", "t")).toBe(VIA);
    const via = parseViaHeader(VIA);
    expect(via).not.toBeNull();
    expect(JSON.stringify(via)).toContain(V);
    expect(JSON.stringify(via)).toContain(A);
    for (const bad of ["", "garbage", `${V}@2;${A}@1;h`, `${V}@x;${A}@1;h;t`, `https://evil.test@2;${A}@1;h;t`]) {
      expect(parseViaHeader(bad), bad).toBeNull();
    }
  });
});

describe("mergeRank", () => {
  const X = "nodes/add-sso";

  it("EX-37 core: stored [T4, T1], incoming [T1, X], T4 absent and readable → [T4, T1, X] (T4, which the view never showed, keeps its place)", () => {
    const mergeRank = fn(b, "mergeRank");
    expect(mergeRank([T4, T1], [T1, X], new Set([T1, T2, T3, T4, X]))).toEqual([T4, T1, X]);
  });

  it("EX-37 core: stored [T3, T1], incoming [T1, X], T3 absent and unreadable → [T3, T1, X]", () => {
    const mergeRank = fn(b, "mergeRank");
    expect(mergeRank([T3, T1], [T1, X], new Set([T1, T2, X]))).toEqual([T3, T1, X]);
  });

  it("EX-37 core: an unreadable id sent in incoming is dropped: stored [T1], incoming [T3, T1], T3 unreadable → [T1]", () => {
    const mergeRank = fn(b, "mergeRank");
    expect(mergeRank([T1], [T3, T1], new Set([T1, T2]))).toEqual([T1]);
  });

  it("EX-37 core: a full-column order behaves as before: stored [T1, T2], incoming [T2, T1] → [T2, T1]", () => {
    const mergeRank = fn(b, "mergeRank");
    expect(mergeRank([T1, T2], [T2, T1], new Set([T1, T2]))).toEqual([T2, T1]);
  });

  it("EX-85 core: stored [T1], incoming [T1] → [T1]", () => {
    const mergeRank = fn(b, "mergeRank");
    expect(mergeRank([T1], [T1], new Set([T1, T2]))).toEqual([T1]);
  });
});
