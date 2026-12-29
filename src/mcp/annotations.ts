/**
 * What every MCP tool is called and does to the world, in one table: the single
 * source of each tool's `title` and `annotations` in tools/list on /mcp and
 * /nests/:id/mcp. Clients use the hints to warn before a call, and OpenAI's app
 * review reads them.
 *
 * Classify from the handler's real effect, not the tool's name:
 *  - readOnlyHint: nothing in the nest or on the server changes. Audit rows
 *    (the activity trace, the access log) and caches don't count as changes.
 *  - destructiveHint: it can overwrite or remove something that already exists,
 *    even when a version history keeps the earlier text.
 *  - openWorldHint: it can reach beyond the caller's authorised nests: arbitrary
 *    URLs or email addresses, the public internet, or a third-party workspace.
 *    A tool that can change what a nest's public docs site serves counts: the
 *    page is on the open web, and the rebuild can ping IndexNow.
 *    Notifying a nest's own members or its configured connectors doesn't count.
 *
 * A new tool needs a row here: test/mcp-annotations.test.ts fails without one,
 * and on a stale row. `why` is for reviewers; it never reaches clients.
 */
import { WEEKDAYS } from "../shared/weekdays.js";

export interface ToolClassification {
  readOnlyHint: boolean;
  destructiveHint: boolean;
  openWorldHint: boolean;
  /** What a person sees: 2-4 plain words. */
  title: string;
  why: string;
  /** The actions of an action-dispatching tool that change nothing ("list").
   *  The tool as a whole still writes; only these actions are reads. */
  readActions?: readonly string[];
  /** The handler checks its own arguments and answers a wrong or missing one in
   *  its own words. tools/list still shows the schema; the SDK lets all through. */
  checksArgs?: true;
  /** Arguments that hold this tool's own ids, not a document's, though the name
   *  is one that other tools use for a document (`id`), and how a card names them. */
  ownIds?: Readonly<Record<string, OwnId>>;
  /** Arguments that a card says in words of their own: the label, and the value when it is not the argument's. */
  argWords?: Readonly<Record<string, { label: string; value?: (v: unknown) => string }>>;
  /** A card's title for each writing action of an action-dispatching tool. */
  actionTitles?: Readonly<Record<string, string>>;
  /** The results are the caller's alone, beyond what the nest shows its people:
   *  Hootie is not offered the tool where others read the answer. */
  personal?: true;
  /** Does this call change who, or what outside system, can see or reach
   *  something? `true`: every call does. */
  access?: true | ((args: Record<string, unknown>) => boolean);
}

export interface OwnId {
  /** What the thing is called: "Schedule". */
  label: string;
  /** The thing's name and nest, looked up as this person, and how this call's
   *  removal of it can be undone, when it can. Null for an id that is not
   *  theirs, the same as for one that nobody has. */
  find: (id: string, userId: string, args: Record<string, unknown>) => Promise<{ name: string; nestId: string; undo?: string } | null>;
}

const read = (title: string, why: string): ToolClassification => ({ readOnlyHint: true, destructiveHint: false, openWorldHint: false, title, why });
/** Reads, but from outside the nest. */
const readOutside = (title: string, why: string): ToolClassification => ({ readOnlyHint: true, destructiveHint: false, openWorldHint: true, title, why });
/** Writes that only add. */
const add = (title: string, why: string): ToolClassification => ({ readOnlyHint: false, destructiveHint: false, openWorldHint: false, title, why });
const addOutside = (title: string, why: string): ToolClassification => ({ readOnlyHint: false, destructiveHint: false, openWorldHint: true, title, why });
/** Writes that can overwrite or remove. */
const overwrite = (title: string, why: string): ToolClassification => ({ readOnlyHint: false, destructiveHint: true, openWorldHint: false, title, why });
const overwriteOutside = (title: string, why: string): ToolClassification => ({ readOnlyHint: false, destructiveHint: true, openWorldHint: true, title, why });

/** Marks the actions of a writing tool that only read. */
const reads = (row: ToolClassification, ...readActions: string[]): ToolClassification => ({ ...row, readActions });
/** Marks a tool whose calls (all, or those `when` picks) change who can see
 *  or reach something. */
