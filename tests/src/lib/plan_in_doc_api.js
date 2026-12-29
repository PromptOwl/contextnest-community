/**
 * Plan in a Document REST Helpers (PO-1854 make tasks, PO-1855 link embeds)
 *
 * Preconditions for the make-tasks and link-embeds suites are arranged through
 * the REST API: the Fernhill nest, the "Q1 launch plan" document in folder
 * `plans/`, its linked tasks and documents, a reader's folder share, review
 * on. What the browser changed is read back the same way: the plan's body and
 * versions, the tasks in the nest, a task's done state and versions.
 *
 * Extends ReaderModeApi, so the nest, document, steward, review, collaborator,
 * key and cleanup helpers are the same ones: every nest created here is in
 * the entity registry and is deleted after the test (`deleteCreatedNests()`).
 *
 * `shipsPlanInDoc` asks the server whether it has the feature: the MCP tool
 * `context_convert` (PO-1854) and `include_links` on `context_get` (PO-1855).
 */

import ReaderModeApi from './reader_mode_api.js';

/** The plan's checklist lines under "Before launch" (PO-1854 examples). */
export const PLAN_TASKS = [
  'Book the venue for the launch event',
  'Send Juniper the renewal',
  'Draft the press note',
  'Order the launch banners',
  'Brief the support team',
];

export const RUNBOOK_PARAGRAPH =
  'Doors open at nine. Priya opens, Dana runs the demo table, and the press call is at eleven.';

/** "Q1 launch plan" before anything is converted. */
export function planBody({ lines = PLAN_TASKS.map((t) => `- [ ] ${t}`) } = {}) {
  return [
    '# Q1 launch plan',
    '',
    '## Before launch',
    '',
    ...lines,
    '',
    '## Launch day runbook',
    '',
    RUNBOOK_PARAGRAPH,
    '',
  ].join('\n');
}

/** `- [ ] [[<id>]]` or `- [ ] [[<id>|<title>]]` — a line that links a task. */
export const LINKED_LINE = /^- \[[ xX]\] \[\[([^\]|]+)(?:\|([^\]]*))?\]\]\s*$/;

/** The node ids the converted lines of `body` link to, in order. */
export function linkedIds(body) {
  return String(body)
    .split('\n')
    .map((l) => l.match(LINKED_LINE))
    .filter(Boolean)
    .map((m) => m[1]);
}

class PlanInDocApi extends ReaderModeApi {
  // ── Arrange ──────────────────────────────────────────────────────────────

  /** POST /nests/:id/nodes — a document in `folder` (default `plans`). */
  async createDocIn(nestId, { title, content, folder = 'plans' }) {
    const data = await this.expectOk('POST', `/nests/${nestId}/nodes`, { title, content, folder });
    return data.node;
  }

  /** POST /nests/:id/nodes — a task in `folder` (default `plans`). */
  async createTaskIn(nestId, { title, content = '\n', folder = 'plans', assignee, due, tags }) {
    const data = await this.expectOk('POST', `/nests/${nestId}/nodes`, {
      title,
      content,
      type: 'task',
      folder,
      ...(assignee ? { assignee } : {}),
      ...(due ? { due } : {}),
      ...(tags ? { tags } : {}),
    });
    return data.node;
  }

  /** "Q1 launch plan" in `plans/`, with its five checklist lines and the runbook section. */
  async createPlan(nestId, { content = planBody(), title = 'Q1 launch plan' } = {}) {
    return this.createDocIn(nestId, { title, content });
  }

  /** PATCH /nests/:id/settings — the task rules' default stage (the Board's To do column). */
  async setDefaultStage(nestId, tag) {
    return this.setTaskRules(nestId, { default_stage_tag: tag });
  }

  /** POST /nests/:id/grants — a read (or write) share on one folder. */
  async shareFolder(nestId, { email, folder, role = 'read' }) {
    return this.expectOk('POST', `/nests/${nestId}/grants`, { target_type: 'folder', target: folder, email, role });
  }

  /** PATCH …/nodes/:id — a task's tags, the write the Board makes when a card moves. */
  async setTags(nestId, nodeId, tags) {
    return this.expectOk('PATCH', `/nests/${nestId}/nodes/${nodeId}`, { tags });
  }

