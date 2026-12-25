/**
 * Every MCP tool declares its effects (readOnlyHint, destructiveHint,
 * openWorldHint) on every endpoint and for every kind of key, and the
 * classification in src/mcp/annotations.ts stays complete. OpenAI's app review
 * reads these from tools/list, and clients use them to warn before a call.
 *
 * The sets below are written out by hand on purpose: they are the reviewed
 * classification, so a change to src/mcp/annotations.ts has to change them too.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";

const MCP_HEADERS = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };

type Tool = { name: string; annotations?: Record<string, unknown> };

/** Only reads: nothing in the nest or the server changes. */
const READ_ONLY = [
  // Service desk: the request list, one request, the held list.
  "context_service_desk_list",
  "context_service_desk_get",
  "context_service_desk_held_list",
  // PO-1955: the caller's own distill jobs.
  "context_distill_jobs",
  // Agent principal (PO-1425): a hired agent's own handle, nest and owner.
  "context_agent_identity",
  "context_public_links",
  "nest_index",
  // App pins (PO-1613): listing the app tiles on Home or a nest's front.
  "context_app_pins",
  "context_onboarding",
  "context_appearance",
  "context_recipes",
  // Templates admin (PO-1620).
  "context_template_libraries",
  "context_init",
  "context_instructions_history",
  "context_overview",
  "context_search",
  "context_query",
  "context_table_query",
  "context_get",
  "context_list",
  "context_resolve",
  "context_export",
  "context_comments",
  "context_channel_read",
  // Channel messages (PO-1196): the permalink lookup and search.
  "context_message_read",
  "context_channel_search",
  // Team chat C2 (PO-1197): reading a conversation.
  "context_conversation_read",
  // Memory snowball (team chat C6, PO-1199): the ledger and the knowledge view are reads.
  "context_decisions",
  "context_channel_knowledge",
  // My Work (PO-1180): the caller's own queue.
  "context_my_work",
  // The nest's Setup page (PO-1635): a read.
  "context_nest_setup",
  // Hire (PO-1201): the catalog and the hired list are derived views.
  "context_hire_catalog",
  "context_hired_agents",
  "context_relations",
  "context_boards",
  "context_board_items",
  "context_fields",
  "context_stewards",
  "context_deletion_queue",
  "context_access_requests",
  "context_review_queue",
  "context_my_drafts",
  "context_stream",
  // The nest's Stream (PO-1629).
  "context_nest_stream",
  "context_versions",
  "context_pull_log",
  "context_unsynced_list",
  "context_metacognition_list",
  "context_metacognition_suggest",
  "context_metacognition_preview",
  "workflow_run_get",
  "workflow_runs_list",
  "workflow_edges_list",
  "context_surfaces_status",
  "context_surfaces_bindings_list",
  "context_surfaces_binding_preview",
  "context_surfaces_links_list",
  "context_surfaces_link_reviews_list",
  "context_surfaces_settings_get",
  "context_model_route_get",
  "context_surfaces_windows_list",
  "context_surfaces_proposals_list",
  "context_surfaces_my_pending",
  "context_surfaces_commits_list",
  "context_surfaces_budget_get",
  "context_surfaces_seed_list",
  "context_surfaces_seed_status",
  "context_surfaces_slack_channels_list",
  // Agent control room (po-1186): the ledger is a view; an export is logged, never sent.
  "context_agent_ledger",
  "context_agent_ledger_trace",
  "context_agent_ledger_export",
  "context_agent_rollups",
  "context_agent_ledger_org",
  "context_agent_rollups_org",
  "context_surfaces_cold_start",
];

