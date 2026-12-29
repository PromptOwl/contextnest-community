/**
 * PO-1855 EX-19: a public reader of a plan whose linked tasks are not public.
 *
 * "Q1 launch plan" has a public link (`/p/:slug`), and none of its linked
 * tasks are public. An anonymous reader opens the link: each task line shows
 * "1 item you can't open", with no +. The task lines are written the way
 * PO-1854 writes a converted line (`- [ ] [[<task id>|<title>]]`, approved
 * decision 1), so the label in the source is the task's title, and the page
 * must not show it.
 *
 * Note for the reviewer: PO-1641 (test/publish-wikilinks.test.ts EX-2/EX-3/
 * EX-5) renders a non-public target as its written label. This file covers
 * only the task lines of EX-19; how the two rules meet for other links is an
 * open question on the ticket ("Check against the open row for public reader
 * wikilinks").
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest } from "./helpers.js";

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let priya: { apiKey: string; userId: string; email: string };
let nestId: string;
let html: string;

const TASKS = ["Book the venue for the launch event", "Send Juniper the renewal", "Draft the press note"];
const TASK_BODIES = ["Two rooms.", "Send the renewal to Juniper before the end of the month.", "Three paragraphs."];

/** The rendered document body, without the page chrome around it. */
function mainOf(page: string): string {
  const m = page.match(/<main>([\s\S]*?)<\/main>/);
  return m ? m[1] : page;
}

beforeAll(async () => {
  env = setupTestEnv();
  app = await createTestApp("key");
  priya = await registerUser(app, "priya@fernhill.test", "Priya Raman");
  nestId = (await jsonRequest(app, "POST", "/nests", { name: "Fernhill" }, priya.apiKey)).data.nest.id;
  const ids: string[] = [];
  for (const [i, title] of TASKS.entries()) {
    const r = await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, { title, content: TASK_BODIES[i], type: "task", folder: "plans" }, priya.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBe(201);
    ids.push(r.data.node.id);
  }
  const plan = await jsonRequest(
    app,
    "POST",
    `/nests/${nestId}/nodes`,
    {
      title: "Q1 launch plan",
      folder: "plans",
      content: ["# Q1 launch plan", "", "Before launch:", "", ...ids.map((id, i) => `- [ ] [[${id}|${TASKS[i]}]]`), ""].join("\n"),
    },
    priya.apiKey,
  );
  expect(plan.status, JSON.stringify(plan.data)).toBe(201);
  const pub = await jsonRequest(app, "POST", `/nests/${nestId}/publications`, { node_id: plan.data.node.id, access_mode: "public" }, priya.apiKey);
  expect(pub.status, JSON.stringify(pub.data)).toBe(201);
  const res = await app.request(`/p/${pub.data.publish.slug}`);
  expect(res.status).toBe(200);
  html = await res.text();
});

afterAll(() => env.cleanup());

describe("PO-1855 public reader and linked tasks", () => {
  it("EX-19 an anonymous reader of the plan's public link sees \"1 item you can't open\" on each task line, no task title and no +", () => {
    const body = mainOf(html);
    // The plan itself is served.
    expect(body).toContain("Before launch:");
    // Each of the 3 task lines says it can't be opened …
    expect(body.match(/1 item you can(?:'|&#39;|&#x27;|’)t open/g) ?? []).toHaveLength(3);
    // … and nothing names or opens a task.
    for (const t of TASKS) expect(html).not.toContain(t);
    for (const b of TASK_BODIES) expect(html).not.toContain(b);
    expect(html).not.toContain("nodes/plans/");
    expect(body).not.toMatch(/data-testid="wiki-embed-toggle"|aria-label="Open in place"/);
  });
});
