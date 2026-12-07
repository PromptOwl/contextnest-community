import { describe, expect, it } from "vitest";
import { parseHosts, parseTaskLinks } from "../scripts/fetch-review-tasks.mjs";

const NEST_A = "0918c6ae-07a2-4ba2-b0b8-cd8f254b23a2";
const NEST_B = "85a00c5d-8c76-4331-9222-8b96fa7597a0";
const link = (doc: string, nest = NEST_A, host = "nest.promptowl.ai") =>
  `https://${host}/nest/${nest}?doc=${encodeURIComponent(doc)}`;

describe("parseTaskLinks", () => {
  it("takes host and nest id from each Task: line of a rollup PR", () => {
    const body = `Task: ${link("nodes/projects/tasks/a")} (po-1)\nTask: ${link("nodes/projects/tasks/b", NEST_B)}\n\n## Summary`;
    expect(parseTaskLinks(body)).toEqual([
      { raw: link("nodes/projects/tasks/a"), origin: "https://nest.promptowl.ai", nestId: NEST_A, nodeId: "nodes/projects/tasks/a" },
      { raw: link("nodes/projects/tasks/b", NEST_B), origin: "https://nest.promptowl.ai", nestId: NEST_B, nodeId: "nodes/projects/tasks/b" },
    ]);
  });

  it("accepts a host that NEST_HOSTS adds", () => {
    const [result] = parseTaskLinks(`Task: ${link("nodes/x", NEST_A, "nest.example.org")}`, parseHosts("nest.promptowl.ai, Nest.Example.org"));
    expect(result).toMatchObject({ origin: "https://nest.example.org", nestId: NEST_A, nodeId: "nodes/x" });
  });

  it("returns nothing when there is no Task: line", () => {
    expect(parseTaskLinks("CU-123 only")).toEqual([]);
    expect(parseTaskLinks(undefined)).toEqual([]);
  });

  it.each([
    ["not a URL", "Task: po-1461"],
    ["host not in NEST_HOSTS", `Task: ${link("nodes/x", NEST_A, "evil.example.com")}`],
    ["plain http", `Task: ${link("nodes/x").replace("https:", "http:")}`],
    ["nest id that is not a UUID", `Task: ${link("nodes/x", "..%2Fauth")}`],
    ["path traversal", `Task: ${link("nodes/../../auth/keys")}`],
    ["node id not under nodes/", `Task: ${link("projects/tasks/a")}`],
  ])("flags %s as unresolved, so the key is never sent", (_name, body) => {
    const [result] = parseTaskLinks(body);
    expect(result.error).toBeTruthy();
    expect(result.origin).toBeUndefined();
  });
});

describe("parseHosts", () => {
  it("falls back to nest.promptowl.ai when unset or empty", () => {
    expect(parseHosts(undefined)).toEqual(["nest.promptowl.ai"]);
    expect(parseHosts(" , ")).toEqual(["nest.promptowl.ai"]);
  });
});