/** Can overwrite or remove something that already exists. */
const DESTRUCTIVE = [
  // Service desk: a request's status/assignee/priority, dropping held mail, the settings.
  "context_service_desk_set",
  "context_service_desk_held_drop",
  "context_service_desk_settings",
  // PO-1955: update and delete change a schedule that exists; a run fetches its source.
  "context_distill_schedules",
  "context_appearance_update",
  // Memory: deciding a digest archives the approved notes (restore brings them back).
  "context_memory_rules",
  // PO-1656: saves a new version of the caller's (or the organization's) instructions.
  "context_hootie_instructions",
  // Templates admin (PO-1620): the server-wide library list.
  "context_template_library_add",
  "context_template_library_remove",
  // po-1419: overwrites the server's fallback setting.
  "context_model_route_update",
  "context_public_link_update",
  "context_public_link_revoke",
  "context_instructions_update",
  "context_table_rows",
  "context_remove_relation",
  "context_upload",
  "context_update",
  "context_delete",
  "context_bulk_update",
  // Tracker 0 (PO-1894): rewrites one column's stored card order.
  "context_board_rank",
  "context_update_field",
  "context_delete_field",
  "context_resolve_deletion",
  "context_approve",
  "context_grant",
  "context_sync_folder",
  "context_headless",
  "context_set_visibility",
  // Where the nest opens (PO-1627): set replaces the nest's choice.
  "context_opens_on",
  // Email a nest: set replaces your own email switch for the nest.
  "context_nest_email",
  // Email a nest rollup 2: set replaces your own email mode, time zone, per-nest overrides.
  "context_email_settings",
  // Accepting an outside edit replaces the document's content (PO-1629).
  "context_external_edit_decide",
  "context_nest_teams",
  "context_systems",
  "context_metacognition_configure",
  "context_metacognition_run",
  "context_metacognition_schedule",
  "context_metacognition_remove",
  "workflow_run_close",
  "workflow_edge_delete",
  "workflow_edge_type_upsert",
  "workflow_edge_type_delete",
  "context_surfaces_binding_update",
  "context_surfaces_binding_delete",
  "context_surfaces_binding_recheck",
  "context_surfaces_link_revoke",
  "context_surfaces_link_unblock",
  "context_surfaces_settings_update",
  "context_surfaces_budget_update",
  "context_surfaces_disconnect",
  "context_surfaces_seed_apply",
  "context_channels",
  "context_agent_run_close",
  // Agent webhooks (PO-1181): set replaces a target, delete removes one.
  "context_agent_webhooks",
  // Channel messages (PO-1196): edit replaces text, delete tombstones.
  "context_message",
  // Team chat C2 (PO-1197): leave removes a membership, set_private changes
  // who reads a channel, set replaces a preference.
  "context_conversations",
  "context_channel_members",
  "context_chat_preferences",
  // Memory snowball (team chat C6): a correction drafts a new version of a node;
  // the watch setting replaces which agent watches a channel and runs it.
  "context_correct",
  "context_channel_watch",
  // Agent profiles (team chat C7): a description replaces the earlier one.
  "context_agents",
  // Hire (PO-1201): let_go deletes a webhook, a key or a metacognition config.
  "context_hire_agent",
];

/** Reaches outside the nest: arbitrary URLs and addresses, the public, or a third-party workspace. */
const OPEN_WORLD = [
  // Service desk: a reply and an accepted held email send email to the customer.
  "context_service_desk_reply",
  "context_service_desk_held_accept",
  // Public links (PO-1365): a page on the open web, and its removal.
  "context_public_link_create",
  "context_public_link_update",
  "context_public_link_revoke",
  "context_upload",
  // Fetches a public URL (PO-1185).
  "context_distill",
  "context_distill_schedules",
  // Each can change what a nest's public docs site serves.
  "context_create",
  "context_update",
  "context_bulk_update",
  "context_delete",
  "context_move",
  "context_archive",
  "context_unarchive",
  "context_table_rows",
  "context_approve",
  "context_resolve_deletion",
  "context_share_nest",
  "context_grant",
  "context_assign_steward",
  "context_set_visibility",
  "context_metacognition_configure",
  "context_metacognition_run",
  "context_surfaces_binding_preview",
  "context_surfaces_binding_create",
  "context_surfaces_binding_update",
  "context_surfaces_binding_delete",
  "context_surfaces_binding_recheck",
  "context_surfaces_binding_resume",
  "context_surfaces_binding_invite",
  "context_surfaces_link_revoke",
  "context_surfaces_settings_update",
  "context_surfaces_disconnect",
  "context_surfaces_seed_apply",
  "context_channels",
  // Read-only, but it calls Slack (users.conversations).
  "context_surfaces_slack_channels_list",
  // Promote a thread (PO-1181): creates a node, which a docs site may serve.
  "context_promote_thread",
  // Points a nest's mention events at an outside URL.
  "context_agent_webhooks",
  // Memory snowball (team chat C6): each can create or change a node a docs site may serve.
  "context_remember",
  "context_correct",
  "context_channel_watch",
  // Ask the nest (team chat C7): the question and retrieved text go to the model provider.
  "context_ask_nest",
  // Hire (PO-1201): a webhook hire points events at an outside URL.
  "context_hire_agent",
];

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let ownerKey: string;
let readKey: string;
let headlessKey: string;
let systemKey: string;
let nestId: string;

