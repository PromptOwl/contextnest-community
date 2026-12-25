/**
 * The confirmation layer on its own (src/hootie/confirm.ts): the policy comes
 * from the MCP annotations table, a card's rows from the tool's arguments,
 * and a batch runs once, for its owner, before it expires.
 */
import { describe, it, expect, beforeEach } from "vitest";
import "../src/app.js";
import { askedForAccess, confirmPolicy, effectOf, Proposals, confirmBatch, registerExecutor, resetProposalsForTests, BATCH_TTL_MS, GONE } from "../src/hootie/confirm.js";
import { callSeat } from "../src/hootie/turn.js";
import { presentAction } from "../src/hootie/present.js";
import { TOOL_CLASSIFICATION, changesAccess, isReadCall } from "../src/mcp/annotations.js";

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

describe("PO-1732: access is decided by the classification table, for every tool", () => {
  it("the tools the hand-kept map forgot change access, ask twice, and are proposed only when asked", () => {
    for (const [tool, args] of [
      ["context_hire_agent", { kind: "webhook" }],
      ["context_hire_agent", { action: "hire" }],
      ["context_surfaces_binding_invite", {}],
      ["context_surfaces_link_unblock", {}],
      ["context_agent_webhooks", { action: "set" }],
      ["context_channel_members", { action: "set_private" }],
      ["context_conversations", { action: "add" }],
      ["context_systems", { action: "create" }],
      ["context_headless", { action: "create_key" }],
    ] as Array<[string, Record<string, unknown>]>) {
      expect(changesAccess(tool, args), tool).toBe(true);
      expect(effectOf(tool, args), tool).toBe("access");
      expect(confirmPolicy(tool, args), tool).toBe("confirm-strong");
    }
    expect(changesAccess("context_agent_webhooks", { action: "list" })).toBe(false);
    expect(changesAccess("context_hire_agent", { action: "let_go" })).toBe(false);
    expect(effectOf("context_hire_agent", { action: "let_go" })).toBe("remove");
    for (const q of ["hire the summarizer agent", "set a webhook for grok", "bring Nest back to the Slack channel", "add Sam to the conversation"]) {
      expect(askedForAccess(q), q).toBe(true);
    }
  });

  it("every write tool has an access decision: a new tool can't be forgotten", () => {
    // Reviewed 2026-12-07: the writing tools that never change who can see
    // or reach something. A new writing tool fails here until it is given
    // `access(...)` in the table or added to this list on purpose.
    // Stack integration 2026-12-11: the template tools (#770) write drafts
    // that a library reviewer approves, or change what New nest offers;
    // none changes who can read a nest.
    // Tracker 0 (PO-1894): context_board_rank reorders cards; it changes no
    // one's access.
    const NOT_ACCESS = new Set([
      "context_hootie_instructions",
      "context_appearance_update",
      "context_onboarding_update",
      "context_distill",
      "context_distill_schedules",
      "nest_create",
      "context_app_pin",
      "nest_pin",
      "context_create",
      "context_upload",
      "context_update",
      "context_bulk_update",
      "context_delete",
      "context_archive",
      "context_unarchive",
      "context_move",
      "context_table_rows",
      "context_instructions_update",
      "context_task_log",
      "context_channels",
      "context_chat_preferences",
      "context_presence",
      "context_remember",
      "context_correct",
      "context_channel_watch",
      "context_ask_nest",
      "context_agents",
      "context_handoff",
      "context_propose",
      "context_agent_recommendations",
      "context_promote_thread",
      "context_comment",
      "context_message",
      "context_resolve_comment",
      "context_add_relation",
      "context_remove_relation",
      "context_create_field",
      "context_update_field",
      "context_delete_field",
      "context_request_deletion",
      "context_resolve_deletion",
      "context_request_access",
      "context_submit_review",
      "context_approve",
      "context_reject",
      "context_external_edit_decide",
      "context_opens_on",
      "context_sync_folder",
      "context_public_link_revoke",
      "context_metacognition_configure",
      "context_metacognition_run",
      "context_metacognition_remove",
      "workflow_run",
      "workflow_run_step",
      "workflow_run_close",
      "workflow_edge_create",
      "workflow_edge_delete",
      "workflow_edge_types_list",
      "workflow_edge_type_upsert",
      "workflow_edge_type_delete",
      "context_agent_register",
      "context_agent_run_start",
      "context_agent_run_step",
      "context_agent_run_close",
      "context_model_route_update",
      "context_surfaces_binding_update",
      "context_surfaces_binding_delete",
      "context_surfaces_binding_recheck",
      "context_surfaces_link_revoke",
      "context_surfaces_slack_install_create",
      "context_surfaces_settings_update",
      "context_surfaces_budget_update",
      "context_surfaces_disconnect",
      "context_surfaces_seed_apply",
      "context_template_save",
      "context_template_retire",
      "context_template_library_add",
      "context_template_library_remove",
      "context_metacognition_schedule",
      "context_nest_email",
      "context_email_settings",
      "context_board_rank",
      "context_memory_rules",
      "context_propose_retire",
      "context_propose_merge",
      "context_propose_new",
      // Service desk: requests, replies, notes, held mail and settings never change who can read anything.
      "context_service_desk_set",
      "context_service_desk_reply",
      "context_service_desk_note",
      "context_service_desk_held_accept",
      "context_service_desk_held_drop",
      "context_service_desk_settings",
    ]);
    const undecided = Object.entries(TOOL_CLASSIFICATION)
      .filter(([name, c]) => !c.readOnlyHint && c.access === undefined && !NOT_ACCESS.has(name))
      .map(([name]) => name);
    expect(undecided).toEqual([]);
    const both = Object.entries(TOOL_CLASSIFICATION).filter(([name, c]) => c.access !== undefined && NOT_ACCESS.has(name)).map(([name]) => name);
    expect(both).toEqual([]);
    // A read never changes access.
    expect(Object.entries(TOOL_CLASSIFICATION).filter(([, c]) => c.readOnlyHint && c.access !== undefined)).toEqual([]);
  });

  it("archiving through context_update is a removal: asked twice", () => {
    expect(effectOf("context_update", { status: "archived" })).toBe("remove");
    expect(confirmPolicy("context_update", { status: "archived" })).toBe("confirm-strong");
    expect(confirmPolicy("context_update", { status: "in_progress" })).toBe("confirm");
  });
});

