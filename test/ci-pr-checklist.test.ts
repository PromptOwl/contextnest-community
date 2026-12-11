import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import yaml from "js-yaml";
import { checkPrBody } from "../scripts/ci/pr-checklist.mjs";

/**
 * The PR checklist check: the two always-blocking REVIEW.md items (a ticket,
 * and Steps to test), checked without AI on every edit of the PR body. The
 * Claude review no longer reruns on body edits, so this check is what turns
 * green when an author fixes the body. It checks that the items are there;
 * whether the steps really exercise the change is still the review's call.
 */

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const workflow = (file: string) =>
  yaml.load(readFileSync(join(repoRoot, ".github/workflows", file), "utf8")) as any;

const NEST = "0918c6ae-07a2-4ba2-b0b8-cd8f254b23a2";
const link = (doc = "nodes/projects/tasks/po-1801", host = "nest.promptowl.ai") =>
  `https://${host}/nest/${NEST}?doc=${encodeURIComponent(doc)}`;
const STEPS = "## Steps to test\n1. Open Server settings.\n2. Turn on Reader mode and press Save.\n3. See \"Saved\", and Reader mode still on after a reload.\n";
const body = (ticket: string, steps = STEPS) => `${ticket}\n\n## Summary\nSomething useful.\n\n${steps}`;

describe("PR checklist", () => {
  it("EX-1 a filled-in body passes both items", () => {
    const result = checkPrBody(body(`Task: ${link()} (po-1801)`));
    expect(result).toMatchObject({ ok: true, ticket: { ok: true }, steps: { ok: true } });
  });

  it("EX-1 a body saved by GitHub's web editor (CRLF line ends) passes the same way", () => {
    const crlf = body(`Task: ${link()}`).replace(/\n/g, "\r\n");
    expect(checkPrBody(crlf)).toMatchObject({ ok: true, ticket: { ok: true }, steps: { ok: true } });
  });

  it("EX-2 the unfilled PR template fails both items", () => {
    const template = readFileSync(join(repoRoot, ".github/pull_request_template.md"), "utf8");
    const result = checkPrBody(template);
    expect(result.ok).toBe(false);
    expect(result.ticket.ok).toBe(false);
    expect(result.steps.ok).toBe(false);
  });

  it.each(["CU-86b1x2abc", "[CU-86b1x2abc] Fix the board", "ClickUp #86b1x2abc", "https://app.clickup.com/t/86b1x2abc"])(
    "EX-3 a ClickUp reference counts as the ticket: %s",
    (ticket) => {
      expect(checkPrBody(body(ticket)).ticket.ok).toBe(true);
    },
  );

  it("EX-3 markdown headings, short issue numbers and colours are not ClickUp ids", () => {
    expect(checkPrBody(body("Follows #770. Colours #000000 and #ff00aa11 are unchanged.")).ticket.ok).toBe(false);
  });

  it.each([
    ["not a URL", "Task: TBD"],
    ["not a URL", "Task: po-1461"],
    ["not a URL", `Task: [the task](${link()})`],
    ["not a nest task link", "Task: https://example.com/somewhere"],
    ["not in NEST_HOSTS", `Task: ${link(undefined, "nest.example.org")}`],
  ])("EX-4 a Task: line that is %s fails, with the review's reason", (reason, ticket) => {
    const result = checkPrBody(body(ticket));
    expect(result.ticket.ok).toBe(false);
    expect(result.ticket.detail).toContain(reason);
  });

  it("EX-4 a rollup body fails when any one of its Task: lines does not resolve", () => {
    expect(checkPrBody(body(`Task: ${link()}\nTask: ${link("nodes/projects/tasks/po-2")}`)).ticket.ok).toBe(true);
    expect(checkPrBody(body(`Task: ${link()}\nTask: TBD`)).ticket.ok).toBe(false);
  });

  it("EX-4 a host that NEST_HOSTS adds is accepted", () => {
    const ticket = `Task: ${link(undefined, "nest.example.org")}`;
    expect(checkPrBody(body(ticket), { nestHosts: "nest.promptowl.ai, nest.example.org" }).ticket.ok).toBe(true);
  });

  it.each([
    "### How to test\n1. Open the board.\n2. Drag a card.",
    "## Testing steps\n1) Open the board.\n2) Drag a card.",
    "**Steps to test**\n\n1. Open the board.",
    "## Steps to test\n\nN/A — no user-facing change: this only changes the CI workflows.",
  ])("EX-5 a Steps to test section in another accepted form passes: %#", (steps) => {
    expect(checkPrBody(body(`Task: ${link()}`, steps)).steps.ok).toBe(true);
  });

  it.each([
    ["no section", "## Notes\n1. Open the board."],
    ["an empty step", "## Steps to test\n1. "],
    ["a bare N/A", "## Steps to test\nN/A"],
    ["steps under the next heading only", "## Steps to test\n\n## Known red\n1. None"],
    ["only 'tests pass'", "## Steps to test\n1. Unit tests pass\n2. CI is green"],
  ])("EX-6 Steps to test with %s fails", (_case, steps) => {
    const result = checkPrBody(body(`Task: ${link()}`, steps));
    expect(result.steps.ok).toBe(false);
    expect(result.steps.detail).toBeTruthy();
  });

  it("EX-7 text inside HTML comments and code fences does not count", () => {
    const commented = `<!-- Task: ${link()} -->\n\n## Steps to test\n<!--\n1. Open the board.\n-->`;
    const fenced = "```\nTask: " + link() + "\n## Steps to test\n1. Open the board.\n```";
    for (const b of [commented, fenced]) {
      const result = checkPrBody(b);
      expect(result.ticket.ok).toBe(false);
      expect(result.steps.ok).toBe(false);
    }
  });

  it("EX-7 a code block inside a real step is fine", () => {
    const steps = "## Steps to test\n1. Run:\n   ```bash\n   npm run regression:plan\n   ```\n2. See the plan.";
    expect(checkPrBody(body(`Task: ${link()}`, steps)).steps.ok).toBe(true);
  });

  it("EX-8 an empty or missing body fails both items without throwing", () => {
    for (const b of [undefined, null, "", "   \n"]) {
      const result = checkPrBody(b as any);
      expect(result).toMatchObject({ ok: false, ticket: { ok: false }, steps: { ok: false } });
    }
  });
});

