/**
 * PO-1854: make tasks and documents from a selection — the server half.
 *
 * One server "convert" operation makes the task (or document) nodes and
 * rewrites the source lines in one write, shared by the UI and the MCP tool
 * `context_convert` ({ id, lines | heading, to: "task" | "document" }).
 * Each `EX-n` below is the ticket's row of the same id, at the layer that
 * proves its data, access and storage rules. The menu, the toast, Undo and
 * the checkbox journeys are the e2e suite `tests/features/make-tasks/`.
 *
 * Nest Fernhill: Priya Raman owns it, Dana Cole edits, Vic reads. The plan
 * "Q1 launch plan" has five checklist lines under "Before launch" and a
 * section "Launch day runbook" with one paragraph. Fernhill publishes edits
 * directly unless a row says otherwise.
 *
 * Contract this file assumes (from the ticket's MCP parity section):
 *   - `lines` is the selected source lines as they stand in the document
 *     (`- [ ] Book the venue for the launch event`); `heading` is the
 *     heading's text.
 *   - A converted line is stored as `- [ ] [[<task id>]]` or, per the approved
 *     decision 1, `- [ ] [[<task id>|<title>]]`. Both are accepted here.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  setupTestEnv,
  createTestApp,
  registerUser,
  jsonRequest,
  resetAuthRateLimit,
  settleSeals,
} from "./helpers.js";

// Review B3: a test sets `__convertRace` to land an edit while convert (or
// Undo) is between reading the document and writing it. The permission check
// runs in that window, so the hook fires there; otherwise it passes through.
vi.mock("../src/governance/stewardship-service.js", async (importOriginal) => {
  const orig: any = await importOriginal();
  return {
    ...orig,
    canCreateInNest: async (...a: any[]) => {
      const race = (globalThis as any).__convertRace;
      if (race) {
        (globalThis as any).__convertRace = null;
        await race();
      }
      return orig.canCreateInNest(...a);
    },
  };
});

const MCP_HEADERS = {
  "Content-Type": "application/json",
  Accept: "application/json, text/event-stream",
};

type User = { apiKey: string; userId: string; email: string };

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let priya: User, dana: User, vic: User, outsider: User, root: User;
let rpc = 1;

const enc = encodeURIComponent;
const PLAN_TITLE = "Q1 launch plan";
const FOLDER = "plans";
const TASKS = [
  "Book the venue for the launch event",
  "Send Juniper the renewal",
  "Draft the press note",
  "Order the launch banners",
  "Brief the support team",
];
const RUNBOOK_PARAGRAPH = "Doors open at nine. Priya opens, Dana runs the demo table, and the press call is at eleven.";
const PLAN_BODY = [
  `# ${PLAN_TITLE}`,
  "",
  "## Before launch",
  "",
  ...TASKS.map((t) => `- [ ] ${t}`),
  "",
  "## Launch day runbook",
  "",
  RUNBOOK_PARAGRAPH,
  "",
].join("\n");
const line = (t: string) => `- [ ] ${t}`;
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** `- [ ] [[<id>]]` or `- [ ] [[<id>|<title>]]` — the stored form of a converted line. */
const LINKED_LINE = /^- \[ \] \[\[([^\]|]+)(?:\|([^\]]*))?\]\]\s*$/;

async function mcp(
  apiKey: string,
  nestId: string,
  name: string,
  args: Record<string, unknown>,
): Promise<{ text: string; data: any; isError: boolean }> {
  const res = await app.request(`/nests/${nestId}/mcp`, {
    method: "POST",
    headers: { ...MCP_HEADERS, Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: rpc++, method: "tools/call", params: { name, arguments: args } }),
  });
  const ct = res.headers.get("content-type") || "";
  const body = ct.includes("application/json")
    ? await res.json()
    : res.status === 200
      ? JSON.parse((await res.text()).split("\n").find((l: string) => l.startsWith("data: "))!.slice(6))
      : { error: { message: `HTTP ${res.status}` } };
  if (body.error) return { text: String(body.error.message ?? ""), data: undefined, isError: true };
  const r = body.result;
  return {
    text: (r.content ?? []).map((c: any) => c.text ?? "").join(""),
    data: r.structuredContent,
    isError: r.isError === true,
  };
}

