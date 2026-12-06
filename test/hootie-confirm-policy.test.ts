/**
 * The confirmation layer on its own (src/hootie/confirm.ts): the policy comes
 * from the MCP annotations table, a card's rows from the tool's arguments,
 * and a batch runs once, for its owner, before it expires.
 */
import { describe, it, expect, beforeEach } from "vitest";
import "../src/app.js";
import { askedForAccess, changesAccess, confirmPolicy, effectOf, Proposals, confirmBatch, registerExecutor, resetProposalsForTests, BATCH_TTL_MS, GONE } from "../src/hootie/confirm.js";
import { presentAction } from "../src/hootie/present.js";
import { TOOL_CLASSIFICATION } from "../src/mcp/annotations.js";

beforeEach(() => resetProposalsForTests());

describe("confirmPolicy", () => {
  it("reads run; every other classified tool asks; removals ask twice", () => {
    for (const [name, c] of Object.entries(TOOL_CLASSIFICATION)) {
      if (c.readOnlyHint) expect(confirmPolicy(name), name).toBe("run");
      else expect(confirmPolicy(name), name).not.toBe("run");
    }
    expect(confirmPolicy("context_create")).toBe("confirm");
    expect(confirmPolicy("context_delete")).toBe("confirm-strong");
    expect(confirmPolicy("context_remove_relation")).toBe("confirm-strong");
    expect(confirmPolicy("context_conversations", { action: "leave" })).toBe("confirm-strong");
    expect(confirmPolicy("context_channels", { action: "create" })).toBe("confirm");
    // A tool nobody classified asks: fail-safe.
    expect(confirmPolicy("context_brand_new")).toBe("confirm");
  });

  it("effect: add, change (can overwrite), remove", () => {
    expect(effectOf("context_comment")).toBe("add");
    expect(effectOf("context_update")).toBe("change");
    expect(effectOf("context_delete")).toBe("remove");
  });
});

describe("the card's fields (present.ts, which replaced fieldsOf)", () => {
  const none = { titleOf: () => null, typeOf: () => null, personOf: () => null, nestName: "N" };
  const fields = (tool: string, args: Record<string, unknown>, extra: Partial<Parameters<typeof presentAction>[0]> = {}) => presentAction({ tool, args, ...none, ...extra }).fields;
  it("text is editable; what the change is aimed at is not; node ids show as titles", () => {
    const f = fields("context_create", { nest: "n1", id: "nodes/a", title: "T", content: "C", tags: ["x", "y"], due: "2026-12-11" }, { titleOf: (id) => (id === "nodes/a" ? "Alpha" : null) });
    expect(f.find((x) => x.key === "nest")).toBeUndefined();
    expect(f.find((x) => x.key === "id")).toMatchObject({ value: "Alpha", editable: false });
    expect(f.find((x) => x.key === "title")).toMatchObject({ editable: true });
    expect(f.find((x) => x.key === "content")).toMatchObject({ editable: true, long: true });
    expect(f.find((x) => x.key === "tags")).toMatchObject({ value: "x, y", editable: false });
    // Outside a create, a title picks the document: fixed. A removal: nothing editable.
    expect(fields("context_update", { title: "T", content: "C" }).map((x) => x.editable)).toEqual([false, true]);
    expect(fields("context_create", { title: "T" })[0].editable).toBe(true);
    expect(fields("context_delete", { title: "T", note: "n" }, { removes: true }).some((x) => x.editable)).toBe(false);
    expect(fields("context_brand_new", { changeNote: "n", due_date: "d" }).map((x) => x.label)).toEqual(["Change note", "Due date"]);
  });
});

describe("FU-5: access changes", () => {
  it("are classified, ask twice, and are proposed only when the person asked", () => {
    expect(changesAccess("context_set_visibility", { visibility: "org" })).toBe(true);
    expect(changesAccess("context_nest_teams", { action: "share" })).toBe(true);
    expect(changesAccess("context_nest_teams", { action: "list" })).toBe(false);
    expect(changesAccess("context_app_pin", { target: "nest" })).toBe(false);
    expect(confirmPolicy("context_share_nest", { email: "a@b.test" })).toBe("confirm-strong");
    expect(effectOf("context_set_visibility", { visibility: "org" })).toBe("access");
    expect(askedForAccess("Make Fernhill open on the launch board for everyone")).toBe(false);
    expect(askedForAccess("pin the launch board for the whole team")).toBe(false);
    for (const q of ["share Fernhill with Sam", "make Fernhill visible to everyone signed in", "give Sam access to the board pack", "invite Rita", "make it public", "add Sam to the nest", "who can see Fernhill? make it private"]) {
      expect(askedForAccess(q), q).toBe(true);
    }
  });
});

describe("a batch", () => {
  let ran: string[] = [];
  registerExecutor("test", async (args) => {
    ran.push(String(args.title));
    return "ok";
  });
  const propose = async (userId: string, effect: "add" | "remove" = "add", into: string[] = []) => {
    ran = into;
    const p = new Proposals(userId);
    p.add({ tool: "context_create", title: "Create document", nest_id: "n1", nest_name: "N", effect, fields: [{ key: "title", label: "Title", value: "T", editable: true }] }, { nest: "n1", title: "T" }, { run: "test" });
    return (await p.commit())!;
  };
  const all = async () => true;
  const as = (userId: string) => ({ userId, email: `${userId}@x.test`, baseUrl: "http://x" });

  it("runs once, with text edits only, for its owner", async () => {
    const ran: string[] = [];
    const card = await propose("u1", "add", ran);
    expect(await confirmBatch({ who: as("u2"), batch: card.batch, approve: [{ id: "a1" }], strong: false, stillInScope: all })).toEqual({ status: "expired" });
    const out = await confirmBatch({ who: as("u1"), batch: card.batch, approve: [{ id: "a1", edits: { title: "T2", nest: "elsewhere" } }], strong: false, stillInScope: all });
    expect(out).toEqual({ status: "done", results: [{ id: "a1", ok: true, text: "ok" }] });
    expect(ran).toEqual(["T2"]);
    expect((await confirmBatch({ who: as("u1"), batch: card.batch, approve: [{ id: "a1" }], strong: false, stillInScope: all })).status).toBe("expired");
  });

  it("a removal without the second step runs nothing and keeps the card", async () => {
    const ran: string[] = [];
    const card = await propose("u1", "remove", ran);
    expect(card.strong).toBe(true);
    expect((await confirmBatch({ who: as("u1"), batch: card.batch, approve: [{ id: "a1" }], strong: false, stillInScope: all })).status).toBe("needs_strong");
    expect(ran).toEqual([]);
    expect((await confirmBatch({ who: as("u1"), batch: card.batch, approve: [{ id: "a1" }], strong: true, stillInScope: all })).status).toBe("done");
  });

  it("expires", async () => {
    const card = await propose("u1");
    expect((await confirmBatch({ who: as("u1"), batch: card.batch, approve: [{ id: "a1" }], strong: false, stillInScope: all, now: Date.now() + BATCH_TTL_MS + 1 })).status).toBe("expired");
  });

  it("a nest lost since the card was drawn: that action doesn't run", async () => {
    const ran: string[] = [];
    const card = await propose("u1", "add", ran);
    const out = await confirmBatch({ who: as("u1"), batch: card.batch, approve: [{ id: "a1" }], strong: false, stillInScope: async () => false });
    expect(out).toEqual({ status: "done", results: [{ id: "a1", ok: false, text: GONE }] });
    expect(ran).toEqual([]);
  });
});
