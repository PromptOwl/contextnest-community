#!/usr/bin/env node
// The two always-blocking items of the REVIEW.md "Required PR checklist",
// checked without AI: a ticket reference, and a Steps to test section. It runs
// on every edit of the PR body, so fixing the body turns the check green
// without a new Claude review. It checks that the items are there; whether the
// steps really exercise the change is still the reviewer's call.
//
// Usage: PR_BODY=… [NEST_HOSTS=a.com,b.com] node scripts/ci/pr-checklist.mjs
// Exits 1 when an item is missing, with the reason on the run's Summary page.
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { parseHosts, parseTaskLinks } from "../fetch-review-tasks.mjs";

/** The body as a reader sees it: CRLF line ends normalised, HTML comments and code fences removed. */
function visibleText(body) {
  return String(body ?? "")
    .replace(/\r\n?/g, "\n")
    .replace(/<!--[\s\S]*?(?:-->|$)/g, "")
    .replace(/^[ \t]*(```|~~~)[^\n]*\n[\s\S]*?^[ \t]*\1[ \t]*$/gm, "");
}

// ClickUp references REVIEW.md still accepts: CU-<id>, [CU-<id>], an app.clickup.com/t/<id>
// link, or #<id>. A bare #<id> must look like a ClickUp id (7+ letters and digits, at least
// one of each, not all hex), so issue numbers (#770) and colours (#ff00aa11) do not count.
const CLICKUP = [/\bCU-[0-9a-z]+\b/i, /\bapp\.clickup\.com\/t\/[0-9a-z]+/i];
const HASH_ID = /(?:^|[^\w#&])#([0-9a-z]{7,})\b/gi;
const isClickUpHashId = (id) => /\d/.test(id) && /[a-z]/i.test(id) && !/^[0-9a-f]+$/i.test(id);

function checkTicket(text, nestHosts) {
  const links = parseTaskLinks(text, parseHosts(nestHosts));
  if (links.length > 0) {
    const bad = links.filter((l) => l.error);
    if (bad.length > 0) {
      return { ok: false, detail: bad.map((l) => `\`Task: ${l.raw}\` is ${l.error}`).join("; ") };
    }
    return { ok: true, detail: links.map((l) => `Task link to ${l.nodeId}`).join(", ") };
  }
  const clickUp =
    CLICKUP.map((re) => text.match(re)?.[0]).find(Boolean) ??
    [...text.matchAll(HASH_ID)].map((m) => m[1]).find(isClickUpHashId);
  if (clickUp) return { ok: true, detail: `ClickUp reference ${clickUp}` };
  return {
    ok: false,
    detail: "missing. Add a `Task: https://nest.promptowl.ai/nest/<nest-id>?doc=<node id>` line (the first line of the body), or a ClickUp reference.",
  };
}

const HEADING = /^(?:#{1,6}[ \t]+(.+?)[ \t]*#*[ \t]*|\*\*([^*\n]+?)\*\*:?[ \t]*)$/;
const STEPS_TITLE = /^(?:steps to test|how to test|testing steps)\b/i;
// A step that only reports CI ("Unit tests pass", "CI is green") tells a tester nothing.
const TRIVIAL_STEP =
  /^(?:all |the )?(?:(?:unit|e2e|integration|playwright|vitest|regression) )?(?:tests?|ci|checks?|build) (?:all )?(?:pass|passes|passed|succeed|succeeds|are green|is green|green|ok)\.?$/i;

function checkSteps(text) {
  const lines = text.split("\n");
  const start = lines.findIndex((l) => {
    const m = l.trim().match(HEADING);
    return m && STEPS_TITLE.test((m[1] ?? m[2]).trim());
  });
  if (start === -1) {
    return { ok: false, detail: 'missing. Add a "## Steps to test" section with numbered steps a tester can follow.' };
  }
  const section = [];
  for (const line of lines.slice(start + 1)) {
    if (HEADING.test(line.trim())) break;
    section.push(line);
  }
  const steps = section.map((l) => l.match(/^\s*\d+[.)]\s+(\S.*)$/)?.[1]?.trim()).filter(Boolean);
  if (steps.length > 0) {
    if (steps.every((s) => TRIVIAL_STEP.test(s))) {
      return { ok: false, detail: '"tests pass" is not a step. Say where to go or what to run, what to do, and what the tester should see.' };
    }
    return { ok: true, detail: `${steps.length} step(s)` };
  }
  const na = section.join(" ").match(/\bN\/A\b[\s:—–-]*(.*)/i);
  if (na && na[1].replace(/[^a-z0-9]/gi, "").length >= 10) return { ok: true, detail: "N/A, with a reason" };
  return {
    ok: false,
    detail: na
      ? "N/A needs one line on why (for example `N/A — no user-facing change: CI only`)."
      : "the section has no numbered steps. Write 1., 2., 3.: where to go, what to do, what to see.",
  };
}

/** `body` (the PR description) → `{ ok, ticket: { ok, detail }, steps: { ok, detail } }`. */
export function checkPrBody(body, { nestHosts } = {}) {
  const text = visibleText(body);
  const ticket = checkTicket(text, nestHosts);
  const steps = checkSteps(text);
  return { ok: ticket.ok && steps.ok, ticket, steps };
}

function main() {
  const result = checkPrBody(process.env.PR_BODY, { nestHosts: process.env.NEST_HOSTS });
  const line = (name, item) => `- ${item.ok ? "✅" : "🔴"} ${name}: ${item.detail}`;
  const summary = ["### PR checklist", line("Ticket", result.ticket), line("Steps to test", result.steps), ""];
  if (!result.ok) summary.push("Edit the PR description to fix it: this check runs again on every edit. See REVIEW.md, \"Required PR checklist\".", "");
  console.log(summary.join("\n"));
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary.join("\n")}\n`);
  for (const [name, item] of [["Ticket", result.ticket], ["Steps to test", result.steps]]) {
    // Workflow commands end at a newline; the details are single-line already.
    if (!item.ok) console.log(`::error title=PR checklist: ${name}::${item.detail.replace(/[\r\n]+/g, " ")}`);
  }
  process.exitCode = result.ok ? 0 : 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();
