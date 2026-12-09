/**
 * PO-1630: on a governed nest with self-approve off and no delegated stewards,
 * the nest owner approves other people's drafts. Self-approve governs only
 * approving your OWN draft (separation of duties). One rule — decideApproval —
 * so the approve route, the review queue's canReview and the approvers list
 * agree for every actor.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import {
  setupTestEnv,
  createTestApp,
  registerUser,
  jsonRequest,
  resetAuthRateLimit,
} from "./helpers.js";

type User = { apiKey: string; userId: string; email: string };

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let priya: User; // owner
let ada: User; // nest admin collaborator
let rex: User; // reviewer steward
let dana: User; // editor (write collaborator)
let vic: User; // viewer (read collaborator)
let nestId: string;

const call = (method: string, path: string, body: unknown, who: User) =>
  jsonRequest(app, method, `/nests/${nestId}${path}`, body, who.apiKey);

async function draft(author: User, title: string): Promise<string> {
  const slug = title.toLowerCase().replace(/ /g, "-");
  const c = await call("POST", "/nodes", { title, content: `# ${title}\n\nDraft.` }, author);
  expect(c.status, `create ${title}`).toBe(201);
  const s = await call("POST", `/nodes/nodes/${slug}/submit-review`, { note: "please review" }, author);
  expect(s.status, `submit ${title}`).toBe(201);
  return `nodes/${slug}`;
}

const approve = (id: string, who: User) => call("POST", `/nodes/${id}/approve`, { note: "ok" }, who);

async function queueVerdict(id: string, who: User): Promise<boolean | undefined> {
  const q = await call("GET", "/review-queue", undefined, who);
  expect(q.status).toBe(200);
  return q.data.requests.find((r: any) => r.nodeId === id)?.canReview;
}

beforeAll(async () => {
  env = setupTestEnv();
  app = await createTestApp("key");
  priya = await registerUser(app, "priya@fernhill.test", "Priya");
  ada = await registerUser(app, "ada@fernhill.test", "Ada");
  rex = await registerUser(app, "rex@fernhill.test", "Rex");
  await resetAuthRateLimit(); // REGISTER_LIMIT is 3 per IP
  dana = await registerUser(app, "dana@fernhill.test", "Dana");
  vic = await registerUser(app, "vic@fernhill.test", "Vic");

  const { data } = await jsonRequest(app, "POST", "/nests", { name: "Fernhill" }, priya.apiKey);
  nestId = data.nest.id;
  expect((await call("PATCH", "/settings", { stewardship_enabled: true }, priya)).status).toBe(200);
  for (const [u, permission] of [[ada, "admin"], [rex, "write"], [dana, "write"], [vic, "read"]] as const) {
    expect((await call("POST", "/collaborators", { email: u.email, permission }, priya)).status).toBeLessThan(300);
  }
}, 60_000);

afterAll(() => env.cleanup());

describe("PO-1630: with self-approve off and no stewards, the owner approves other people's drafts", () => {
  it("EX-1 the owner sees Dana's draft as reviewable and approves it", async () => {
    const id = await draft(dana, "Campaign");
    expect(await queueVerdict(id, priya)).toBe(true);
    const can = await call("GET", `/nodes/${id}/can-approve`, undefined, priya);
    expect(can.status).toBe(200);
    expect(can.data.allowed).toBe(true);
    const res = await approve(id, priya);
    expect(res.status, res.data?.error).toBe(200);
    expect(res.data.review.status).toBe("approved");
  });

  it("EX-1 My Work counts and lists Dana's draft for the owner", async () => {
    const id = await draft(dana, "Launch Plan");
    const { status, data } = await jsonRequest(app, "GET", "/me/work", undefined, priya.apiKey);
    expect(status).toBe(200);
    const mine = data.items.filter((i: any) => i.type === "review" && i.nest_id === nestId);
    expect(mine.map((i: any) => i.node_id)).toContain(id);
  });

  it("EX-2 the owner still can't approve their own draft while self-approve is off", async () => {
    const id = await draft(priya, "Priya Doc");
    expect(await queueVerdict(id, priya)).toBe(false);
    const res = await approve(id, priya);
    expect(res.status).toBe(403);
    expect(res.data.error).toMatch(/self-approve/i);
  });

  it("EX-9 an editor's submission lists the owner as someone who can approve", async () => {
    const id = await draft(dana, "Roadmap");
    const { status, data } = await call("GET", `/nodes/${id}/approvers`, undefined, dana);
    expect(status).toBe(200);
    expect(data.approvers.map((a: any) => a.email)).toContain(priya.email);
  });

  it("EX-4 a nest admin approves someone else's draft", async () => {
    const id = await draft(dana, "Brief");
    expect(await queueVerdict(id, ada)).toBe(true);
    expect((await approve(id, ada)).status).toBe(200);
  });

  it("EX-5 a nest admin can't approve their own draft", async () => {
    const id = await draft(ada, "Ada Doc");
    expect(await queueVerdict(id, ada)).toBe(false);
    expect((await approve(id, ada)).status).toBe(403);
  });

  describe("with a reviewer steward", () => {
    beforeAll(async () => {
      const r = await call("POST", "/stewards", { scope: "nest", users: [{ email: rex.email, role: "reviewer" }] }, priya);
      expect(r.status).toBe(201);
    });

    it("EX-6 the reviewer steward approves someone else's draft", async () => {
      const id = await draft(dana, "Service Line");
      expect(await queueVerdict(id, rex)).toBe(true);
      expect((await approve(id, rex)).status).toBe(200);
    });

    it("EX-7 (denied) an editor can't approve someone else's draft", async () => {
      const id = await draft(rex, "Event");
      expect(await queueVerdict(id, dana)).toBe(false);
      expect((await approve(id, dana)).status).toBe(403);
    });

    it("EX-8 (denied) a viewer can't approve", async () => {
      const id = await draft(dana, "Pricing");
      expect((await approve(id, vic)).status).toBe(403);
    });
  });

  it("EX-3 once self-approve is on, the owner approves their own draft", async () => {
    const id = await draft(priya, "Priya Notes");
    expect((await call("PATCH", "/settings", { allow_self_approve: true }, priya)).status).toBe(200);
    const res = await approve(id, priya);
    expect(res.status, res.data?.error).toBe(200);
    expect(res.data.review.status).toBe("approved");
  });
});
