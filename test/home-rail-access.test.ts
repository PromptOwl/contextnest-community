/**
 * PO-1628 (One nest shape, story 4): the Home rail reads My tasks and Needs
 * your decision from My Work — `GET /me/work?sections=assigned,decisions`
 * and its MCP twin `context_my_work`. `decisions` is what waits on the caller
 * in every nest they can read: for each nest, exactly what that nest's Stream
 * counts under Needs your decision (one function, `waitingOn`; red team
 * 2026-12-07). It replaced the `external` section, which listed external
 * edits only and sat beside a second list of reviews.
 *
 * The rule under test (epic rule 1): nobody learns of a task or a decision
 * they cannot read or decide, not in the rail and not in its counts. A task or
 * an edit in a nest the viewer lost access to is gone, with no placeholder.
 *
 *   EX-30 / EX-20  My tasks: open tasks assigned to me, due first, each with its nest
 *   EX-29 (style)  a nest the viewer lost access to: its task and its decision vanish
 *   decisions      only what the caller may decide; only when asked for
 *   parity         MCP context_my_work returns the same `decisions` and `assigned`;
 *                  each nest's rows are that nest's Stream count
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";

type User = { apiKey: string; userId: string; email: string };

const MCP_HEADERS = {
  "Content-Type": "application/json",
  Accept: "application/json, text/event-stream",
};

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let priya: User; // owns Fernhill and Juniper rollout
let dana: User; // editor in Fernhill only
let vic: User; // reader in Fernhill
let fernhill: string; // governed (review on), self-approve off: its owner may not decide
let juniper: string; // governed (review on), self-approve on: its owner decides
let openNest: string; // stewardship off: an editor decides its external edits
let danaCollab: string; // Dana's collaborator row on Fernhill

const POLICY = "nodes/escalation-policy";
const PLAYBOOK = "nodes/rollout-playbook";
const NOTES = "nodes/team-notes";

async function must(r: Promise<{ status: number; data: any }>, status?: number) {
  const res = await r;
  if (status) expect(res.status, JSON.stringify(res.data)).toBe(status);
  else expect(res.status, JSON.stringify(res.data)).toBeLessThan(300);
  return res.data;
}
const get = (path: string, u: User) => jsonRequest(app, "GET", path, undefined, u.apiKey);
const post = (path: string, body: unknown, u: User) => jsonRequest(app, "POST", path, body, u.apiKey);
const patch = (path: string, body: unknown, u: User) => jsonRequest(app, "PATCH", path, body, u.apiKey);

const fileOf = (nest: string, node: string) => join(process.env.DATA_ROOT!, "nests", nest, `${node}.md`);

/** Type into a document's file behind the server's back and have it picked up. */
async function stageExternalEdit(nest: string, node: string) {
  writeFileSync(fileOf(nest, node), `${readFileSync(fileOf(nest, node), "utf-8")}\n\ntyped straight into the file\n`);
  await must(post(`/nests/${nest}/external-edits/scan`, {}, priya));
  const pending = (await must(get(`/nests/${nest}/nodes/${node}/external-edits`, priya))).pending;
  expect(pending, `${node} has a pending external edit`).toBeTruthy();
  return pending.suggestion_id as string;
}

async function task(nest: string, title: string, assignee: string, due: string | null) {
  const body: Record<string, unknown> = { title, content: "x", type: "task", tags: ["todo"], assignee };
  if (due) body.due = due;
  return (await must(post(`/nests/${nest}/nodes`, body, priya), 201)).node.id as string;
}

const rail = async (u: User) =>
  must(get("/me/work?sections=assigned,decisions&limit=100", u), 200);