const access = (row: ToolClassification, when?: (args: Record<string, unknown>) => boolean): ToolClassification => ({ ...row, access: when ?? true });
// Every handler lower-cases the action before it acts on it, so the rules do too:
// "Invite" is an invite (rollup 5 red team, F1).
const actionIs = (...actions: string[]) => (a: Record<string, unknown>) => actions.includes(String(a.action).toLowerCase());

export const TOOL_CLASSIFICATION: Record<string, ToolClassification> = {
  // ─── Server level ───────────────────────────────────────────────────────
  nest_index: read("List nests", "Lists the nests these credentials can read."),
  // First-run onboarding (PO-1185).
  context_appearance: read("View appearance", "Returns the server's navigation rail color; changes nothing."),
  context_hootie_instructions: overwrite("Hootie instructions", "Reads the instruction layers that apply to the caller; saves their own (or, for a server admin, the organization's draft) as a new version."),
  context_appearance_update: overwrite("Set navigation color", "Replaces the server-wide navigation rail color for every user (an empty value restores the default)."),
  context_onboarding: read("Onboarding status", "Reads the caller's welcome-screen state, the activity trace and the caller's own distill job; changes nothing."),
  // Nest templates (PO-1619).
  context_template_libraries: read("List templates", "Lists the template libraries and their templates for a server admin; changes nothing."),
  context_template_library_add: overwrite("Add template library", "Changes the server-wide list of template library nests (what every New nest picker offers)."),
  context_template_library_remove: overwrite("Remove template library", "Removes a nest from the server-wide template library list, so its templates leave every New nest picker; no document is deleted."),
  context_template_retire: add("Retire template", "Writes a manifest change as a new draft submitted for review in the library; takes effect only when a reviewer approves it."),
  context_template_save: add("Save as template", "Writes a nest's snapshot into a template library as new drafts submitted for review; publishes nothing and overwrites no approved text (a re-save drafts a new version)."),
  context_recipes: read("List recipes", "Reads the catalog of recipes a new nest can start from; changes nothing."),
  context_onboarding_update: add("Update onboarding", "Flips the caller's own welcome-screen flag, or adds the caller's nest; never removes anything."),
  // Distill (PO-1955).
  context_distill: { ...addOutside("Distill a source", "Fetches a URL or returns a prompt for the agent (kind mcp); adds drafts (and, on a first server run, the ontology document); never overwrites."), checksArgs: true },
  context_distill_jobs: { ...read("View distill jobs", "Reads the caller's own distill jobs; changes nothing."), checksArgs: true, personal: true },
  context_distill_schedules: {
    ...reads(overwriteOutside("Distill schedules", "Lists the schedules; the other actions make, change, delete or run one, and a run fetches its source from outside."), "list"),
    checksArgs: true,
    personal: true,
    actionTitles: { create: "Create distill schedule", update: "Change distill schedule", delete: "Delete distill schedule", restore: "Restore distill schedule", run: "Run distill schedule now" },
    argWords: {
      weekday: { label: "Day", value: (v) => (v === null ? "Every day" : (WEEKDAYS[v as number] ?? String(v))) },
      enabled: { label: "Paused", value: (v) => (v === false ? "Yes" : "No") },
    },
    ownIds: {
      id: {
        label: "Schedule",
        find: async (id, userId, args) => {
          // Loaded on use: this table is data that anything may import.
          const s = await (await import("../distill/schedules.js")).findSchedule(id, userId);
          const kept = s && !s.deleted_at && actionIs("delete")(args);
          return s && { name: s.name, nestId: s.nest_id, ...(kept ? { undo: "The schedule moves to Deleted. You can restore it, paused." } : {}) };
        },
      },
    },
  },
  nest_create: add("Create nest", "Creates a new nest, empty or from a recipe; a taken name gets a suffix, never an overwrite."),
  context_app_pins: read("List pinned apps", "Lists the apps pinned to the caller's Home, or a nest's app tiles the caller can read; changes nothing."),
  context_app_pin: add("Pin app", "Pins or unpins a view that is an app as a tile on the caller's Home or, for curators, a nest's front; never changes the view."),
  nest_pin: add("Pin nest", "Pins or unpins a nest for the caller alone (a personal bookmark that orders their list); changes nothing about the nest."),

  // ─── Reading a nest ─────────────────────────────────────────────────────
  context_init: read("Load nest instructions", "Returns CONTEXT.md and the always-include documents."),
  context_instructions_history: read("View instructions history", "Returns past revisions of CONTEXT.md."),
  context_overview: read("Get nest overview", "Returns counts and a listing of what the caller can see."),
  context_search: read("Search documents", "Full-text search over documents the caller can read."),
  context_query: read("Run selector query", "Runs a selector over the nest's graph."),
  context_table_query: read("Query table rows", "Returns rows from a table node."),
  context_get: read("Read document", "Returns one document."),
  context_list: read("List documents", "Lists documents."),
  context_resolve: read("Fetch matching documents", "Resolves a selector to documents and their bodies."),
  context_export: read("Export whole nest", "Returns the readable documents as one text; it sends nothing anywhere."),
  context_comments: read("Read comments", "Returns a document's comment threads."),
  context_channel_read: read("Read channel", "Returns a channel's posts or one thread."),
  context_message_read: read("Read message", "Returns one channel message, with its edit history on request."),
  context_channel_search: read("Search messages", "Searches channel messages the caller can read."),
  context_decisions: read("View conversation decisions", "Returns the decisions promoted or remembered from conversations."),
  context_channel_knowledge: read("View channel knowledge", "Returns the nodes a channel produced and their review status."),
  context_relations: read("List task relations", "Returns a task's relations."),
  context_boards: read("List boards", "Lists saved boards."),
  context_board_items: read("List board items", "Returns a board's items."),
  context_fields: read("List custom fields", "Lists custom field definitions."),
  context_stewards: read("Show stewards", "Returns who reviews a document, or the nest's roster."),
  context_deletion_queue: read("View deletion requests", "Lists pending deletion requests."),
  context_access_requests: read("View access requests", "Lists pending access requests."),
  context_review_queue: read("View review queue", "Lists review requests."),
  context_my_drafts: read("View my drafts", "Lists the caller's unsubmitted drafts."),
  context_stream: read("Read the stream", "Lists recent document versions the caller can read (po-1214)."),
  context_my_work: read("View my work", "Returns the caller's queue: mentions, reviews and requests, assignments, notifications."),
  context_versions: read("View version history", "Returns a document's version history."),
  context_pull_log: read("View context pulls", "Returns the recorded retrievals and the documents each handed over."),
  context_unsynced_list: read("List unsynced folders", "Lists server folders not yet synced to a nest."),

  // ─── Documents ──────────────────────────────────────────────────────────
  context_create: addOutside("Create document", "Creates a node; a title or path already in use is refused. On a nest with a docs site, this can change a public page."),
  context_upload: overwriteOutside("Upload file", "Downloads from any public https URL; node_id replaces an Office document's file with a new version."),
  // Decided 2026-12-16 (PO-1854): makes nodes in the source's folder with the
  // nest's own rules; never changes who can read anything.
  context_convert: { ...add("Make tasks from document", "Creates tasks or a document from part of a document and turns those lines into links to them, in one write; nothing is removed and the change can be undone."), access: () => false },
  context_update: overwriteOutside("Update document", "Replaces content, tags and fields of an existing node. On a nest with a docs site, this can change a public page."),
  context_board_rank: overwrite("Rank board column", "Reorders one column of a saved board; cards not named keep their places."),
  context_bulk_update: overwriteOutside("Update many documents", "Changes tags, fields and columns on up to 100 existing nodes. On a nest with a docs site, this can change a public page."),
  context_delete: overwriteOutside("Delete documents", "Deletes nodes with their history, irreversibly. On a nest with a docs site, this can change a public page."),
  context_archive: addOutside("Archive document", "Takes a node out of lists and retrieval; nothing is deleted and context_unarchive restores it."),
  context_unarchive: addOutside("Unarchive document", "Brings an archived node back in the status it left."),
  context_move: addOutside("Move document or folder", "Refiles a node or folder; an occupied destination is refused, history follows, and it can be moved back. On a nest with a docs site, this can change a public page."),
  context_table_rows: overwriteOutside("Change table rows", "Updates and deletes rows of a table node. On a nest with a docs site, this can change a public page."),
  context_instructions_update: overwrite("Replace nest instructions", "Replaces the whole of CONTEXT.md."),
  context_task_log: add("Log task activity", "Appends to a task's log; claiming only takes an unassigned task."),

  // ─── Comments and relations ─────────────────────────────────────────────
  context_channels: overwriteOutside("Manage channels", "Lists, creates or archives channels; a channel is a node, so creating or archiving one can change what a public docs site serves, like context_create."),
  context_agent_webhooks: access(overwriteOutside("Manage agent webhooks", "Lists, sets or removes where an agent's @mentions are POSTed; set replaces a target and the server then sends events to that outside URL."), actionIs("set")),
  // Team chat C2 (PO-1197). Conversations and private channels are nodes the
  // public docs site never serves, so none of these reaches outside.
  context_conversation_read: read("Read conversation", "Returns a direct or group conversation's posts, one thread, or what is new since a cursor; nothing changes."),
  context_conversations: access(overwrite("Manage conversations", "Lists, starts or finds direct and group conversations, adds a member, or leaves one; leaving removes your own membership."), actionIs("add")),
  context_channel_members: access(overwrite("Manage channel members", "Lists a channel's members, invites, joins or leaves, or makes it private or public, which changes who can read it."), actionIs("invite", "set_private")),
  context_chat_preferences: overwrite("Chat notification preferences", "Reads or sets your chat notification level for a nest or one conversation, replacing the previous level."),
  context_presence: add("Set presence", "Lists who is around in the nest, or marks you active for five minutes; nothing is kept beyond that."),
  context_remember: addOutside("Remember as node", "Creates a node from a message or thread as your own draft (review queue on a governed nest) and replies in the thread. On a nest with a docs site, a published one can change a public page."),
  context_correct: overwriteOutside("Propose a correction", "Drafts a new version of a node with a correction block and submits it for review; replies in the thread. Where your own edit would publish, this publishes."),
  context_channel_watch: overwriteOutside("Watch channel", "Saves which metacognition agent watches a channel and runs it; the agent then proposes drafts for review from the conversation (it never posts)."),
  // The nest in the conversation (team chat C7, PO-1198).
  context_ask_nest: addOutside("Ask the nest", "Runs a Hootie turn as the caller: the question, the thread's text and retrieved documents go to the configured model provider (outside); with post, adds messages and files hootie-authored drafts for review — never publishes or edits what exists."),
  context_agents: overwrite("Agent profiles", "Lists and reads agent profiles (a query over existing data); with a description, replaces the agent's earlier description. A read-only key gets a list/read-only view."),
  context_handoff: add("Hand off a thread", "Adds a handoff message (which mentions the target, so it notifies or wakes them like any comment) or a status update; nothing is edited or removed."),
  context_propose: add("Propose for approval", "Files your plan as a draft in the review queue and posts an approve card in the thread; nothing is published until a person approves it."),
  // Hire agents and recommend them (PO-1201, team chat C10).
  context_hire_catalog: read("View agent catalog", "Lists the kinds of agent this server can offer the nest, with availability."),
  context_hired_agents: read("List hired agents", "Lists the nest's hired agents, derived from existing rows."),
  context_agent_identity: read("Who am I (agent)", "For a hired agent's key: its handle, name, nest and owner."),
  context_agent_recommendations: add("Agent recommendations", "Lists rule-based recommendations; dismiss adds the caller's own mark and removes nothing shared."),
  context_hire_agent: access(overwriteOutside("Hire or release agent", "Hire creates a metacognition agent, an agent webhook (the server then POSTs to that outside URL) or a nest-scoped key; let_go deletes one of those."), (a) => a.action !== "let_go"),
  context_promote_thread: addOutside("Promote thread to node", "Creates a decision or task node from a thread and replies in it; a title already in use is refused. On a nest with a docs site, this can change a public page."),
  context_comment: add("Add comment", "Adds a comment; it never edits an existing one. Notifies nest members."),
  context_message: overwrite("Act on message", "Reacts to, pins or saves a channel message; edit replaces the caller's own text (history kept) and delete leaves a tombstone. Nothing leaves the nest."),
  context_resolve_comment: add("Resolve comment thread", "Flips a thread between open and resolved; the thread is kept and can be reopened."),
  context_add_relation: add("Add task relation", "Adds a relation; duplicates are refused."),
  context_remove_relation: overwrite("Remove task relation", "Removes a relation."),

  // ─── Custom fields ──────────────────────────────────────────────────────
  context_create_field: add("Create custom field", "Adds a field definition."),
  context_update_field: overwrite("Update custom field", "Changes an existing field definition."),
  context_delete_field: overwrite("Delete custom field", "Removes a field definition."),

  // ─── Governance ─────────────────────────────────────────────────────────
  context_request_deletion: add("Request deletion", "Files a request; nothing is deleted."),
  context_resolve_deletion: overwriteOutside("Decide deletion request", "Honouring a request deletes a document or folder, or deletes or archives the nest. On a nest with a docs site, this can change a public page."),
  context_request_access: add("Request write access", "Files a request; the nest's admins are notified."),
  context_resolve_access_request: access(add("Decide access request", "Adds access or raises a role; nobody loses anything, unlike context_grant, which can lower one.")),
  context_submit_review: add("Submit for review", "Opens a review request on an existing version; content is unchanged."),
  context_approve: overwriteOutside("Approve document", "Publishes the version, replacing the text served to AI. On a nest with a docs site, this can change a public page."),
  context_reject: add("Reject document", "Marks the version rejected; the published text and the draft stay."),
  context_assign_steward: access(addOutside("Assign steward", "Adds a steward and turns on governed mode; an unknown email address is emailed an invitation. An existing assignment is refused, not replaced.")),
  context_share_nest: access(addOutside("Share nest", "Adds a collaborator; an unknown email address is emailed an invitation. An existing collaborator is refused, not changed.")),
  context_grant: access(overwriteOutside("Share document or folder", "Shares a document or folder; an unknown email address is emailed an invitation, and an existing grant's role is overwritten.")),
  context_sync_folder: overwrite("Import server folder", "Imports a server folder into a new nest, then deletes the source folder from disk."),

  // ─── Nest administration ────────────────────────────────────────────────
  context_headless: access(overwrite("Manage headless publishing", "Dispatches status, enable, disable, create_key and revoke_key; disabling pauses and revoking removes keys. The token goes only to the caller."), actionIs("enable", "create_key")),
  context_nest_stream: read("Read the nest's Stream", "Lists drafts in review, edits made outside the app, recent decisions and changes the caller can read (PO-1629)."),
  context_external_edit_decide: overwrite("Decide an outside edit", "Accepting commits an edit made outside the app as the document's new version; rejecting discards it."),
  context_nest_setup: read("Read nest setup", "Reads the nest's Setup: template, sources, agents, who can read it, where it opens."),
  context_nest_email: overwrite("Nest email settings", "Reads, or replaces, how often you get emails about this nest and whether it can be asked by email."),
  context_email_settings: overwrite("Email settings", "Reads, or replaces for yourself, how often you get email, your time zone and per-nest overrides."),
  // Service desk (email to a nest's help address becomes a request).
  context_service_desk_list: read("List service requests", "Lists the nest's service requests with status, assignee and response-target state; changes nothing."),
  context_service_desk_get: read("Read service request", "Returns one service request and its thread; changes nothing."),
  context_service_desk_held_list: read("List held email", "Lists email to the help address that was held instead of becoming a request; changes nothing."),
  context_service_desk_set: overwrite("Change service request", "Replaces a request's status, assignee or priority."),
  context_service_desk_reply: addOutside("Reply to service request", "Emails the requester (outside the nest) and adds the reply to the request; nothing is overwritten."),
  context_service_desk_note: add("Add internal note", "Adds a note to the request; it is never emailed and nothing is overwritten."),
  context_service_desk_held_accept: addOutside("Accept held email", "Makes a request from a held email and, when acknowledgements are on, emails the sender (outside the nest)."),
  context_service_desk_held_drop: overwrite("Drop held email", "Marks a held email dropped and deletes its text; it never becomes a request."),
  context_service_desk_settings: overwrite("Service desk settings", "Reads, or (owner or admin) replaces, the nest's service desk settings: on or off, who can email it, stored text, acknowledgement, targets."),
  context_opens_on: overwrite("Set the opening view", "Reads, or (owner/admin) replaces, which view the nest opens on: Chat, Documents or Stream."),
  context_set_visibility: access(overwriteOutside("Set nest visibility", "Replaces who can read the nest, up to anyone on the internet.")),
  // Public links (PO-1365): /p/<slug> pages on the open web.
  context_public_links: read("List public links", "Lists the nest's publish rows and their URLs."),
  context_public_link_create: access(addOutside("Publish public link", "Adds a page on the open web that serves the document's approved version, and emails an invite list; it replaces nothing.")),
  context_public_link_update: access(overwriteOutside("Update public link", "Overwrites a published page's settings in place (whether it shows the Make your own nest strip); the page is on the open web.")),
  context_public_link_revoke: overwriteOutside("Revoke public link", "Takes a published page off the open web for good; the document is untouched."),
  context_nest_teams: access(reads(overwrite("Share nest with teams", "Dispatches list, share and unshare; sharing gives every team member their team role on the nest, and unsharing removes it."), "list"), actionIs("share")),
  context_systems: access(reads(overwrite("Manage system identities", "Dispatches list, create, rotate, revoke, add_nest and remove_nest; rotating and revoking kill keys. The token goes only to the caller."), "list"), actionIs("create", "add_nest")),

  // ─── Metacognition agents ───────────────────────────────────────────────
  context_metacognition_list: read("List metacognition agents", "Lists configured agents and agent documents."),
  context_metacognition_suggest: read("Suggest agent settings", "Derives a config from the agent document; it saves nothing and fetches nothing, feed links included."),
  context_metacognition_preview: read("Preview agent settings", "Validates a config and summarizes it; it saves nothing and fetches nothing."),
  context_metacognition_configure: overwriteOutside("Save agent settings", "Replaces an agent's stored settings and points it at arbitrary public feeds and MCP servers, which its schedules and hooks then reach."),
  context_metacognition_run: overwriteOutside("Run agent now", "Starts one run that may fetch the agent's feeds, call its MCP servers and the model; its drafts replace working copies, and it withdraws its own rejected drafts, deleting any never published."),
  context_metacognition_schedule: overwrite("Schedule agent", "Reads or replaces an agent's schedule; each scheduled run calls the model and spends the nest's budget."),
  context_metacognition_remove: overwrite("Remove metacognition agent", "Removes an agent's settings; the document and past runs stay."),

  // ─── Memory (Forget and Learn rules) ────────────────────────────────────
  context_memory_rules: reads(overwrite("Memory rules", "Dispatches list, get, preview, create, update, remove, pause, resume, run, set_budget, set_autopilot, list_retired, restore, ask_restore and decide_digest; deciding a digest archives the notes it approves (restore brings them back); nothing deletes a note."), "list", "get", "list_retired"),
  context_propose_retire: add("Propose retiring a note", "Files one retire line into the rule run's digest; nothing is archived until the reviewer approves it."),
  context_propose_merge: add("Propose merging notes", "Files one merge line into the rule run's digest; the duplicate is archived only when the reviewer approves it."),
  context_propose_new: add("Propose a new note", "Creates a draft note (with its review_by date) and submits it for review; nothing is published until a reviewer approves it."),

  // ─── Workflow plane ─────────────────────────────────────────────────────
  workflow_run: add("Start workflow run", "Records a new run and returns the bundle; the caller does the executing."),
  workflow_run_step: add("Record run step", "Appends a step to an open run."),
  workflow_run_close: overwrite("Close workflow run", "Closes a run; a trace sent here replaces the stored one."),
  workflow_run_get: read("View workflow run", "Returns one run's trace."),
  workflow_runs_list: read("List workflow runs", "Lists runs, or an agent's stats."),
  workflow_edges_list: read("List workflow edges", "Lists edges."),
  workflow_edge_create: add("Create workflow edge", "Adds an edge; duplicates and cycles are refused."),
  workflow_edge_delete: overwrite("Delete workflow edge", "Deletes an edge."),
  workflow_edge_types_list: add("List edge types", "Lists edge types, and writes the five stock types the first time a nest asks."),
  workflow_edge_type_upsert: overwrite("Save edge type", "Overwrites an edge type of the same name."),
  workflow_edge_type_delete: overwrite("Delete edge type", "Deletes an edge type."),

  // ─── Agent control room (po-1186) ───────────────────────────────────────
  context_agent_register: add("Register agent", "Creates an agent node if none has that id; an existing agent is left as it is."),
  context_agent_run_start: add("Start agent run", "Records a new run (report-only by default); a repeated idempotency key replays, never duplicates."),
  context_agent_run_step: add("Record agent step", "Appends a decision, proposal, outcome or other step to an open run."),
  context_agent_run_close: overwrite("Close agent run", "Closes a run; the trace sent here replaces the stored one."),
  context_agent_ledger: read("View decision ledger", "Lists agent decisions with their chain to the saved version."),
  context_agent_ledger_trace: read("Trace ledger entry", "Returns one decision's chain, steps and gaps."),
  context_agent_ledger_export: read("Export decision ledger", "Returns ledger rows as NDJSON; it sends nothing anywhere (the export is logged)."),
  context_agent_rollups: read("View agent rollups", "Counts the ledger by day or week and by agent, nest or channel."),
  context_agent_ledger_org: read("View org ledger", "The decision ledger across the nests the caller administers."),
  context_agent_rollups_org: read("View org rollups", "Rollups across the nests the caller administers."),

  // ─── Surfaces: reads ────────────────────────────────────────────────────
  context_surfaces_status: read("Show Surfaces status", "Counts bindings from the server's own tables."),
  context_surfaces_bindings_list: read("List conversation bindings", "Lists bindings from the server's own tables."),
  context_surfaces_binding_preview: readOutside("Preview conversation binding", "Saves nothing, but asks the third-party workspace for the conversation's members."),
  context_surfaces_links_list: read("List identity links", "Lists identity links."),
  context_surfaces_link_reviews_list: read("List link reviews", "Lists pending link reviews."),
  context_surfaces_settings_get: read("View Surfaces settings", "Returns the Surfaces settings."),
  // The model route (po-1419): a server setting.
  context_model_route_get: read("View model route", "Returns whether a failing own model key falls back to PromptOwl's gateway."),
  context_model_route_update: overwrite("Set model fallback", "Overwrites the server's fallback setting; turning it on lets model calls reach PromptOwl's gateway when an own key fails."),
  context_surfaces_windows_list: read("View judgement log", "Returns the verdict log."),
  context_surfaces_proposals_list: read("List Surfaces proposals", "Lists proposals."),
  context_surfaces_my_pending: read("View my pending proposals", "Lists the caller's pending proposals."),
  context_surfaces_commits_list: read("View commit audit", "Returns the commit audit."),
  context_surfaces_budget_get: read("View Surfaces budget", "Returns the nest's spend budget."),
  context_surfaces_seed_list: read("List available seeds", "Lists available seeds."),
  context_surfaces_seed_status: read("View applied seeds", "Lists applied seeds."),
  context_surfaces_cold_start: read("View cold start", "Counts approved documents per seed folder from the server's own tables."),
  context_surfaces_slack_channels_list: readOutside("List Slack channels", "Saves nothing, but asks the third-party workspace which channels the bot is in."),

  // ─── Surfaces: writes ───────────────────────────────────────────────────
  context_surfaces_binding_create: access(addOutside("Bind conversation", "Binds a conversation: reads its members from the workspace and posts a notice there.")),
  context_surfaces_binding_update: overwriteOutside("Update conversation binding", "Overwrites a binding's settings and re-runs the guard against the workspace, which can pause it and purge its buffer."),
  context_surfaces_binding_delete: overwriteOutside("Unbind conversation", "Unbinds: purges the buffer and withdraws pending cards in the workspace."),
  context_surfaces_binding_recheck: overwriteOutside("Recheck binding guard", "Re-reads members from the workspace; a failed guard pauses the binding and purges its buffer."),
  context_surfaces_binding_resume: access(addOutside("Resume conversation binding", "Resumes capture after re-reading members from the workspace.")),
  context_surfaces_binding_invite: access(addOutside("Invite Nest back", "Brings Nest back to a conversation after checking its members in the workspace.")),
  context_surfaces_link_revoke: overwriteOutside("Revoke identity link", "Revokes an identity link and can DM the linked owner in the workspace."),
  context_surfaces_link_unblock: access(overwrite("Unblock identity matching", "Clears a matching block, so auto-matching can link that user again; it removes no link and no content.")),
  context_surfaces_link_review_decide: access(add("Decide link review", "Records the decision and creates the link on approval; an existing link is refused.")),
  context_surfaces_slack_install_create: add("Start Slack install", "Creates a pending install and returns the manifest; it contacts nothing."),
  context_surfaces_settings_update: overwriteOutside("Update Surfaces settings", "Overwrites settings; turning DM capture off deletes DM buffers, and sign-in alert changes DM and email owners."),
  context_surfaces_budget_update: overwrite("Set Surfaces budget", "Overwrites the nest's spend cap."),
  context_surfaces_disconnect: overwriteOutside("Disconnect workspace", "Revokes the workspace token and deletes the install's secrets, bindings, buffers, drafts and links."),
  context_surfaces_seed_apply: overwriteOutside("Apply seed to nest", "With upgrade, overwrites untouched seeded documents; the org mirror reads members from the workspace."),
};

