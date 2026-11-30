/**
 * po-1569: a steward scoped to one document (or one tag) reads only what that
 * scope covers — never the whole private nest. Only a nest-scope steward gets
 * nest-wide read. Stewards only exist on a governed nest: switching
 * stewardship off deletes every steward row.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";

type User = { apiKey: string; userId: string; email: string };

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let owner: User;
let docSteward: User; // viewer steward of ONE document, no collaborator row
let tagSteward: User; // viewer steward of ONE tag, no collaborator row
let nestSteward: User; // viewer steward of the whole nest

const get = (path: string, u: User) => jsonRequest(app, "GET", path, undefined, u.apiKey);
const ids = (res: any) => res.data.nodes.map((n: any) => n.id).sort();

async function makeNest(name: string): Promise<string> {
  const nestId = (await jsonRequest(app, "POST", "/nests", { name }, owner.apiKey)).data.nest.id;
  const node = (body: object) => jsonRequest(app, "POST", `/nests/${nestId}/nodes`, body, owner.apiKey);
  await node({ title: "Autumn Roadmap", content: "# roadmap" });
  await node({ title: "Board Minutes", content: "# confidential" });
  await node({ title: "Launch Plan", content: "# launch", tags: ["launch"] });
  await jsonRequest(app, "PATCH", `/nests/${nestId}/settings`, { stewardship_enabled: true }, owner.apiKey);
  const steward = (body: object) => jsonRequest(app, "POST", `/nests/${nestId}/stewards`, body, owner.apiKey);
  await steward({ scope: "document", nodePattern: "nodes/autumn-roadmap", email: docSteward.email, role: "viewer" });
  await steward({ scope: "tag", tagName: "launch", users: [{ email: tagSteward.email, role: "viewer" }] });
  await steward({ scope: "nest", users: [{ email: nestSteward.email, role: "viewer" }] });
  return nestId;
}

beforeAll(async () => {
  env = setupTestEnv();
  app = await createTestApp("key");
  await resetAuthRateLimit();
  owner = await registerUser(app, "owner@scoped.test", "Owner");
  docSteward = await registerUser(app, "doc@scoped.test", "Doc");
  tagSteward = await registerUser(app, "tag@scoped.test", "Tag");
  await resetAuthRateLimit(); // sign-up allows 3 per hour per address
  nestSteward = await registerUser(app, "nest@scoped.test", "Nest");
});

afterAll(() => env.cleanup());

describe("scoped steward on a private, governed nest", () => {
  let nestId: string;
  beforeAll(async () => {
    nestId = await makeNest("Private");
  });

  it("a document steward reads its document and nothing else", async () => {
    expect((await get(`/nests/${nestId}/nodes/nodes/autumn-roadmap`, docSteward)).status).toBe(200);
    expect((await get(`/nests/${nestId}/nodes/nodes/board-minutes`, docSteward)).status).toBe(404);
    expect(ids(await get(`/nests/${nestId}/nodes`, docSteward))).toEqual(["nodes/autumn-roadmap"]);
  });

  it("a document steward holds no nest-wide permission", async () => {
    const res = await get(`/nests/${nestId}`, docSteward);
    expect(res.status).toBe(200);
    expect(res.data.grant_only).toBe(true);
    // The client skips nest-wide reads on grant_only; the dashboard card
    // counts only the steward's slice.
    const card = (await get("/nests", docSteward)).data.nests.find((n: any) => n.id === nestId);
    expect(card.grant_only).toBe(true);
    expect(card.document_count).toBe(1);
  });

  it("a tag steward reads only the documents carrying its tag", async () => {
    expect((await get(`/nests/${nestId}/nodes/nodes/launch-plan`, tagSteward)).status).toBe(200);
    expect((await get(`/nests/${nestId}/nodes/nodes/board-minutes`, tagSteward)).status).toBe(404);
    expect(ids(await get(`/nests/${nestId}/nodes`, tagSteward))).toEqual(["nodes/launch-plan"]);
  });

  it("a nest steward still reads the whole nest", async () => {
    expect((await get(`/nests/${nestId}/nodes/nodes/board-minutes`, nestSteward)).status).toBe(200);
    expect(ids(await get(`/nests/${nestId}/nodes`, nestSteward))).toEqual(
      expect.arrayContaining(["nodes/autumn-roadmap", "nodes/board-minutes", "nodes/launch-plan"]),
    );
  });
});