const get = (u: User, path: string) => jsonRequest(app, "GET", path, undefined, u.apiKey);

async function nodeOf(u: User, nestId: string, id: string) {
  const r = await get(u, `/nests/${nestId}/nodes/${enc(id)}`);
  return { status: r.status, node: r.data?.node };
}

async function bodyOf(u: User, nestId: string, id: string): Promise<string> {
  const { status, node } = await nodeOf(u, nestId, id);
  expect(status, `read ${id}`).toBe(200);
  return String(node.content ?? "");
}

async function versionsOf(nestId: string, id: string): Promise<number> {
  const r = await get(priya, `/nests/${nestId}/nodes/${enc(id)}/versions`);
  expect(r.status).toBe(200);
  return r.data.versions.length;
}

async function taskIds(nestId: string): Promise<string[]> {
  const r = await get(priya, `/nests/${nestId}/nodes?content=0`);
  expect(r.status).toBe(200);
  return r.data.nodes.filter((n: any) => n.type === "task").map((n: any) => n.id).sort();
}

/** The node ids every converted line of `body` links to, in order. */
function linkedIds(body: string): string[] {
  return body
    .split("\n")
    .map((l) => l.match(LINKED_LINE))
    .filter((m): m is RegExpMatchArray => !!m)
    .map((m) => m[1]);
}

/** A fresh Fernhill: Dana edits, Vic reads, the plan in folder `plans/`. */
async function fernhill(name: string, { review = false } = {}) {
  const nestId = (await jsonRequest(app, "POST", "/nests", { name }, priya.apiKey)).data.nest.id as string;
  for (const [u, permission] of [
    [dana, "write"],
    [vic, "read"],
  ] as const) {
    const r = await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: u.email, permission }, priya.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
  }
  const plan = await jsonRequest(
    app,
    "POST",
    `/nests/${nestId}/nodes`,
    { title: PLAN_TITLE, content: PLAN_BODY, folder: FOLDER },
    priya.apiKey,
  );
  expect(plan.status, JSON.stringify(plan.data)).toBe(201);
  const planId = plan.data.node.id as string;
  if (review) {
    // Fernhill sends edits to review: Priya reviews the whole nest.
    const nestPath = join(env.dataDir, "nests", nestId);
    mkdirSync(nestPath, { recursive: true });
    writeFileSync(join(nestPath, "stewards.yaml"), `nest:\n  - email: ${priya.email}, role: reviewer, can_approve: true\n`);
    const s = await jsonRequest(app, "POST", `/nests/${nestId}/stewards/sync`, {}, priya.apiKey);
    expect(s.status, JSON.stringify(s.data)).toBeLessThan(300);
  }
  await settleSeals();
  return { nestId, planId };
}

/** A key that reads Fernhill only: a read-only key of the nest's owner. */
async function readOnlyKey(nestId: string): Promise<string> {
  const k = await jsonRequest(app, "POST", "/auth/keys", { label: "read only", nest_id: nestId, capability: "read" }, priya.apiKey);
  expect(k.status, JSON.stringify(k.data)).toBe(201);
  return k.data.api_key;
}

/** A write key scoped to Fernhill, the kind an agent connects with. */
async function writeKey(nestId: string, label = "planning agent"): Promise<string> {
  const k = await jsonRequest(app, "POST", "/auth/keys", { label, nest_id: nestId }, priya.apiKey);
  expect(k.status, JSON.stringify(k.data)).toBe(201);
  return k.data.api_key;
}

beforeAll(async () => {
  env = setupTestEnv();
  app = await createTestApp("key", { superAdmins: ["root@fernhill.test"] });
  priya = await registerUser(app, "priya@fernhill.test", "Priya Raman");
  dana = await registerUser(app, "dana@fernhill.test", "Dana Cole");
  vic = await registerUser(app, "vic@fernhill.test", "Vic");
  await resetAuthRateLimit();
  outsider = await registerUser(app, "otto@elsewhere.test", "Otto Outsider");
  await resetAuthRateLimit();
  // The server superadmin: only they turn a nest's push-confirmation gate on (review B4).
  root = await registerUser(app, "root@fernhill.test", "Root");
  await resetAuthRateLimit();
}, 60_000);