/** What a tool with no row gets. The guard test fails on such a tool, but one
 *  that reached production anyway must claim the most caution, not the least. */
const UNCLASSIFIED = { readOnlyHint: false, destructiveHint: true, openWorldHint: true };

/**
 * Is this call a read? Decided by the tool's row, never by an argument alone:
 * the tool is read-only, or the row names this action as one of its read
 * actions. A tool with no row is never a read.
 */
export function isReadCall(name: string, args: Record<string, unknown> = {}): boolean {
  return (Object.hasOwn(TOOL_CLASSIFICATION, name) && TOOL_CLASSIFICATION[name].readOnlyHint) || isReadAction(name, args);
}

/** Is this one of the read actions that a writing tool's row declares? */
export function isReadAction(name: string, args: Record<string, unknown> = {}): boolean {
  const actions = Object.hasOwn(TOOL_CLASSIFICATION, name) ? TOOL_CLASSIFICATION[name].readActions : undefined;
  return typeof args.action === "string" && !!actions?.includes(args.action.toLowerCase());
}

/** Does the call reach outside the nest (another service, the network)? A
 *  tool with no row is taken to; a declared read action stays inside. */
export function reachesOutside(name: string, args?: Record<string, unknown>): boolean {
  if (isReadAction(name, args)) return false;
  return !Object.hasOwn(TOOL_CLASSIFICATION, name) || TOOL_CLASSIFICATION[name].openWorldHint !== false;
}

