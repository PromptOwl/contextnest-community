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

  // RT-5 (red-team): frontmatter outside title/type/tags/description/fields.
  it("carries every other reviewable frontmatter key, and none of the per-save stamps", async () => {
    const taskId = "nodes/ship-the-brief";
    const made = await jsonRequest(
      app,
      "POST",
      `/nests/${nestId}/nodes`,
      { title: "Ship the brief", type: "task", content: "do it", priority: "low" },
      owner.apiKey,
    );
    expect(made.status).toBeLessThan(300);
    const patched = await jsonRequest(app, "PATCH", `/nests/${nestId}/nodes/${taskId}`, { priority: "urgent" }, owner.apiKey);
    expect(patched.status).toBeLessThan(300);
    const get = async (v: number) =>
      (await (await app.request(`/nests/${nestId}/nodes/${taskId}/versions/${v}`, { headers: authed(owner.apiKey) })).json()).properties;
    const one = await get(1);
    const two = await get(2);
    expect(one.other.priority).toBe("low");
    expect(two.other.priority).toBe("urgent");
    for (const p of [one, two]) {
      for (const stamp of ["version", "status", "author", "created_at", "updated_at", "checksum", "moved_at", "assigned_at", "completed_at", "fields", "metadata"]) {
        expect(p.other ?? {}).not.toHaveProperty(stamp);
      }
    }
  });

  // RT-1 (red-team): a computed field is not a stored property of any version.
  it("never carries a computed field (time in status), though the live read does", async () => {
    const def = await jsonRequest(app, "POST", `/nests/${nestId}/fields`, { preset: "time_in_status" }, owner.apiKey);
    expect(def.status).toBeLessThan(300);
    const taskId = "nodes/ship-the-brief";
    const live = await (await app.request(`/nests/${nestId}/nodes/${taskId}`, { headers: authed(owner.apiKey) })).json();
    expect(live.node.fields).toHaveProperty("time_in_status");
    for (const v of [1, 2]) {
      const res = await (await app.request(`/nests/${nestId}/nodes/${taskId}/versions/${v}`, { headers: authed(owner.apiKey) })).json();
      expect(res.properties.fields ?? {}).not.toHaveProperty("time_in_status");
    }
  });
});
