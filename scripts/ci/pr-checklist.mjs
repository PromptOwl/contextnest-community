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

/** CRLF and lone CR line ends → LF. */
const normalise = (body) => String(body ?? "").replace(/\r\n?/g, "\n");

/** The body as a reader sees it: HTML comments and code fences removed. */
function visibleText(text) {
  return text
    .replace(/<!--[\s\S]*?(?:-->|$)/g, "")
    .replace(/^[ \t]*(```|~~~)[^\n]*\n[\s\S]*?^[ \t]*\1[ \t]*$/gm, "");
}

// ClickUp references REVIEW.md still accepts: CU-<id>, [CU-<id>], an app.clickup.com/t/<id>
// link, or #<id>. ClickUp ids are lowercase letters and digits with at least one digit, so
// CU-TBD, cu-none and #Release2024 do not count. A bare #<id> must also be 7+ characters
// with a letter and not all hex, so issue numbers (#770) and colours (#ff00aa11) do not count.
const CLICKUP = [/\bCU-([0-9a-z]*\d[0-9a-z]*)\b/, /\bapp\.clickup\.com\/t\/([0-9a-z]*\d[0-9a-z]*)\b/];
const HASH_ID = /(?:^|[^\w#&])#([0-9a-z]{7,})\b/g;
const isClickUpHashId = (id) => /\d/.test(id) && /[a-z]/.test(id) && !/^[0-9a-f]+$/.test(id);

/**
 * Task links are read from the raw body with the review's own parser, so this check
 * passes and fails exactly where the Claude review does. ClickUp references are read
 * from the visible text only.
 */
function checkTicket(raw, visible, nestHosts) {
  const links = parseTaskLinks(raw, parseHosts(nestHosts));
  if (links.length > 0) {
    const bad = links.filter((l) => l.error);
    if (bad.length > 0) {
      return { ok: false, detail: bad.map((l) => `\`Task: ${l.raw}\` is ${l.error}`).join("; ") };
    }
    return { ok: true, detail: links.map((l) => `Task link to ${l.nodeId}`).join(", ") };
  }
  const clickUp =
    CLICKUP.map((re) => visible.match(re)?.[0]).find(Boolean) ??
    [...visible.matchAll(HASH_ID)].map((m) => m[1]).find(isClickUpHashId);
  if (clickUp) return { ok: true, detail: `ClickUp reference ${clickUp}` };
  return {
    ok: false,
    detail: "missing. Add a `Task: https://nest.promptowl.ai/nest/<nest-id>?doc=<node id>` line (the first line of the body), or a ClickUp reference.",
  };
}

/**
 * A heading line → `{ level, title }`, or null. `#` headings have level 1 to 6. A line that
 * is only bold text (`**Steps to test**`) is a heading of level 7, the lowest. Parsed
 * without backtracking regexes: a body line can be long.
 */
function heading(line) {
  const t = line.trim();
  const hashes = /^#{1,6}/.exec(t)?.[0];
  if (hashes) {
    const rest = t.slice(hashes.length);
    if (rest !== "" && rest[0] !== " " && rest[0] !== "\t") return null;
    let title = rest.trim();
    let end = title.length;
    while (end > 0 && title[end - 1] === "#") end--;
    if (end === 0 || title[end - 1] === " " || title[end - 1] === "\t") title = title.slice(0, end).trim();
    return { level: hashes.length, title };
  }
  if (t.startsWith("**")) {
    const close = t.indexOf("**", 2);
    if (close > 2 && !t.slice(2, close).includes("*")) {
      const after = t.slice(close + 2).trim();
      if (after === "" || after === ":") return { level: 7, title: t.slice(2, close).trim() };
    }
  }
  return null;
}

const STEPS_TITLE = /^(?:steps to test|how to test|testing steps)\b/i;