describe("workflow wiring", () => {
  it("the checklist reruns on every body edit, push and reopen, and reads the body only from env", () => {
    const wf = workflow("pr-checklist.yml");
    expect(wf.on.pull_request.types).toEqual(
      expect.arrayContaining(["opened", "edited", "synchronize", "reopened", "ready_for_review"]),
    );
    const job = wf.jobs.checklist;
    expect(job.name).toBe("PR checklist");
    const step = job.steps.find((s: any) => String(s.run ?? "").includes("scripts/ci/pr-checklist.mjs"));
    expect(step.env.PR_BODY).toBe("${{ github.event.pull_request.body }}");
    expect(step.env.NEST_HOSTS).toBe("${{ vars.NEST_HOSTS }}");
    // The body is untrusted: never interpolated into the shell.
    expect(step.run).not.toContain("${{");
    expect(wf.permissions).toEqual({ contents: "read" });
  });

  it("the Claude review leaves body edits to the checklist and skips drafts", () => {
    const wf = workflow("claude-code-review.yml");
    const types: string[] = wf.on.pull_request.types;
    expect(types).not.toContain("edited");
    expect(types).toEqual(expect.arrayContaining(["opened", "synchronize", "reopened", "ready_for_review"]));
    expect(wf.jobs["claude-review"].if).toBe("${{ !github.event.pull_request.draft }}");
  });
});