afterAll(() => env.cleanup());

describe("PO-1854 context_convert: checklist lines become tasks", () => {
  it("EX-17 an agent's write key converts 3 lines in one call: 3 unassigned tasks in To do, the lines link them, and the result lists the ids and titles", async () => {
    // Given: an agent with a write key for Fernhill.
    const { nestId, planId } = await fernhill("Fernhill EX-17");
    // The Board's create path: a task with no tags lands in the nest's default stage.
    const rules = await jsonRequest(app, "PATCH", `/nests/${nestId}/settings`, { task_rules: { default_stage_tag: "stage:todo" } }, priya.apiKey);
    expect(rules.status, JSON.stringify(rules.data)).toBeLessThan(300);
    const key = await writeKey(nestId);
    const before = await versionsOf(nestId, planId);
    const picked = TASKS.slice(0, 3);

    // When: it calls context_convert with the plan, the 3 lines and to: task.
    const r = await mcp(key, nestId, "context_convert", { id: planId, lines: picked.map(line), to: "task" });

    // Then: the result matches EX-1 in one call …
    expect(r.isError, r.text).toBe(false);
    const body = await bodyOf(priya, nestId, planId);
    const ids = linkedIds(body);
    expect(ids, body).toHaveLength(3);
    // … every picked line now reads `- [ ] [[<task id>]]`, the other two are as typed …
    for (const t of picked) expect(body).not.toContain(line(t));
    for (const t of TASKS.slice(3)) expect(body).toContain(line(t));
    // … each id is a new task with that title, unassigned, not done, in To do,
    // in the same folder as the plan …
    const folderOf = (id: string) => id.slice(0, id.lastIndexOf("/"));
    for (const [i, id] of ids.entries()) {
      const { status, node } = await nodeOf(priya, nestId, id);
      expect(status, id).toBe(200);
      expect(node.type).toBe("task");
      expect(node.title).toBe(picked[i]);
      expect(node.assignee ?? null).toBeNull();
      expect(node.completed_at ?? null).toBeNull();
      expect((node.tags ?? []).map((t: string) => t.replace(/^#/, ""))).toContain("stage:todo");
      expect(folderOf(id)).toBe(folderOf(planId));
    }
    expect(await taskIds(nestId)).toEqual([...ids].sort());
    // … the plan took one write …
    expect(await versionsOf(nestId, planId)).toBe(before + 1);
    // … and the result lists the 3 task ids and titles.
    const listed = r.text + JSON.stringify(r.data ?? {});
    for (const [i, id] of ids.entries()) {
      expect(listed).toContain(id);
      expect(listed).toContain(picked[i]);
    }
  });

  it("EX-10 (MCP parity) to: document turns the heading and its paragraph into a document in the plan's folder, and the section becomes one link line", async () => {
    const { nestId, planId } = await fernhill("Fernhill EX-10");
    const r = await mcp(priya.apiKey, nestId, "context_convert", { id: planId, heading: "Launch day runbook", to: "document" });
    expect(r.isError, r.text).toBe(false);
    const body = await bodyOf(priya, nestId, planId);
    expect(body).not.toContain("## Launch day runbook");
    expect(body).not.toContain(RUNBOOK_PARAGRAPH);
    const docLine = body.split("\n").find((l) => /^\[\[[^\]]+\]\]\s*$/.test(l));
    expect(docLine, body).toBeDefined();
    const docId = docLine!.match(/^\[\[([^\]|]+)/)![1];
    const { status, node } = await nodeOf(priya, nestId, docId);
    expect(status).toBe(200);
    expect(node.title).toBe("Launch day runbook");
    expect(node.type ?? "document").toBe("document");
    expect(String(node.content)).toContain(RUNBOOK_PARAGRAPH);
    expect(docId.slice(0, docId.lastIndexOf("/"))).toBe(planId.slice(0, planId.lastIndexOf("/")));
    // The checklist is untouched.
    for (const t of TASKS) expect(body).toContain(line(t));
  });

  it("EX-4 (server) of 2 checklist lines and 1 bullet line, only the 2 checklist lines become tasks and the bullet line is unchanged", async () => {
    const { nestId, planId } = await fernhill("Fernhill EX-4");
    await jsonRequest(
      app,
      "PATCH",
      `/nests/${nestId}/nodes/${enc(planId)}`,
      { content: PLAN_BODY.replace(line(TASKS[2]), `- ${TASKS[2]}`) },
      priya.apiKey,
    );
    const r = await mcp(priya.apiKey, nestId, "context_convert", {
      id: planId,
      lines: [line(TASKS[0]), line(TASKS[1]), `- ${TASKS[2]}`],
      to: "task",
    });
    expect(r.isError, r.text).toBe(false);
    const body = await bodyOf(priya, nestId, planId);
    expect(linkedIds(body)).toHaveLength(2);
    expect(body).toContain(`- ${TASKS[2]}`);
    expect(await taskIds(nestId)).toHaveLength(2);
  });

  it("EX-5 (server) a line that already links a task is left as it is: 3 lines with 1 task make 2 new tasks", async () => {
    const { nestId, planId } = await fernhill("Fernhill EX-5");
    const first = await mcp(priya.apiKey, nestId, "context_convert", { id: planId, lines: [line(TASKS[0])], to: "task" });
    expect(first.isError, first.text).toBe(false);
    const [existing] = linkedIds(await bodyOf(priya, nestId, planId));
    const existingLine = (await bodyOf(priya, nestId, planId)).split("\n").find((l) => l.includes(existing))!;

    const r = await mcp(priya.apiKey, nestId, "context_convert", {
      id: planId,
      lines: [existingLine, line(TASKS[1]), line(TASKS[2])],
      to: "task",
    });
    expect(r.isError, r.text).toBe(false);
    const body = await bodyOf(priya, nestId, planId);
    const ids = linkedIds(body);
    expect(ids).toHaveLength(3);
    expect(ids[0]).toBe(existing);
    expect(await taskIds(nestId)).toHaveLength(3);
  });

  it("EX-16 (server) an empty checklist line makes no task and stays in the plan", async () => {
    const { nestId, planId } = await fernhill("Fernhill EX-16");
    await jsonRequest(
      app,
      "PATCH",
      `/nests/${nestId}/nodes/${enc(planId)}`,
      { content: PLAN_BODY.replace(line(TASKS[1]), "- [ ]") },
      priya.apiKey,
    );
    const r = await mcp(priya.apiKey, nestId, "context_convert", {
      id: planId,
      lines: [line(TASKS[0]), "- [ ]", line(TASKS[2])],
      to: "task",
    });
    expect(r.isError, r.text).toBe(false);
    const body = await bodyOf(priya, nestId, planId);
    expect(linkedIds(body)).toHaveLength(2);
    expect(body.split("\n")).toContain("- [ ]");
    expect(await taskIds(nestId)).toHaveLength(2);
  });
});

describe("PO-1854 context_convert: review rules", () => {
  it("EX-13 with review on, Dana's tasks follow Fernhill's rules like + Add task, the plan's change is her draft, and Vic sees the published plan without the links", async () => {
    // Given: Fernhill sends edits to review, the plan is published.
    const { nestId, planId } = await fernhill("Fernhill EX-13", { review: true });
    const published = await get(vic, `/nests/${nestId}/nodes/${enc(planId)}?approved_only=1`);
    expect(published.status).toBe(200);
    expect(String(published.data.node.content)).toContain(line(TASKS[0]));
    // "+ Add task" on the Board, as Dana: the rule the converted tasks must follow.
    const control = await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, { title: "Control task", content: "\n", type: "task" }, dana.apiKey);
    expect(control.status, JSON.stringify(control.data)).toBe(201);
    const controlStatus = control.data.node.status;

    // When: Dana makes 2 tasks in the plan.
    const r = await mcp(dana.apiKey, nestId, "context_convert", { id: planId, lines: [line(TASKS[0]), line(TASKS[1])], to: "task" });

    // Then: the tasks follow Fernhill's rules, the same as "+ Add task" …
    expect(r.isError, r.text).toBe(false);
    const danaBody = await bodyOf(dana, nestId, planId);
    const ids = linkedIds(danaBody);
    expect(ids).toHaveLength(2);
    for (const id of ids) expect((await nodeOf(dana, nestId, id)).node.status).toBe(controlStatus);
    // … the plan's change is in Dana's draft …
    const plan = (await nodeOf(priya, nestId, planId)).node;
    expect(plan.status).toBe("draft");
    // … and Vic sees the published plan, without the links, until it is approved.
    // (REST serves a member the working copy; the published plan is the
    // approved version, which is what the document page shows a reader.)
    const vicRead = await get(vic, `/nests/${nestId}/nodes/${enc(planId)}?approved_only=1`);
    expect(vicRead.status).toBe(200);
    const vicBody = String(vicRead.data.node.content ?? "");
    expect(vicBody).toContain(line(TASKS[0]));
    expect(vicBody).toContain(line(TASKS[1]));
    expect(linkedIds(vicBody)).toHaveLength(0);
  });
});

describe("PO-1854 context_convert: access", () => {
  it("EX-18 a read-only key is refused with \"You can't edit Q1 launch plan\" and nothing is made", async () => {
    const { nestId, planId } = await fernhill("Fernhill EX-18");
    const key = await readOnlyKey(nestId);
    const before = await versionsOf(nestId, planId);
    // The tool exists for a writer (otherwise this row proves nothing).
    const tools = await app.request(`/nests/${nestId}/mcp`, {
      method: "POST",
      headers: { ...MCP_HEADERS, Authorization: `Bearer ${priya.apiKey}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: rpc++, method: "tools/list", params: {} }),
    });
    const listed = await tools.text();
    expect(listed).toContain("context_convert");

    const r = await mcp(key, nestId, "context_convert", { id: planId, lines: TASKS.slice(0, 3).map(line), to: "task" });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("You can't edit Q1 launch plan");
    expect(await taskIds(nestId)).toEqual([]);
    expect(await bodyOf(priya, nestId, planId)).toBe(PLAN_BODY);
    expect(await versionsOf(nestId, planId)).toBe(before);
  });

  it("EX-12 (access) Vic, a reader, can't convert over MCP: refused, nothing made, and a converted plan's task lines can't be ticked by him", async () => {
    const { nestId, planId } = await fernhill("Fernhill EX-12");
    const made = await mcp(priya.apiKey, nestId, "context_convert", { id: planId, lines: [line(TASKS[0])], to: "task" });
    expect(made.isError, made.text).toBe(false);
    const [taskId] = linkedIds(await bodyOf(priya, nestId, planId));

    const r = await mcp(vic.apiKey, nestId, "context_convert", { id: planId, lines: [line(TASKS[1])], to: "task" });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("You can't edit Q1 launch plan");
    expect(await taskIds(nestId)).toEqual([taskId]);
    // Ticking writes the task's done tag: Vic can't make that write.
    const tick = await jsonRequest(app, "PATCH", `/nests/${nestId}/nodes/${enc(taskId)}`, { tags: ["done"] }, vic.apiKey);
    expect(tick.status).toBeGreaterThanOrEqual(403);
    expect((await nodeOf(priya, nestId, taskId)).node.completed_at ?? null).toBeNull();
  });

  for (const [label, who] of [["an outsider", () => outsider]] as const) {
    it(`access: ${label} can't convert and learns nothing of the plan (a member's control call converts)`, async () => {
      const { nestId, planId } = await fernhill(`Fernhill ${label}`);
      // Control: a member can.
      const ok = await mcp(priya.apiKey, nestId, "context_convert", { id: planId, lines: [line(TASKS[4])], to: "task" });
      expect(ok.isError, ok.text).toBe(false);
      const afterControl = await bodyOf(priya, nestId, planId);

      const r = await mcp(who().apiKey, nestId, "context_convert", { id: planId, lines: [line(TASKS[0])], to: "task" });
      expect(r.isError, r.text).toBe(true);
      for (const t of TASKS) expect(r.text).not.toContain(t);
      expect(r.text).not.toContain(RUNBOOK_PARAGRAPH);
      expect(await taskIds(nestId)).toHaveLength(1);
      expect(await bodyOf(priya, nestId, planId)).toBe(afterControl);
    });
  }
});

describe("PO-1854 review findings", () => {
  const CONCURRENT = "Dana: the venue is booked for the 14th.";
  /** A write key scoped to this nest, named for the test that uses it. */
  const agentKey = async (nestId: string, label: string) => {
    const k = await jsonRequest(app, "POST", "/auth/keys", { label, nest_id: nestId }, priya.apiKey);
    expect(k.status, JSON.stringify(k.data)).toBe(201);
    return k.data.api_key as string;
  };
  /** Dana's edit of the plan, landing while convert (or Undo) is mid-way. */
  const danaEditsMidway = (nestId: string, planId: string, body: string) => {
    (globalThis as any).__convertRace = async () => {
      const r = await jsonRequest(app, "PATCH", `/nests/${nestId}/nodes/${enc(planId)}`, { content: `${body}\n${CONCURRENT}\n` }, dana.apiKey);
      expect(r.status, JSON.stringify(r.data)).toBe(200);
    };
  };

  it("PO-1854 review B3: an edit that lands between convert reading the plan and writing it is kept: convert answers 409 and makes nothing", async () => {
    const { nestId, planId } = await fernhill("Fernhill review B3 convert");
    danaEditsMidway(nestId, planId, PLAN_BODY);

    const conv = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${enc(planId)}/convert`, { to: "task", lines: [line(TASKS[0])] }, priya.apiKey);
    (globalThis as any).__convertRace = null;

    expect.soft(await bodyOf(priya, nestId, planId), "Dana's edit").toContain(CONCURRENT);
    expect.soft(conv.status, JSON.stringify(conv.data)).toBe(409);
    expect.soft(await taskIds(nestId)).toHaveLength(0);
  });

  it("PO-1854 review B3: an edit that lands between Undo reading the plan and writing it is kept: Undo answers 409", async () => {
    const { nestId, planId } = await fernhill("Fernhill review B3 undo");
    const conv = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${enc(planId)}/convert`, { to: "task", lines: [line(TASKS[0])] }, priya.apiKey);
    expect(conv.status, JSON.stringify(conv.data)).toBe(200);
    danaEditsMidway(nestId, planId, conv.data.content);

    const undo = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${enc(planId)}/convert`, { undo: conv.data.made }, priya.apiKey);
    (globalThis as any).__convertRace = null;

    expect.soft(await bodyOf(priya, nestId, planId), "Dana's edit").toContain(CONCURRENT);
    expect.soft(undo.status, JSON.stringify(undo.data)).toBe(409);
  });

  it("PO-1854 review B3 (MCP): context_convert refuses, and keeps an edit that lands mid-way", async () => {
    const { nestId, planId } = await fernhill("Fernhill review B3 mcp");
    const key = await agentKey(nestId, "review B3 agent");
    danaEditsMidway(nestId, planId, PLAN_BODY);

    const r = await mcp(key, nestId, "context_convert", { id: planId, to: "task", lines: [line(TASKS[0])] });
    (globalThis as any).__convertRace = null;

    expect.soft(await bodyOf(priya, nestId, planId), "Dana's edit").toContain(CONCURRENT);
    expect.soft(r.isError, r.text).toBe(true);
    expect.soft(await taskIds(nestId)).toHaveLength(0);
  });

  it("PO-1854 review B4 / R2-B2: with the push-confirmation gate on, a key's context_convert and REST convert are refused before anything is written (a conversion can't be held)", async () => {
    const { nestId, planId } = await fernhill("Fernhill review B4");
    const gate = await jsonRequest(app, "PATCH", `/nests/${nestId}/settings`, { require_push_confirmation: true }, root.apiKey);
    expect(gate.status, JSON.stringify(gate.data)).toBeLessThan(300);
    const key = await agentKey(nestId, "review B4 agent");
    const queued = async () => {
      const r = await get(priya, `/nests/${nestId}/pending-pushes`);
      expect(r.status, JSON.stringify(r.data)).toBe(200);
      return r.data.count as number;
    };

    // Control: the gate holds this key's creates on both surfaces.
    const created = await mcp(key, nestId, "context_create", { title: "Agent note", content: "x", folder: FOLDER });
    expect(created.isError, created.text).toBe(true);
    expect(created.data?.code).toBe("PENDING_CONFIRMATION");
    const rest = await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, { title: "Rest note", content: "x", folder: FOLDER }, key);
    expect(rest.status, JSON.stringify(rest.data)).toBe(202);
    expect(rest.data.status).toBe("pending_confirmation");
    const heldBefore = await queued();

    // Decision (round 3): a conversion can't be held, so it is refused, saying why.
    const rconv = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${enc(planId)}/convert`, { to: "task", lines: [line(TASKS[1])] }, key);
    expect.soft(rconv.status, JSON.stringify(rconv.data)).toBe(409);
    expect.soft(String(rconv.data?.error ?? "")).toMatch(/holds agent writes for review/i);
    expect.soft(String(rconv.data?.error ?? "")).toMatch(/Make tasks/);
    const conv = await mcp(key, nestId, "context_convert", { id: planId, to: "task", lines: [line(TASKS[0])] });
    expect.soft(conv.isError, conv.text).toBe(true);
    expect.soft(conv.text).toMatch(/holds agent writes for review/i);
    expect.soft(conv.text).toMatch(/Make tasks/);

    expect.soft(await taskIds(nestId), "nothing made").toHaveLength(0);
    expect.soft(await queued(), "nothing queued for confirmation").toBe(heldBefore);
    expect.soft(await bodyOf(priya, nestId, planId), "the plan unchanged").toBe(PLAN_BODY);
  });

  it("PO-1854 review R2-P1: in a review-on nest, Undo of Dana's Make document after she submitted the document for review is refused and changes nothing", async () => {
    const { nestId, planId } = await fernhill("Fernhill review R2-P1", { review: true });
    const conv = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${enc(planId)}/convert`, { to: "document", heading: "Launch day runbook" }, dana.apiKey);
    expect(conv.status, JSON.stringify(conv.data)).toBe(200);
    const made = conv.data.made;
    expect(made).toHaveLength(1);
    const sub = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${enc(made[0].id)}/submit-review`, {}, dana.apiKey);
    expect(sub.status, JSON.stringify(sub.data)).toBeLessThan(300);
    const planBefore = await bodyOf(dana, nestId, planId);
    expect(planBefore).toContain(`[[${made[0].id}|`);

    const undo = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${enc(planId)}/convert`, { undo: made }, dana.apiKey);

    expect.soft([409, 423], JSON.stringify(undo.data)).toContain(undo.status);
    expect.soft(await bodyOf(dana, nestId, planId), "the plan keeps the link").toBe(planBefore);
    expect.soft((await nodeOf(dana, nestId, made[0].id)).status, "the document stays").toBe(200);
  });
});

describe("PR 806 review: the right line, the right title, a whole Undo", () => {
  /** Fernhill with the plan's body replaced. */
  const planWith = async (name: string, body: string) => {
    const f = await fernhill(name);
    const r = await jsonRequest(app, "PATCH", `/nests/${f.nestId}/nodes/${enc(f.planId)}`, { content: body }, priya.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    return f;
  };
  const convert = (nestId: string, planId: string, req: Record<string, unknown>) =>
    jsonRequest(app, "POST", `/nests/${nestId}/nodes/${enc(planId)}/convert`, req, priya.apiKey);

  it("B2: nth picks the second of two identical lines, a copy in a code block is not one, and without nth it is refused", async () => {
    const body = ["## A", "- [ ] Write tests", "", "```", "- [ ] Write tests", "```", "", "## B", "- [ ] Write tests", ""].join("\n");
    const { nestId, planId } = await planWith("Fernhill repeated lines", body);

    const vague = await mcp(priya.apiKey, nestId, "context_convert", { id: planId, to: "task", lines: ["- [ ] Write tests"] });
    expect(vague.isError, vague.text).toBe(true);
    expect(vague.text).toContain("more than once");
    expect(await taskIds(nestId)).toHaveLength(0);

    const r = await convert(nestId, planId, { to: "task", lines: ["- [ ] Write tests"], nth: [2] });
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    const lines = (r.data.content as string).split("\n");
    expect(lines[1]).toBe("- [ ] Write tests");
    expect(lines[4]).toBe("- [ ] Write tests");
    expect(lines[8]).toBe(`- [ ] [[${r.data.made[0].id}|Write tests]]`);
  });

  it("bot review 1: with the push-confirmation gate on, a key's Undo is refused and changes nothing", async () => {
    const { nestId, planId } = await fernhill("Fernhill gated undo");
    const key = await writeKey(nestId, "gated undo agent");
    const conv = await convert(nestId, planId, { to: "task", lines: [line(TASKS[0])], nth: [1] });
    expect(conv.status, JSON.stringify(conv.data)).toBe(200);
    const gate = await jsonRequest(app, "PATCH", `/nests/${nestId}/settings`, { require_push_confirmation: true }, root.apiKey);
    expect(gate.status, JSON.stringify(gate.data)).toBeLessThan(300);

    const undo = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${enc(planId)}/convert`, { undo: conv.data.made }, key);
    expect(undo.status, JSON.stringify(undo.data)).toBe(409);
    expect(String(undo.data?.error ?? "")).toMatch(/holds agent writes for review/i);
    expect(await bodyOf(priya, nestId, planId)).toBe(conv.data.content);
    expect(await taskIds(nestId)).toHaveLength(1);
  });

  it("bot review 3: a malformed nth is a 400 that says so, and nothing is made", async () => {
    const { nestId, planId } = await fernhill("Fernhill bad nth");
    for (const nth of [[0], ["x"], [1.5], [null], 1]) {
      const r = await convert(nestId, planId, { to: "task", lines: [line(TASKS[0])], nth });
      expect(r.status, JSON.stringify(nth)).toBe(400);
      expect(String(r.data?.error ?? "")).toContain("nth must be");
    }
    expect(await taskIds(nestId)).toHaveLength(0);
  });

  it("B2: nth picks the second of two identical headings, and without nth it is refused", async () => {
    const { nestId, planId } = await planWith("Fernhill repeated headings", "## Notes\n\nFirst.\n\n## Notes\n\nSecond.\n");
    expect((await convert(nestId, planId, { to: "document", heading: "Notes" })).status).toBe(400);

    const r = await convert(nestId, planId, { to: "document", heading: "Notes", nth: [2] });
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    expect(r.data.content).toContain("First.");
    expect(r.data.content).not.toContain("Second.");
    expect(await bodyOf(priya, nestId, r.data.made[0].id)).toContain("Second.");
  });

  it("titles keep their underscores, a coloured line converts, and a title with brackets still links", async () => {
    const body = [
      "- [ ] Rename user\\_id",
      '- [ ] <span style="color: red">Call</span> **Juniper**',
      "- [ ] Call Bob \\[P1\\]",
      "",
    ].join("\n");
    const { nestId, planId } = await planWith("Fernhill titles", body);
    // As the page sends them: the text as read.
    const r = await convert(nestId, planId, {
      to: "task",
      lines: ["- [ ] Rename user_id", "- [ ] Call Juniper", "- [ ] Call Bob [P1]"],
      nth: [1, 1, 1],
    });
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    expect(r.data.made.map((m: any) => m.title)).toEqual(["Rename user_id", "Call Juniper", "Call Bob [P1]"]);
    expect(linkedIds(r.data.content)).toEqual(r.data.made.map((m: any) => m.id));
  });

  it("B6: Undo still finds its line after the page was edited and saved, and keeps what was typed", async () => {
    const { nestId, planId } = await fernhill("Fernhill undo after typing");
    const conv = await convert(nestId, planId, { to: "task", lines: [line(TASKS[0])], nth: [1] });
    expect(conv.status, JSON.stringify(conv.data)).toBe(200);
    // The editor's save rewrites the bullet; Priya added a sentence.
    const typed = `${String(conv.data.content).replace(`- [ ] [[${conv.data.made[0].id}`, `* [ ] [[${conv.data.made[0].id}`)}\nTyped after.\n`;
    const edit = await jsonRequest(app, "PATCH", `/nests/${nestId}/nodes/${enc(planId)}`, { content: typed }, priya.apiKey);
    expect(edit.status, JSON.stringify(edit.data)).toBe(200);

    const undo = await convert(nestId, planId, { undo: conv.data.made });
    expect(undo.status, JSON.stringify(undo.data)).toBe(200);
    expect(undo.data.content).toContain(line(TASKS[0]));
    expect(undo.data.content).toContain("Typed after.");
    expect(await taskIds(nestId)).toHaveLength(0);
  });
});
