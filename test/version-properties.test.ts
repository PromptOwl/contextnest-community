/**
 * PO-1678: the review pane lists what changed in a document's properties
 * (title, tags, description, type, custom fields), so GET .../versions/:v
 * returns the properties of that version beside its body. Same gate as the
 * body: a caller who cannot read the version gets neither.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, authed } from "./helpers";

describe("po-1678: a version's properties come with its body", () => {
  let env: ReturnType<typeof setupTestEnv>;
  let app: any;
  let owner: { apiKey: string };
  let nestId: string;
  const nodeId = "nodes/pricing-notes";

  beforeAll(async () => {
    env = setupTestEnv();
    app = await createTestApp("key");
    owner = await registerUser(app, "owner@props.test", "Owner");
    const nest = await jsonRequest(app, "POST", "/nests", { name: "Props" }, owner.apiKey);
    nestId = nest.data.nest.id;
    await jsonRequest(
      app,
      "POST",
      `/nests/${nestId}/nodes`,
      { title: "Pricing notes", content: "# Pricing\n\nbody", tags: ["pricing"] },
      owner.apiKey,
    );
    await jsonRequest(
      app,
      "PATCH",
      `/nests/${nestId}/nodes/${nodeId}`,
      { title: "Pricing notes 2027", tags: ["pricing", "plan"] },
      owner.apiKey,
    );
  });

  afterAll(() => env.cleanup());

  it("returns the title and tags each version had", async () => {
    const v1 = await app.request(`/nests/${nestId}/nodes/${nodeId}/versions/1`, { headers: authed(owner.apiKey) });
    expect(v1.status).toBe(200);
    const one = await v1.json();
    expect(one.properties).toMatchObject({ title: "Pricing notes", tags: ["#pricing"], type: "document" });

    const v2 = await app.request(`/nests/${nestId}/nodes/${nodeId}/versions/2`, { headers: authed(owner.apiKey) });
    const two = await v2.json();
    expect(two.properties.title).toBe("Pricing notes 2027");
    expect([...two.properties.tags].sort()).toEqual(["#plan", "#pricing"]);
  });

  it("an anonymous caller gets no properties (the version gate still holds)", async () => {
    const res = await app.request(`/nests/${nestId}/nodes/${nodeId}/versions/1`);
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(await res.text()).not.toContain("Pricing notes");
  });
});
