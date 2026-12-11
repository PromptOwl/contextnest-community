/**
 * PO-1681 red-team FIX-7: a withdrawn review is announced after its writes
 * have landed, so the re-read the signal causes sees the final state. The
 * announcement is replaced by a probe that reads the version's status the
 * moment it is called.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";

const seen: Array<string | undefined> = [];
let probeNode = "";
vi.mock("../src/me/work-events.js", async (orig) => {
  const real = (await orig()) as Record<string, unknown>;
  const { getDb } = await import("../src/db/client.js");
  return {
    ...real,
    announceReviewChange: async (nestId: string) => {
      // better-sqlite3 answers inside this call: this is the state at announce time.
      const read = getDb().get("SELECT status FROM node_versions WHERE nest_id = ? AND node_id = ? ORDER BY version DESC LIMIT 1", [nestId, probeNode]);
      seen.push(((await read) as { status?: string } | undefined)?.status);
    },
  };
});

import { setupTestEnv, createTestApp, registerUser, jsonRequest } from "./helpers.js";

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let priya: Awaited<ReturnType<typeof registerUser>>;
let nestId: string;

beforeAll(async () => {
  env = setupTestEnv();
  app = await createTestApp("key");
  priya = await registerUser(app, "priya@fernhill.test", "Priya");
  nestId = (await jsonRequest(app, "POST", "/nests", { name: "Fernhill" }, priya.apiKey)).data.nest.id;
  await jsonRequest(app, "PATCH", `/nests/${nestId}/settings`, { stewardship_enabled: true, allow_self_approve: true }, priya.apiKey);
}, 60_000);

afterAll(() => env.cleanup());
const tick = () => new Promise((r) => setTimeout(r, 30));

async function submitted(title: string): Promise<string> {
  const id = (await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, { title, content: `# ${title}` }, priya.apiKey)).data.node.id;
  expect((await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${id}/submit-review`, {}, priya.apiKey)).status).toBeLessThan(300);
  return id;
}

describe("PO-1681 FIX-7 a withdrawal is announced after its writes", () => {
  it("cancelReview: the version is already a draft again when the signal goes out", async () => {
    const id = await submitted("Withdraw me");
    const { cancelReview } = await import("../src/governance/review-service.js");
    seen.length = 0;
    probeNode = id;
    expect(await cancelReview({ nestId, nodeId: id, cancelledBy: priya.email })).not.toBeNull();
    await tick();
    expect(seen).toEqual(["draft"]);
  });

  it("withdrawReviewAsSystem: the same", async () => {
    const id = await submitted("System withdraws me");
    const { withdrawReviewAsSystem } = await import("../src/governance/review-service.js");
    const { getDb } = await import("../src/db/client.js");
    const review = (await getDb().get("SELECT id FROM review_requests WHERE nest_id = ? AND node_id = ? AND status = 'pending'", [nestId, id])) as { id: string };
    seen.length = 0;
    probeNode = id;
    expect(await withdrawReviewAsSystem({ nestId, reviewId: review.id, reason: "binding removed" })).not.toBeNull();
    await tick();
    expect(seen).toEqual(["draft"]);
  });
});
