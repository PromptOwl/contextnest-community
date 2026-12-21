import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import yaml from "js-yaml";
import { checkPrBody } from "../scripts/ci/pr-checklist.mjs";
import { parseTaskLinks } from "../scripts/fetch-review-tasks.mjs";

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

  it("EX-7 text inside HTML comments and code fences does not count for Steps to test, and a one-line commented Task: line is no ticket", () => {
    const commented = `<!-- Task: ${link()} -->\n\n## Steps to test\n<!--\n1. Open the board.\n-->`;
    const fenced = "```\nTask: " + link() + "\n## Steps to test\n1. Open the board.\n```";
    for (const b of [commented, fenced]) expect(checkPrBody(b).steps.ok).toBe(false);
    // The review's parser does not see a Task: line that starts after `<!--`.
    expect(parseTaskLinks(commented)).toEqual([]);
    expect(checkPrBody(commented).ticket.ok).toBe(false);
  });

  it("EX-7 a valid Task: line inside a code fence counts for the ticket, as the review counts it", () => {
    const fenced = "```\nTask: " + link() + "\n## Steps to test\n1. Open the board.\n```";
    // Given: the review's parser reads the raw body and resolves the fenced line.
    expect(parseTaskLinks(fenced)).toEqual([expect.objectContaining({ nestId: NEST, nodeId: "nodes/projects/tasks/po-1801" })]);
    // Then the ticket check, which reads what the review reads, passes the ticket.
    const result = checkPrBody(fenced);
    expect(result.ticket.ok, result.ticket.detail).toBe(true);
    expect(result.steps.ok).toBe(false);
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

describe("PO-1812 PR checklist, QA round 1", () => {
  const ticket = `Task: ${link()}`;
  const steps = (lines: string[]) => lines.join("\n");

  it("EX-9 steps under ### Steps inside ## How to test pass: the section ends only at a heading of the same or a higher level", () => {
    const b = body(
      ticket,
      steps([
        "## How to test",
        "### Run (Docker only)",
        "Start the server with docker compose up and sign in as the admin.",
        "### Seed",
        "Create a nest called Demo with one card on its board.",
        "### Steps",
        "1. Open the Demo nest.",
        "2. Open the board.",
        "3. Drag the card to Done.",
        "4. Reload the page.",
        "5. See the card still in Done.",
      ]),
    );
    const result = checkPrBody(b);
    expect(result.steps.ok, result.steps.detail).toBe(true);
  });

  it("EX-10 a bold label line inside ## Steps to test does not end the section: the steps pass", () => {
    const b = body(
      ticket,
      steps([
        "## Steps to test",
        "**Slack app**",
        "1. Open the Slack app's Home tab.",
        "2. Press Connect a nest and pick Demo.",
        "3. See Demo listed under Connected nests.",
      ]),
    );
    const result = checkPrBody(b);
    expect(result.steps.ok, result.steps.detail).toBe(true);
  });

  it("EX-11 a numbered table under ## How to test passes: rows whose first cell is a number count as numbered steps", () => {
    const b = body(
      ticket,
      steps([
        "## How to test",
        "| # | EX | Do | Expect |",
        "|---|---|---|---|",
        "| 1 | EX-1 | Open the board | The card shows |",
        "| 2 | EX-2 | Drag the card to Done | The card is in Done after a reload |",
      ]),
    );
    const result = checkPrBody(b);
    expect(result.steps.ok, result.steps.detail).toBe(true);
  });

  it.each([
    "1. Ran unit tests",
    "1. npm test passes",
    "1. CI passes!",
    "1. Unit tests pass\n2. Lint passes",
    "1. TBD",
    "1. .",
    "1. ...",
  ])("EX-12 steps that only report checks, or say nothing, fail: %j", (list) => {
    const result = checkPrBody(body(ticket, `## Steps to test\n${list}`));
    expect(result.steps.ok, `steps accepted: ${JSON.stringify(list)}`).toBe(false);
    expect(result.steps.detail).toBeTruthy();
  });

  it.each(["CU-TBD", "CU-x", "cu-none", "#Release2024"])(
    "EX-13 %s with no Task: line is not a ticket: the ticket fails",
    (text) => {
      const result = checkPrBody(body(text));
      expect(result.ticket.ok, `ticket accepted: ${text}`).toBe(false);
      expect(result.ticket.detail).toBeTruthy();
    },
  );

  it("EX-14 a placeholder Task: line in a code fence fails the ticket, as the Claude review would: the check reads the text the review reads", () => {
    const placeholder = "Task: https://nest.promptowl.ai/nest/<nest-id>?doc=<node id>";
    const b = body(`${ticket}\n\nThe template's line, for reference:\n\n\`\`\`\n${placeholder}\n\`\`\``);
    // Given: the review's parser reads the raw body, fence included, and cannot resolve the placeholder.
    const review = parseTaskLinks(b);
    expect(review).toHaveLength(2);
    const unresolved = review.filter((l: { error?: string }) => l.error);
    expect(unresolved).toHaveLength(1);
    // When the checklist runs; Then the ticket fails with the review's reason.
    const result = checkPrBody(b);
    expect(result.ticket.ok, "the checklist passed a ticket the review cannot resolve").toBe(false);
    expect(result.ticket.detail).toContain(unresolved[0].error);
  });

  it.each(["#", "**"])(
    "EX-15 a body line of %s, 20,000 spaces and a letter returns within 1 s (no catastrophic regex backtracking)",
    (mark) => {
      const line = `${mark} x${" ".repeat(20000)}y`;
      const bodies = [line, `${body(ticket)}\n${line}`];
      // In a child process, so a runaway regex fails the test instead of hanging the worker.
      const script = [
        "const { checkPrBody } = await import(process.env.CHECKLIST_URL);",
        "const times = JSON.parse(process.env.BODIES).map((b) => { const t = performance.now(); checkPrBody(b); return performance.now() - t; });",
        "process.stdout.write(JSON.stringify(times));",
      ].join("\n");
      const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
        encoding: "utf8",
        timeout: 5000,
        env: {
          ...process.env,
          CHECKLIST_URL: pathToFileURL(join(repoRoot, "scripts/ci/pr-checklist.mjs")).href,
          BODIES: JSON.stringify(bodies),
        },
      });
      expect(r.signal, "checkPrBody was still running after 5 s").toBeNull();
      expect(r.status, r.stderr).toBe(0);
      const times: number[] = JSON.parse(r.stdout);
      expect(times).toHaveLength(2);
      for (const ms of times) expect(ms, "milliseconds for one checkPrBody call").toBeLessThan(1000);
    },
    20000,
  );

  it("EX-16 Steps to test `N/A — docs only` passes", () => {
    const result = checkPrBody(body(ticket, "## Steps to test\nN/A — docs only"));
    expect(result.steps.ok, result.steps.detail).toBe(true);
  });

  it("EX-16 `N/A — no user-facing change` with no further reason fails", () => {
    const result = checkPrBody(body(ticket, "## Steps to test\nN/A — no user-facing change"));
    expect(result.steps.ok, "a bare 'no user-facing change' was accepted").toBe(false);
    expect(result.steps.detail).toBeTruthy();
  });

  it("EX-16 `N/A — no user-facing change: CI only` passes", () => {
    const result = checkPrBody(body(ticket, "## Steps to test\nN/A — no user-facing change: CI only"));
    expect(result.steps.ok, result.steps.detail).toBe(true);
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
