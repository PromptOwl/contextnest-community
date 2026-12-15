import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// The product funnel (account → nest → document → people) is measured from
// the API calls that create each step, so every path that calls them counts.
// Events carry kinds only: never a name, email, title or id.
const { track } = vi.hoisted(() => ({ track: vi.fn() }));
vi.mock("./analytics", () => ({ track }));

import * as api from "./api";

function answer(status: number, body: unknown = {}) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify(body), { status })),
  );
}

beforeEach(() => track.mockClear());
afterEach(() => vi.unstubAllGlobals());

describe("funnel events", () => {
  it("account_created on a successful sign-up", async () => {
    answer(200, { user: { id: "u1", email: "ada@example.com" } });
    await api.register("ada@example.com", "pw-long-enough", "Ada");
    expect(track).toHaveBeenCalledWith("account_created");
  });

  it("nest_created names the recipe, not the nest", async () => {
    answer(200, { nest: { id: "n1", name: "Acme board" } });
    await api.createNest("Acme board", "secret plans", "sales");
    await api.createNest("Blank one");
    expect(track).toHaveBeenNthCalledWith(1, "nest_created", { recipe: "sales" });
    expect(track).toHaveBeenNthCalledWith(2, "nest_created", { recipe: "blank" });
  });

  it("doc_created carries the type only", async () => {
    answer(200, { node: { id: "nodes/plan" } });
    await api.createNode("n1", { title: "Q3 plan", content: "secret", type: "task" });
    await api.createNode("n1", { title: "Notes", content: "x" });
    expect(track).toHaveBeenNthCalledWith(1, "doc_created", { type: "task" });
    expect(track).toHaveBeenNthCalledWith(2, "doc_created", { type: "document" });
    // A node the app makes on its own is not a document someone created.
    await api.createNode("n1", { title: "t", content: "c", type: "table" }, { untracked: true });
    expect(track).toHaveBeenCalledTimes(2);
  });

  it("doc_created for an uploaded PDF or Office file, but not a new PDF version", async () => {
    answer(200, { node: { id: "nodes/x" }, version: 1 });
    const file = new File(["%PDF"], "board.pdf");
    await api.createPdfNode("n1", file);
    await api.createPdfNode("n1", file, { nodeId: "nodes/x" });
    await api.createOfficeNode("n1", new File(["x"], "deck.pptx"));
    expect(track.mock.calls).toEqual([
      ["doc_created", { type: "pdf" }],
      ["doc_created", { type: "office" }],
    ]);
  });

  it("teammate_invited and collaborator_added carry no email", async () => {
    answer(200, { user: { id: "u2", email: "bo@example.com" }, temporary_password: "x", message: "" });
    await api.inviteTeammate("bo@example.com");
    await api.addCollaborator("n1", { email: "bo@example.com", permission: "editor" });
    expect(track.mock.calls).toEqual([
      ["teammate_invited"],
      ["collaborator_added", { permission: "editor" }],
    ]);
  });

  it("sends nothing when the call fails", async () => {
    answer(400, { error: "nope" });
    await expect(api.createNest("x")).rejects.toThrow();
    await expect(api.createNode("n1", { title: "t", content: "c" })).rejects.toThrow();
    expect(track).not.toHaveBeenCalled();
  });
});