/** Does this call change who can see or reach something? */
export function changesAccess(name: string, args: Record<string, unknown> = {}): boolean {
  const rule = Object.hasOwn(TOOL_CLASSIFICATION, name) ? TOOL_CLASSIFICATION[name].access : undefined;
  return rule === true || (typeof rule === "function" && rule(args));
}

/** A title for a tool with no row: its name, spaced out. */
function fallbackTitle(name: string): string {
  return name.replace(/^context_/, "").replace(/_/g, " ");
}

/** A tool's human title. */
export function toolTitle(name: string): string {
  return Object.hasOwn(TOOL_CLASSIFICATION, name) ? TOOL_CLASSIFICATION[name].title : fallbackTitle(name);
}

/** The title a tool's row gives this call's action, if it gives one. */
export function actionTitle(name: string, args: Record<string, unknown>): string | undefined {
  const titles = Object.hasOwn(TOOL_CLASSIFICATION, name) ? TOOL_CLASSIFICATION[name].actionTitles : undefined;
  const action = String(args.action).toLowerCase();
  return titles && Object.hasOwn(titles, action) ? titles[action] : undefined;
}

/** The annotations a tool carries in tools/list. */
export function toolAnnotations(name: string): { title: string; readOnlyHint: boolean; destructiveHint: boolean; openWorldHint: boolean } {
  const row = Object.hasOwn(TOOL_CLASSIFICATION, name) ? TOOL_CLASSIFICATION[name] : undefined;
  if (!row) return { title: toolTitle(name), ...UNCLASSIFIED };
  const { title, readOnlyHint, destructiveHint, openWorldHint } = row;
  return { title, readOnlyHint, destructiveHint, openWorldHint };
}