// A step that only reports checks ("Unit tests pass", "Ran unit tests", "npm test passes")
// or says nothing ("TBD", "...") tells a tester nothing.
const CHECK_SUBJECT =
  "(?:all |the )?(?:npm (?:run )?[\\w:-]+|(?:(?:unit|e2e|integration|playwright|vitest|regression|lint|type) )?(?:tests?|checks?|ci|build|lint|linting|typecheck|suite))";
const CHECK_VERB = "(?:all )?(?:pass|passes|passed|succeed|succeeds|succeeded|are green|is green|green|ok|work|works)";
const CHECK_REPORT = new RegExp(`^${CHECK_SUBJECT} ${CHECK_VERB}$`, "i");
const RAN_CHECKS =
  /^(?:i |we )?(?:ran|run|running) (?:the |all )?(?:(?:unit|e2e|integration|playwright|vitest|regression|lint|type) )?(?:tests?|checks?|ci|lint|linter|typecheck|build|suite)\b/i;
const PLACEHOLDER = /^(?:tbd|tba|todo|wip|none|n\/a)$/i;

function isTrivialStep(step) {
  const t = step.trim().replace(/[.!]+$/, "").trim();
  if (!/[a-z0-9]/i.test(t)) return true;
  if (PLACEHOLDER.test(t) || CHECK_REPORT.test(t)) return true;
  return RAN_CHECKS.test(t) && t.split(/\s+/).length <= 5;
}

/** A numbered list item (`1. …`, `2) …`) or a table row whose first cell is a number (`| 1 | … |`) → the step text. */
function stepText(line) {
  const item = /^\s*\d+[.)]\s+(\S.*)$/.exec(line);
  if (item) return item[1].trim();
  const t = line.trim();
  if (!t.startsWith("|")) return null;
  const cells = t.replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
  if (cells.length < 2 || !/^\d+$/.test(cells[0])) return null;
  const text = cells.slice(1).filter(Boolean).join(" — ");
  return text || null;
}

function checkSteps(text) {
  const lines = text.split("\n");
  let start = -1;
  let level = 0;
  for (let i = 0; i < lines.length; i++) {
    const h = heading(lines[i]);
    if (h && STEPS_TITLE.test(h.title)) {
      start = i;
      level = h.level;
      break;
    }
  }
  if (start === -1) {
    return { ok: false, detail: 'missing. Add a "## Steps to test" section with numbered steps a tester can follow.' };
  }
  // The section ends at the next heading of the same or a higher level: sub-headings
  // (### Setup) and bold labels (**Slack app**) inside a ## section belong to it.
  const section = [];
  for (const line of lines.slice(start + 1)) {
    const h = heading(line);
    if (h && h.level <= level) break;
    section.push(line);
  }
  const steps = section.map(stepText).filter(Boolean);
  if (steps.length > 0) {
    if (steps.every(isTrivialStep)) {
      return { ok: false, detail: '"tests pass" or a placeholder is not a step. Say where to go or what to run, what to do, and what the tester should see.' };
    }
    return { ok: true, detail: `${steps.length} step(s)` };
  }
  const na = section.join(" ").match(/\bN\/A\b[\s:—–-]*(.*)/i);
  const reason = na ? na[1].replace(/no user[- ]facing change/gi, "").replace(/[^a-z0-9]/gi, "") : "";
  if (na && reason.length >= 6) return { ok: true, detail: "N/A, with a reason" };
  return {
    ok: false,
    detail: na
      ? "N/A needs one line on why (for example `N/A — no user-facing change: CI only`)."
      : "the section has no numbered steps. Write 1., 2., 3.: where to go, what to do, what to see.",
  };
}

/** `body` (the PR description) → `{ ok, ticket: { ok, detail }, steps: { ok, detail } }`. */
export function checkPrBody(body, { nestHosts } = {}) {
  const raw = normalise(body);
  const visible = visibleText(raw);
  const ticket = checkTicket(raw, visible, nestHosts);
  const steps = checkSteps(visible);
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
