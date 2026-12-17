/**
 * PO-1568 EX-2: Hootie answers a viewer (a read-only collaborator) from the
 * approved version only — on the document they have open and on a question
 * about it. The model call is the one thing mocked: retrieval and access run
 * for real, and every round's input is checked for the draft text.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import {
  describeModelError as realDescribeModelError,
  ModelRefusedError as RealModelRefusedError,
  ToolsRejectedError as RealToolsRejectedError,
} from "../src/hootie/model.js";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit, settleSeals } from "./helpers.js";

const TEST_GATEWAY = { baseUrl: "http://127.0.0.1:9", key: "sk-po-test", defaultModel: "default-claude/claude-sonnet-5" };
const V1 = "The company picnic is on Friday at noon.";
const SECRET = "DRAFTSECRET-4821";
const PICNIC = "nodes/company-picnic";

type User = { apiKey: string; userId: string; email: string; cookie: string };
let modelRounds: Array<{ system: string; messages: any[] }> = [];

beforeAll(() => {
  vi.doMock("../src/hootie/model.js", () => ({
    streamRound: async function* (params: { system: string; messages: any[] }) {
      modelRounds.push({ system: params.system, messages: JSON.parse(JSON.stringify(params.messages)) });
      yield "Hoot.";
      return { toolCalls: [], assistant: [{ type: "text", text: "Hoot." }] };
    },
    streamAnswer: async function* () {
      yield "Hoot.";
    },
    describeModelError: realDescribeModelError,
    ModelRefusedError: RealModelRefusedError,
    ToolsRejectedError: RealToolsRejectedError,
  }));
});
afterAll(() => {
  vi.doUnmock("../src/hootie/model.js");
});

/** Everything the model was handed this turn. */
const handed = () => modelRounds.map((r) => `${r.system}\n${JSON.stringify(r.messages)}`).join("\n");

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let owner: User;
let viewer: User;
let nestId: string;

async function chat(u: User, body: Record<string, unknown>) {
  const res = await app.request(`/nests/${nestId}/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: u.cookie },
    body: JSON.stringify(body),
  });
  return { status: res.status, text: await res.text() };
}

beforeAll(async () => {
  env = setupTestEnv();
  process.env.HOOTIE_ENABLED = "true";
  app = await createTestApp("key", { features: ["byok"], gateway: TEST_GATEWAY });
  owner = (await registerUser(app, "owner@hoot-picnic.test", "Owner")) as User;
  await resetAuthRateLimit();
  viewer = (await registerUser(app, "viewer@hoot-picnic.test", "Viewer")) as User;
  await resetAuthRateLimit();

  nestId = (await jsonRequest(app, "POST", "/nests", { name: "Hootie Picnic" }, owner.apiKey)).data.nest.id;
  const created = await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, { title: "Company Picnic", content: V1 }, owner.apiKey);
  expect(created.status, JSON.stringify(created.data)).toBe(201);
  expect((await jsonRequest(app, "PATCH", `/nests/${nestId}/settings`, { stewardship_enabled: true }, owner.apiKey)).status).toBe(200);
  const draft = await jsonRequest(
    app,
    "PATCH",
    `/nests/${nestId}/nodes/${PICNIC}`,
    { content: `${V1}\n\n${SECRET}: the picnic is actually CANCELLED and confidential layoffs are planned next week.` },
    owner.apiKey,
  );
  expect(draft.status, JSON.stringify(draft.data)).toBe(200);
  const added = await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: viewer.email, permission: "read" }, owner.apiKey);
  expect(added.status).toBeLessThan(300);
  // Prime the engine's auto-indexer (see hootie-chat.test.ts).
  await jsonRequest(app, "POST", `/nests/${nestId}/context`, { selector: "#nonexistent" }, owner.apiKey);
  await settleSeals();
}, 60_000);

afterAll(async () => {
  delete process.env.HOOTIE_ENABLED;
  await env.cleanup();
});

beforeEach(() => {
  modelRounds = [];
});

describe("PO-1568 EX-2 Hootie answers a viewer from the approved version", () => {
  it("EX-2 the owner's context on the open doc holds the draft (the Given)", async () => {
    const r = await chat(owner, { message: "what does this say?", node_id: PICNIC });
    expect(r.status, r.text.slice(0, 200)).toBe(200);
    expect(handed()).toContain(SECRET);
  });

  it("EX-2 Hootie context for a viewer on the open doc holds v1 text and never DRAFTSECRET", async () => {
    const r = await chat(viewer, { message: "what does this say?", node_id: PICNIC });
    expect(r.status, r.text.slice(0, 200)).toBe(200);
    expect(handed()).toContain(V1);
    expect(handed()).not.toContain(SECRET);
    expect(handed()).not.toContain("CANCELLED");
  });

  it("EX-2 Hootie context for a viewer on a question holds v1 text and never DRAFTSECRET", async () => {
    const r = await chat(viewer, { message: "when is the company picnic?" });
    expect(r.status, r.text.slice(0, 200)).toBe(200);
    expect(handed()).toContain(V1);
    expect(handed()).not.toContain(SECRET);
    expect(handed()).not.toContain("CANCELLED");
  });
});