async function rpc(path: string, method: string, params: Record<string, unknown>, apiKey: string) {
  const res = await app.request(path, {
    method: "POST",
    headers: { ...MCP_HEADERS, Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const ct = res.headers.get("content-type") || "";
  if (ct.includes("application/json")) return await res.json();
  const text = await res.text();
  const line = text.split("\n").find((l: string) => l.startsWith("data: "));
  return line ? JSON.parse(line.slice("data: ".length)) : { raw: text };
}

beforeAll(async () => {
  env = setupTestEnv();
  app = await createTestApp("key");
  priya = await registerUser(app, "priya@fernhill.test", "Priya");
  dana = await registerUser(app, "dana@fernhill.test", "Dana");
  vic = await registerUser(app, "vic@fernhill.test", "Vic");
  await resetAuthRateLimit();

  fernhill = (await must(post("/nests", { name: "Fernhill" }, priya))).nest.id;
  juniper = (await must(post("/nests", { name: "Juniper rollout" }, priya))).nest.id;
  openNest = (await must(post("/nests", { name: "Open notes" }, priya))).nest.id;
  await must(post(`/nests/${fernhill}/nodes`, { title: "Escalation policy", content: "# Escalation policy" }, priya), 201);
  await must(post(`/nests/${juniper}/nodes`, { title: "Rollout playbook", content: "# Rollout playbook" }, priya), 201);
  await must(post(`/nests/${openNest}/nodes`, { title: "Team notes", content: "# Team notes" }, priya), 201);
  for (const n of [fernhill, juniper]) await must(patch(`/nests/${n}/settings`, { stewardship_enabled: true }, priya));
  // Juniper lets its owner approve her own nest's changes; Fernhill does not.
  // Since PO-1630 (#698) the owner still decides an external edit with
  // self-approve off (STEWARDSHIP.md), so both are hers to decide.
  await must(patch(`/nests/${juniper}/settings`, { allow_self_approve: true }, priya));

  danaCollab = (await must(post(`/nests/${fernhill}/collaborators`, { email: dana.email, permission: "write" }, priya))).collaborator.id;
  await must(post(`/nests/${fernhill}/collaborators`, { email: vic.email, permission: "read" }, priya));
  await must(post(`/nests/${openNest}/collaborators`, { email: dana.email, permission: "write" }, priya));

  // Tasks: Priya's in both nests (out of due order on purpose), Dana's in Fernhill.
  await task(juniper, "Kickoff deck for Granite Partners", priya.email, "2026-12-11");
  await task(fernhill, "Redlines on the Bluewater DPA", priya.email, "2026-12-04");
  await task(fernhill, "Update the incident escalation SOP", priya.email, "2026-12-10");
  await task(fernhill, "Someday", priya.email, null);
  await task(fernhill, "Dana's follow-up", dana.email, "2026-12-08");

  await stageExternalEdit(fernhill, POLICY);
  await stageExternalEdit(juniper, PLAYBOOK);
  await stageExternalEdit(openNest, NOTES);
}, 180_000);

afterAll(async () => {
  await env.cleanup();
});

describe("EX-20 / EX-30: My tasks lists my open tasks in every nest, due first, each with its nest", () => {
  it("lists Priya's tasks soonest due first, no-due last, each naming its nest", async () => {
    const w = await rail(priya);
    expect(w.assigned.map((a: any) => [a.title, a.nest_name, a.due])).toEqual([
      ["Redlines on the Bluewater DPA", "Fernhill", "2026-12-04"],
      ["Update the incident escalation SOP", "Fernhill", "2026-12-10"],
      ["Kickoff deck for Granite Partners", "Juniper rollout", "2026-12-11"],
      ["Someday", "Fernhill", null],
    ]);
  });

  it("does not list someone else's task", async () => {
    const w = await rail(priya);
    expect(w.assigned.map((a: any) => a.title)).not.toContain("Dana's follow-up");
  });
});

describe("Needs your decision: what the caller may decide (the `decisions` section)", () => {
  it("the owner sees the pending external edits she may decide, each with its nest and document", async () => {
    const w = await rail(priya);
    const rows = (w.decisions as any[]).map((e) => [e.nest_name, e.document_id]).sort();
    expect(rows).toEqual(
      [
        ["Fernhill", POLICY],
        ["Juniper rollout", PLAYBOOK],
        ["Open notes", NOTES],
      ].sort(),
    );
    const one = (w.decisions as any[]).find((e) => e.document_id === PLAYBOOK);
    expect(one).toMatchObject({ kind: "external_edit", nest_id: juniper, title: "Rollout playbook", can_decide: true });
    expect(typeof one.suggestion_id).toBe("string");
    expect(typeof one.at).toBe("string");
  });

  it("(denied) an edit an editor may not approve (governed nest, no reviewer role) is not listed, not even its title", async () => {
    const w = await rail(dana);
    expect(JSON.stringify(w.decisions)).not.toContain(POLICY);
    expect(JSON.stringify(w.decisions)).not.toContain("Escalation policy");
  });

  it("an editor on a governed nest may not approve, so its edit is not listed; on the open nest an editor decides, so it is", async () => {
    const w = await rail(dana);
    expect((w.decisions as any[]).map((e) => e.document_id)).toEqual([NOTES]);
  });

  it("a reader is shown nothing to decide", async () => {
    const w = await rail(vic);
    expect(w.decisions).toEqual([]);
  });

  it("is only computed when asked for: the default My Work has no `decisions` section", async () => {
    const w = await must(get("/me/work", priya), 200);
    expect(w).not.toHaveProperty("decisions");
  });

  it("the old `external` section is gone: one list, not two", async () => {
    await must(get("/me/work?sections=external", priya), 400);
  });
});

describe("parity: MCP context_my_work returns the rail's sections", () => {
  it("returns the same `assigned` and `decisions` rows as REST", async () => {
    const rest = await rail(priya);
    const body = await rpc(
      `/nests/${fernhill}/mcp`,
      "tools/call",
      { name: "context_my_work", arguments: { sections: ["assigned", "decisions"], limit: 100 } },
      priya.apiKey,
    );
    const data = body?.result?.structuredContent;
    expect(body?.result?.isError, JSON.stringify(body)).not.toBe(true);
    expect(data.assigned).toEqual(rest.assigned);
    expect(data.decisions).toEqual(rest.decisions);
    expect(String(body.result.content[0].text)).toMatch(/Needs your decision \(3\)/);
    expect(String(body.result.content[0].text)).toMatch(/Made outside the app/);
  });
});

describe("Home and Stream give one number (red team 2026-12-07, finding 7)", () => {
  const streamCount = async (nest: string, u: User) => (await must(get(`/nests/${nest}/stream?count=1`, u), 200)).needs_decision as number;
  const railCount = async (nest: string, u: User) => ((await rail(u)).decisions as any[]).filter((d) => d.nest_id === nest).length;

  it("a draft in review, a deletion request and an outside edit: the rail lists for each nest what its Stream counts", async () => {
    // Juniper has review on and lets its owner approve.
    const draft = (await must(post(`/nests/${juniper}/nodes`, { title: "Granite kickoff notes", content: "# Granite kickoff notes" }, priya), 201)).node.id;
    await must(post(`/nests/${juniper}/nodes/${draft}/submit-review`, {}, priya));
    // Dana asks for a document in Fernhill to be deleted; its owner decides.
    await must(post(`/nests/${fernhill}/nodes/${POLICY}/request-deletion`, { reason: "Superseded" }, dana));
    for (const u of [priya, dana, vic]) {
      for (const nest of [fernhill, juniper, openNest]) {
        const s = await jsonRequest(app, "GET", `/nests/${nest}/stream?count=1`, undefined, u.apiKey);
        const expected = s.status === 200 ? (s.data.needs_decision as number) : 0;
        expect(await railCount(nest, u), `${u.email} in ${nest}`).toBe(expected);
      }
    }
    // And it is not a tautology of zeros: the owner has all three kinds.
    const kinds = ((await rail(priya)).decisions as any[]).map((d) => d.kind).sort();
    expect(kinds).toContain("external_edit");
    expect(kinds).toContain("deletion");
    expect(await streamCount(fernhill, priya)).toBeGreaterThan(0);
  });

  it("(denied) the deletion request is not in the rail of someone who does not decide it", async () => {
    expect(JSON.stringify((await rail(vic)).decisions)).not.toContain("Superseded");
    expect(((await rail(dana)).decisions as any[]).filter((d) => d.kind === "deletion")).toEqual([]);
  });
});

describe("EX-29 style (denied): a nest the viewer lost access to drops out of their rail", () => {
  it("Dana sees her Fernhill task while she is a member", async () => {
    const w = await rail(dana);
    expect(w.assigned.map((a: any) => a.title)).toEqual(["Dana's follow-up"]);
  });

  it("after Dana is removed from Fernhill her task there is gone, with no placeholder and no count", async () => {
    await must(jsonRequest(app, "DELETE", `/nests/${fernhill}/collaborators/${danaCollab}`, undefined, priya.apiKey));
    const w = await rail(dana);
    expect(w.assigned).toEqual([]);
    expect(JSON.stringify(w)).not.toContain(fernhill);
    expect(JSON.stringify(w)).not.toContain("Escalation policy");
  });
});