describe("PO-1728: a call is a read only when the table says so", () => {
  it("an action is a read only on a tool whose row names it", () => {
    expect(isReadCall("context_nest_teams", { action: "list" })).toBe(true);
    expect(isReadCall("context_nest_teams", { action: "share" })).toBe(false);
    expect(isReadCall("context_create", { action: "list" })).toBe(false);
    expect(isReadCall("context_set_visibility", { action: "list" })).toBe(false);
    expect(isReadCall("context_brand_new", { action: "list" })).toBe(false);
    expect(confirmPolicy("context_share_nest", { action: "list" })).toBe("confirm-strong");
  });
});

describe("PO-1733: the card shows every argument that runs", () => {
  const none = { titleOf: () => null, typeOf: () => null, personOf: () => null, nestName: "N" };
  it("mode, scope, acknowledge and booleans have rows", () => {
    const f = presentAction({ tool: "context_set_visibility", args: { nest: "n1", visibility: "public", acknowledge: true, scope: "all", mode: "replace", confirm_billing: false }, ...none }).fields;
    expect(f.map((x) => [x.key, x.value])).toEqual([
      ["visibility", "Anyone on the internet"],
      ["acknowledge", "Yes"],
      ["scope", "all"],
      ["mode", "replace"],
      ["confirm_billing", "No"],
    ]);
    expect(f.find((x) => x.key === "acknowledge")).toMatchObject({ label: "Acknowledge", editable: false });
    expect(f.find((x) => x.key === "mode")).toMatchObject({ editable: false });
  });
  it("an argument an op folds into its title is not repeated", () => {
    const p = presentAction({ tool: "context_app_pin", args: { node: "nodes/a", target: "nest", pinned: false }, ...none });
    expect(p.title).toBe("Unpin for everyone");
    expect(p.fields.map((x) => x.key)).toEqual(["node"]);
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

  it("an edit that turns the action into a removal needs the second step too", async () => {
    ran = [];
    const p = new Proposals("u1");
    p.add({ tool: "context_update", title: "Update document", nest_id: "n1", nest_name: "N", effect: "change", fields: [{ key: "status", label: "Status", value: "draft", editable: true }] }, { id: "nodes/a", title: "T", status: "draft" }, { run: "test" });
    const card = (await p.commit())!;
    expect(card.strong).toBe(false);
    const edited = [{ id: "a1", edits: { status: "archived" } }];
    expect((await confirmBatch({ who: as("u1"), batch: card.batch, approve: edited, strong: false, stillInScope: all })).status).toBe("needs_strong");
    expect(ran).toEqual([]);
    expect((await confirmBatch({ who: as("u1"), batch: card.batch, approve: edited, strong: true, stillInScope: all })).status).toBe("done");
  });

  it("two Confirms sent at once run the batch once", async () => {
    const ran: string[] = [];
    const card = await propose("u1", "add", ran);
    const send = () => confirmBatch({ who: as("u1"), batch: card.batch, approve: [{ id: "a1" }], strong: false, stillInScope: all });
    const out = await Promise.all([send(), send()]);
    expect(out.map((o) => o.status).sort()).toEqual(["done", "expired"]);
    expect(ran).toHaveLength(1);
  });

  it("L1 (PO-1730): a repeated id runs once", async () => {
    const ran: string[] = [];
    const card = await propose("u1", "add", ran);
    const out = await confirmBatch({ who: as("u1"), batch: card.batch, approve: [{ id: "a1" }, { id: "a1" }, { id: "a1", edits: { title: "again" } }], strong: false, stillInScope: all });
    expect(out.status === "done" && out.results).toHaveLength(1);
    expect(ran).toEqual(["T"]); // first entry wins: the later edit "again" is ignored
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

describe("one round's calls run at once (PO-1661), but the card keeps the order they were asked in", () => {
  it("a proposal made by a later call that finishes first is still listed after the earlier one", async () => {
    const proposals = new Proposals("u1");
    const act = (title: string) => ({ tool: "context_create", title, nest_id: null, nest_name: null, effect: "add" as const, fields: [] });
    // Call 2 (the view) finishes before call 1 (the page).
    await Promise.all([
      callSeat.run(1, async () => {
        await new Promise((r) => setTimeout(r, 20));
        proposals.add(act("page"), {}, { run: "mcp" });
      }),
      callSeat.run(2, async () => {
        proposals.add(act("view"), {}, { run: "mcp" });
      }),
    ]);
    expect(proposals.actions.map((a) => [a.id, a.title])).toEqual([
      ["a1", "page"],
      ["a2", "view"],
    ]);
  });
});