  /** The display name this nest shows for a collaborator, or null. */
  async displayNameOf(nestId, email) {
    const rows = await this.listCollaborators(nestId).catch(() => []);
    const list = Array.isArray(rows) ? rows : (rows?.collaborators ?? []);
    const row = list.find((r) => String(r.email ?? r.user_email ?? '').toLowerCase() === email.toLowerCase());
    return row?.name ?? row?.display_name ?? null;
  }

  // ── Read back ────────────────────────────────────────────────────────────

  /** The node's current body as this caller is served it. */
  async bodyOf(nestId, nodeId) {
    const data = await this.expectOk('GET', `/nests/${nestId}/nodes/${nodeId}`);
    return String(data.node?.content ?? '');
  }

  /** The approved body (what a reader of the published version gets). */
  async approvedBodyOf(nestId, nodeId) {
    const data = await this.expectOk('GET', `/nests/${nestId}/nodes/${nodeId}?approved_only=1`);
    return String(data.node?.content ?? '');
  }

  /** How many versions the node has. */
  async versionCount(nestId, nodeId) {
    const data = await this.expectOk('GET', `/nests/${nestId}/nodes/${nodeId}/versions`);
    return (data.versions ?? []).length;
  }

  /** The version agents and readers of the published version are served, or null. */
  async approvedVersion(nestId, nodeId) {
    const data = await this.expectOk('GET', `/nests/${nestId}/nodes/${nodeId}/versions`);
    return data.approvedVersion ?? null;
  }

  /** Every task in the nest: `[{id, title, …}]`, sorted by id. */
  async tasks(nestId) {
    const data = await this.expectOk('GET', `/nests/${nestId}/nodes?content=0`);
    return (data.nodes ?? []).filter((n) => n.type === 'task').sort((a, b) => a.id.localeCompare(b.id));
  }

  /** True once the task is in one of the nest's done columns (the server stamps completed_at). */
  async isDone(nestId, nodeId) {
    const node = await this.node(nestId, nodeId);
    return !!node.completed_at;
  }

  /** `{status, data}` for a node; 404 once it is gone. */
  async nodeStatusCode(nestId, nodeId) {
    const res = await this.request('GET', `/nests/${nestId}/nodes/${nodeId}`);
    return res.status;
  }

  // ── MCP ──────────────────────────────────────────────────────────────────

  /**
   * One MCP tools/call with an API key alone, the way an agent calls.
   * `{ isError, text, data }`.
   */
  async mcpCall(apiKey, nestId, name, args) {
    const res = await fetch(new URL(`/nests/${nestId}/mcp`, process.env.BASE_URL), {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    });
    const raw = await res.text();
    const line = raw.split('\n').find((l) => l.startsWith('data: '));
    let body;
    try {
      body = JSON.parse(line ? line.slice(6) : raw);
    } catch {
      return { isError: true, text: `HTTP ${res.status}`, data: null };
    }
    if (body.error) return { isError: true, text: String(body.error.message ?? ''), data: null };
    const r = body.result ?? {};
    return {
      isError: r.isError === true,
      text: (r.content ?? []).map((c) => c.text ?? '').join(''),
      data: r.structuredContent ?? null,
    };
  }

  /** The MCP tool names this key is offered in the nest. */
  async mcpTools(apiKey, nestId) {
    const res = await fetch(new URL(`/nests/${nestId}/mcp`, process.env.BASE_URL), {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    });
    const raw = await res.text();
    const line = raw.split('\n').find((l) => l.startsWith('data: '));
    try {
      const body = JSON.parse(line ? line.slice(6) : raw);
      return body.result?.tools ?? [];
    } catch {
      return [];
    }
  }

  /**
   * Does the server under test ship plan-in-a-document? PO-1854 adds the MCP
   * tool `context_convert`; PO-1855 adds `include_links` to `context_get`.
   * `{ convert, embeds }`.
   */
  async shipsPlanInDoc(nestId) {
    const key = await this.createApiKey('plan-in-doc probe');
    try {
      const tools = await this.mcpTools(key.apiKey, nestId);
      const get = tools.find((t) => t.name === 'context_get');
      return {
        convert: tools.some((t) => t.name === 'context_convert'),
        embeds: !!get?.inputSchema?.properties?.include_links,
      };
    } finally {
      await this.revokeApiKey(key.id);
    }
  }
}

export default PlanInDocApi;