async function listTools(path: string, key: string): Promise<Tool[]> {
  const res = await app.request(path, {
    method: "POST",
    headers: { ...MCP_HEADERS, Authorization: `Bearer ${key}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
  });
  expect(res.status).toBe(200);
  const raw = await res.text();
  const line = raw.split("\n").find((l: string) => l.startsWith("data: "));
  const body = JSON.parse(line ? line.slice("data: ".length) : raw);
  return body.result.tools;
}

/** Every endpoint against every kind of key. */
function surfaces(): Array<[string, string, string]> {
  return [
    ["owner, per-nest", `/nests/${nestId}/mcp`, ownerKey],
    ["owner, server-level", "/mcp", ownerKey],
    ["read-only key, per-nest", `/nests/${nestId}/mcp`, readKey],
    ["read-only key, server-level", "/mcp", readKey],
    ["headless key, per-nest", `/nests/${nestId}/mcp`, headlessKey],
    ["headless key, server-level", "/mcp", headlessKey],
    ["system key, per-nest", `/nests/${nestId}/mcp`, systemKey],
    ["system key, server-level", "/mcp", systemKey],
  ];
}

function expectAnnotated(label: string, tools: Tool[]) {
  expect(tools.length, label).toBeGreaterThan(0);
  for (const t of tools) {
    for (const hint of ["readOnlyHint", "destructiveHint", "openWorldHint"]) {
      expect(typeof t.annotations?.[hint], `${label}: ${t.name}.${hint}`).toBe("boolean");
    }
  }
}

async function allDefinedNames(): Promise<string[]> {
  const { TOOL_DEFINITIONS } = await import("../src/mcp/tools.js");
  const { SERVER_TOOL_DEFINITIONS } = await import("../src/mcp/server-routes.js");
  const { WORKFLOW_TOOL_DEFINITIONS } = await import("../src/mcp/workflow-tools.js");
  const { METACOGNITION_TOOL_DEFINITIONS } = await import("../src/mcp/metacognition-tools.js");
  const { SURFACES_TOOL_DEFINITIONS } = await import("../src/mcp/surfaces-tools.js");
  const { CHANNEL_TOOL_DEFINITIONS } = await import("../src/mcp/channel-tools.js");
  const { AGENT_TOOL_DEFINITIONS } = await import("../src/mcp/agent-tools.js");
  const { MY_WORK_TOOL_DEFINITIONS } = await import("../src/mcp/my-work-tools.js");
  const { STREAM_TOOL_DEFINITIONS } = await import("../src/mcp/stream-tools.js");
  const { MESSAGE_TOOL_DEFINITIONS } = await import("../src/mcp/message-tools.js");
  const { CHAT_TOOL_DEFINITIONS } = await import("../src/mcp/chat-tools.js");
  const { MEMORY_TOOL_DEFINITIONS } = await import("../src/mcp/memory-tools.js");
  const { NEST_AGENT_TOOL_DEFINITIONS } = await import("../src/mcp/nest-agent-tools.js");
  const { HIRE_TOOL_DEFINITIONS } = await import("../src/mcp/hire-tools.js");
  const { OPENS_ON_TOOL_DEFINITION } = await import("../src/mcp/opens-on-tool.js");
  const { NEST_STREAM_TOOL_DEFINITIONS } = await import("../src/mcp/nest-stream-tool.js");
  const { NEST_SETUP_TOOL_DEFINITION } = await import("../src/mcp/nest-setup-tool.js");
  const { MEMORY_RULE_TOOL_DEFINITIONS } = await import("../src/mcp/memory-rules-tool.js");
  const { SERVICE_DESK_TOOL_DEFINITIONS } = await import("../src/mcp/service-desk-tools.js");
  const all = [
    ...NEST_AGENT_TOOL_DEFINITIONS,
    ...CHANNEL_TOOL_DEFINITIONS,
    ...MESSAGE_TOOL_DEFINITIONS,
    ...CHAT_TOOL_DEFINITIONS,
    ...HIRE_TOOL_DEFINITIONS,
    ...MY_WORK_TOOL_DEFINITIONS,
    ...STREAM_TOOL_DEFINITIONS,
    OPENS_ON_TOOL_DEFINITION,
    ...NEST_STREAM_TOOL_DEFINITIONS,
    NEST_SETUP_TOOL_DEFINITION,
    ...MEMORY_RULE_TOOL_DEFINITIONS,
    ...SERVICE_DESK_TOOL_DEFINITIONS,
    ...MEMORY_TOOL_DEFINITIONS,
    ...TOOL_DEFINITIONS,
    ...SERVER_TOOL_DEFINITIONS,
    ...WORKFLOW_TOOL_DEFINITIONS,
    ...AGENT_TOOL_DEFINITIONS,
    ...METACOGNITION_TOOL_DEFINITIONS,
    ...SURFACES_TOOL_DEFINITIONS,
  ];
  return [...new Set(all.map((t) => t.name))].sort();
}

beforeAll(async () => {
  process.env.FEATURE_WORKFLOW_PLANE = "true";
  process.env.FEATURE_METACOGNITION = "true";
  process.env.FEATURE_SURFACES = "true";
  process.env.EXPERIMENTAL_AGENT_STREAM = "true";
  process.env.EXPERIMENTAL_DOC_STREAM = "true";
  // context_ask_nest is offered whenever Hootie is on (Email a nest §5.8).
  process.env.HOOTIE_ENABLED = "true";
  process.env.SERVICE_DESK_ENABLED = "true";
  env = setupTestEnv();
  app = await createTestApp("key");
  const owner = await registerUser(app, "owner@annotations.test", "Owner");
  await resetAuthRateLimit();
  ownerKey = owner.apiKey;
  nestId = (await jsonRequest(app, "POST", "/nests", { name: "Annotated" }, ownerKey)).data.nest.id;

  const ro = await jsonRequest(app, "POST", "/auth/keys", { label: "ro", nest_id: nestId, capability: "read" }, ownerKey);
  expect(ro.status).toBeLessThan(300);
  readKey = ro.data.key ?? ro.data.apiKey ?? ro.data.api_key;
  expect(readKey).toBeTruthy();

  const sys = await jsonRequest(app, "POST", "/systems", { name: "Sync bot", capability: "write", nest_ids: [nestId] }, ownerKey);
  expect(sys.status).toBe(201);
  systemKey = sys.data.api_key;

  const { createHeadlessKey, setNestHeadless } = await import("../src/auth/headless.js");
  await setNestHeadless(nestId, true);
  const made = (await createHeadlessKey(nestId, "Buyer", owner.userId)) as any;
  headlessKey = made.apiKey ?? made.value?.apiKey;
  expect(headlessKey).toBeTruthy();
});

afterAll(async () => {
  delete process.env.FEATURE_WORKFLOW_PLANE;
  delete process.env.FEATURE_METACOGNITION;
  delete process.env.FEATURE_SURFACES;
  delete process.env.EXPERIMENTAL_AGENT_STREAM;
  delete process.env.EXPERIMENTAL_DOC_STREAM;
  delete process.env.HOOTIE_ENABLED;
  delete process.env.SERVICE_DESK_ENABLED;
  await env.cleanup();
});

describe("tools/list on every endpoint, for every key", () => {
  it("carries all three hints as booleans on every tool", async () => {
    for (const [label, path, key] of surfaces()) expectAnnotated(label, await listTools(path, key));
  });

  it("keeps them with the feature flags off", async () => {
    for (const flag of ["FEATURE_SURFACES", "FEATURE_METACOGNITION", "FEATURE_WORKFLOW_PLANE", "EXPERIMENTAL_AGENT_STREAM", "EXPERIMENTAL_DOC_STREAM"]) {
      process.env[flag] = "false";
      try {
        for (const [label, path, key] of surfaces()) expectAnnotated(`${flag} off, ${label}`, await listTools(path, key));
      } finally {
        process.env[flag] = "true";
      }
    }
  });

  it("gives a tool the same hints on both endpoints", async () => {
    const perNest = new Map((await listTools(`/nests/${nestId}/mcp`, ownerKey)).map((t) => [t.name, t.annotations]));
    for (const t of await listTools("/mcp", ownerKey)) {
      if (perNest.has(t.name)) expect(t.annotations, t.name).toEqual(perNest.get(t.name));
    }
  });

  it("matches the ticket's QA samples", async () => {
    const tools = await listTools("/mcp", ownerKey);
    const hints = (n: string) => tools.find((t) => t.name === n)!.annotations;
    expect(hints("context_search")).toMatchObject({ readOnlyHint: true, destructiveHint: false, openWorldHint: false });
    expect(hints("context_delete")).toMatchObject({ readOnlyHint: false, destructiveHint: true, openWorldHint: true });
    expect(hints("context_update")).toMatchObject({ readOnlyHint: false, destructiveHint: true, openWorldHint: true });
  });

  it("offers a headless key only read-only, closed-world tools", async () => {
    for (const path of [`/nests/${nestId}/mcp`, "/mcp"]) {
      for (const t of await listTools(path, headlessKey)) {
        expect(t.annotations, t.name).toMatchObject({ readOnlyHint: true, destructiveHint: false, openWorldHint: false });
      }
    }
  });

  it("offers a read-only key nothing that can overwrite or remove", async () => {
    for (const path of [`/nests/${nestId}/mcp`, "/mcp"]) {
      for (const t of await listTools(path, readKey)) {
        expect(t.annotations?.destructiveHint, t.name).toBe(false);
        // The one exception: it seeds the stock edge types the first time it is called.
        if (t.name !== "workflow_edge_types_list") expect(t.annotations?.readOnlyHint, t.name).toBe(true);
      }
    }
  });
});

describe("the classification", () => {
  it("is exactly the reviewed one, for every defined tool", async () => {
    const { TOOL_CLASSIFICATION } = await import("../src/mcp/annotations.js");
    const pick = (hint: "readOnlyHint" | "destructiveHint" | "openWorldHint") =>
      Object.entries(TOOL_CLASSIFICATION).filter(([, c]) => c[hint]).map(([n]) => n).sort();
    expect(pick("readOnlyHint")).toEqual([...READ_ONLY].sort());
    expect(pick("destructiveHint")).toEqual([...DESTRUCTIVE].sort());
    expect(pick("openWorldHint")).toEqual([...OPEN_WORLD].sort());
  });

  it("names a read action only where the tool's own schema declares it (PO-1728)", async () => {
    const { TOOL_CLASSIFICATION } = await import("../src/mcp/annotations.js");
    const { mcpRegistry } = await import("../src/hootie/mcp-provider.js");
    const schemas = new Map(mcpRegistry().map((e) => [e.name, (e.write_schema ?? e.input_schema) as { properties?: Record<string, { enum?: unknown[] }> }]));
    const withReads = Object.entries(TOOL_CLASSIFICATION).filter(([, c]) => c.readActions);
    expect(withReads.map(([n]) => n).sort()).toEqual(["context_distill_schedules", "context_memory_rules", "context_nest_teams", "context_systems"]);
    for (const [name, c] of withReads) {
      expect(c.readOnlyHint, name).toBe(false);
      const declared = schemas.get(name)?.properties?.action?.enum ?? [];
      for (const action of c.readActions!) expect(declared, `${name} ${action}`).toContain(action);
    }
  });

  it("never calls a tool both read-only and destructive", async () => {
    const { TOOL_CLASSIFICATION } = await import("../src/mcp/annotations.js");
    for (const [name, c] of Object.entries(TOOL_CLASSIFICATION)) {
      expect(c.readOnlyHint && c.destructiveHint, name).toBe(false);
    }
  });

  it("gives every tool a reason", async () => {
    const { TOOL_CLASSIFICATION } = await import("../src/mcp/annotations.js");
    for (const [name, c] of Object.entries(TOOL_CLASSIFICATION)) {
      expect(c.why.trim().length, name).toBeGreaterThan(10);
    }
  });

  // The guard. Adding a tool without classifying it fails the first check;
  // removing or renaming one and leaving its row behind fails the second.
  it("has a row for every defined tool, and no stale rows", async () => {
    const { TOOL_CLASSIFICATION } = await import("../src/mcp/annotations.js");
    const defined = await allDefinedNames();
    const classified = Object.keys(TOOL_CLASSIFICATION);
    expect(defined.filter((n) => !classified.includes(n)), "tools with no classification").toEqual([]);
    expect(classified.filter((n) => !defined.includes(n)), "stale classification rows").toEqual([]);
  });

  it("lists every defined tool to a nest owner with the flags on, so the guard sees what clients see", async () => {
    const listed = new Set([
      ...(await listTools(`/nests/${nestId}/mcp`, ownerKey)).map((t) => t.name),
      ...(await listTools("/mcp", ownerKey)).map((t) => t.name),
    ]);
    expect([...listed].sort()).toEqual(await allDefinedNames());
  });

  it("treats an unclassified name as the most cautious case rather than as safe", async () => {
    const { toolAnnotations } = await import("../src/mcp/annotations.js");
    expect(toolAnnotations("context_not_a_real_tool")).toEqual({
      title: "not a real tool",
      readOnlyHint: false,
      destructiveHint: true,
      openWorldHint: true,
    });
  });
});
