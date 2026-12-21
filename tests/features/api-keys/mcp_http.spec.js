/**
 * MCP over HTTP with an API key (PO-1811) — CN-KEYS-010 to CN-KEYS-013
 *
 * Under test: the nest's MCP endpoint (`/nests/<id>/mcp`, the SDK's streamable
 * HTTP transport mounted on hono in src/mcp/) reached with a key made on the
 * API keys page (ui/src/pages/app/api-keys/page.tsx). PO-1811 upgrades hono,
 * @hono/node-server and the SDK's transitive dependencies on that path.
 *
 * - CN-KEYS-010: an agent connected with a new key lists the tools and finds a
 *   document with context_search; the nest's activity trace records the call.
 * - CN-KEYS-011: a malformed request and an oversized one get a 4xx, and the
 *   agent's next call and the app still work.
 * - CN-KEYS-012: the ledger's `from` / `to` take hh:mm with Z or an offset as
 *   the :00 time, over REST and MCP; a time with no zone is refused. Skips on a
 *   server without the workflow plane, unless CN_EXPECT_CONTROL_ROOM=1. Only the
 *   range is checked: the rows, the other ledger routes and `started_at` on a
 *   run start are in test/agent-event-iso-minutes.test.ts.
 * - CN-KEYS-013: one invalid REST body and one invalid tool argument get the
 *   recorded errors. The other recorded cases are in
 *   test/nest-validation-errors-golden.test.ts and test/mcp-wire-golden.test.ts.
 *
 * Conventions
 * -----------
 * - The key belongs to `secondary_user` when one is configured, else to
 *   `primary_user` (as in api_keys.spec.js: keys are capped at 20 per account,
 *   and a test that needs a free slot skips without one). Every key a test
 *   makes carries a token of that test and is revoked after it.
 * - The nest is owned by `primary_user` (AUTO_ name, registered, deleted after
 *   the test) and shared with the key holder as a viewer.
 * - The agent speaks MCP through @modelcontextprotocol/sdk, as a connected
 *   client does, with the key alone (no session cookie, which would win).
 */

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { test, expect } from '../../src/lib/base_test.js';
import { samples } from '../../src/lib/roles.js';

const primaryRole = samples.primary_user ?? null;
const secondaryRole = samples.secondary_user ?? null;
/** The account whose key the agent uses. */
const holderRole = secondaryRole ?? primaryRole;

/** A write can take seconds to land on a shared server. */
const WRITE = { timeout: 60_000 };

/** Larger than the MCP transport takes (4 MB) and smaller than the app's request cap. */
const OVERSIZED_BYTES = 5 * 1024 * 1024;

/** A name token no other key on the account will carry. */
function token() {
  return `AUTO_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
}

test.describe('MCP over HTTP', { tag: ['@regression', '@area-keys-connect-and-headless', '@journey-agent'] }, () => {
  test.skip(!holderRole, 'No test account is configured. See tests/env.template.');

  // Undo steps for this test, run newest first, whatever happened.
  const cleanups = [];
  test.afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()().catch(() => {});
    }
  });

  /**
   * The key holder's fixture, a nest of the primary's that the holder can
   * read, holding one document with a word nothing else has.
   */
  async function nestWithDocument({ primary_user, secondary_user, commonFunction }) {
    await primary_user.initialize();
    const owner = primary_user.readerModeApi;
    test.skip(!(await owner.canCreateNests()), 'This account may not create nests here.');
    const holder = secondaryRole ? secondary_user : primary_user;
    await holder.initialize();
    const free = await holder.apiKeysApi.freeSlots();
    test.skip(free < 1, `${holderRole.alias} has no free API key slot of 20. Revoke unused keys on that account.`);

    const nest = await owner.createNest(commonFunction.generateEntityName('po1811-mcp'), 'MCP over HTTP suite (safe to delete)');
    cleanups.push(() => owner.deleteCreatedNests());
    if (secondaryRole) await owner.addCollaborator(nest.id, secondaryRole.email, 'read');
    cleanups.push(() => owner.settleNotificationsFor(nest.id));
    const word = `quokka${Math.random().toString(36).slice(2, 8)}harbor`;
    const title = 'PO1811 agent search probe';
    const doc = await owner.createDocument(nest.id, { title, content: `# ${title}\n\nThe ${word} line an agent searches for.\n` });
    return { owner, holder, nest, doc, word, title };
  }

  /** An MCP client on the nest's endpoint, with the key alone. */
  async function connectAgent(nestId, apiKey) {
    const agent = new Client({ name: 'po1811-agent', version: '1.0.0' });
    const transport = new StreamableHTTPClientTransport(new URL(`/nests/${nestId}/mcp`, test.info().project.use.baseURL), {
      requestInit: { headers: { Authorization: `Bearer ${apiKey}` } },
    });
    await agent.connect(transport);
    cleanups.push(() => agent.close());
    return agent;
  }

  /** The text of a tool result, failing on a tool error. */
  async function callTool(agent, name, args) {
    const result = await agent.callTool({ name, arguments: args });
    const text = (result.content ?? []).map((c) => c.text ?? '').join('\n');
    expect(result.isError, `${name} answered an error: ${text}`).toBeFalsy();
    return text;
  }

  /** The status and JSON body the API answers to the key alone. */
  async function callRest(apiKey, urlPath, init = {}) {
    const res = await fetch(new URL(urlPath, test.info().project.use.baseURL), {
      ...init,
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    });
    return { status: res.status, body: await res.json() };
  }

  /** Skip where the ledger is switched off; fail when the run expects it, or when /health does not say. */
  async function requireLedger(api) {
    const { workflow_plane_enabled: on } = await api.health();
    expect(typeof on, '/health says whether the workflow plane is on').toBe('boolean');
    if (process.env.CN_EXPECT_CONTROL_ROOM === '1') expect(on, 'the server under test has the workflow plane on').toBe(true);
    test.skip(!on, 'The workflow plane (FEATURE_WORKFLOW_PLANE) is off on this server, so it has no ledger.');
  }

  test('CN-KEYS-010 EX-8 an agent with a new key lists tools and searches over MCP', { tag: ['@po-1811'] }, async ({ primary_user, secondary_user, commonFunction }) => {
    // Given a nest the person can read, with a document an agent will look for.
    const { owner, holder, nest, word, title } = await nestWithDocument({ primary_user, secondary_user, commonFunction });
    const name = `${token()} agent`;
    cleanups.push(() => holder.apiKeysApi.revokeKeysNamed(name));

    // When they make a key on the API keys page and connect an agent with it.
    const keys = holder.apiKeysPage;
    await keys.goto();
    const apiKey = await keys.generateKey(name);
    await keys.revealClose.click();
    await expect(keys.row(name)).toHaveCount(1, WRITE);
    const agent = await connectAgent(nest.id, apiKey);

    // Then the agent lists the tools.
    const { tools } = await agent.listTools();
    const names = tools.map((t) => t.name);
    for (const tool of ['context_search', 'context_get', 'context_list']) expect(names, `tools/list offers ${tool}`).toContain(tool);

    // And context_search finds the document.
    await expect
      .poll(async () => callTool(agent, 'context_search', { query: word }), { ...WRITE, message: `context_search for "${word}" finds "${title}"` })
      .toContain(title);

    // Stored: the nest's activity trace records the agent's search under the holder.
    await expect
      .poll(async () => {
        const { events } = await owner.expectOk('GET', `/nests/${nest.id}/trace?kind=mcp&limit=100`);
        return (events ?? [])
          .filter((e) => (e.user_email ?? e.userEmail ?? '').toLowerCase() === holderRole.email.toLowerCase())
          .map((e) => e.tool)
          .filter(Boolean);
      }, WRITE)
      .toContain('context_search');
  });

  test('CN-KEYS-011 EX-8 a malformed and an oversized MCP request get a 4xx and the app keeps working', { tag: ['@po-1811'] }, async ({ primary_user, secondary_user, commonFunction }) => {
    test.setTimeout(3 * 60_000);
    // Given an agent connected with the person's key.
    const { holder, nest, word, title } = await nestWithDocument({ primary_user, secondary_user, commonFunction });
    const name = `${token()} agent`;
    cleanups.push(() => holder.apiKeysApi.revokeKeysNamed(name));
    const { api_key: apiKey } = await holder.apiKeysApi.createKey(name);
    const agent = await connectAgent(nest.id, apiKey);
    const endpoint = new URL(`/nests/${nest.id}/mcp`, test.info().project.use.baseURL).href;
    const post = (body) =>
      fetch(endpoint, {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
        body,
      });

    // When a client sends a request that is not JSON.
    const malformed = await post('{"jsonrpc":"2.0","id":1,"method":"tools/list"');
    const malformedBody = await malformed.text();

    // Then it gets a 400 parse error.
    expect(malformed.status, `malformed JSON answered ${malformed.status}: ${malformedBody.slice(0, 200)}`).toBe(400);
    expect(JSON.parse(malformedBody).error?.code, 'the JSON-RPC parse error code').toBe(-32700);

    // When a client sends a request larger than the transport takes.
    const filler = 'x'.repeat(OVERSIZED_BYTES);
    const oversized = await post(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'context_search', arguments: { query: filler } } }));
    const oversizedBody = await oversized.text();

    // Then it gets a 413.
    expect(oversized.status, `the ${OVERSIZED_BYTES}-byte request answered ${oversized.status}: ${oversizedBody.slice(0, 200)}`).toBe(413);

    // And the agent's next call works.
    await expect
      .poll(async () => callTool(agent, 'context_search', { query: word }), { ...WRITE, message: `context_search for "${word}" after the bad requests` })
      .toContain(title);

    // And the app keeps working: the key is still listed on the API keys page and still opens the nest.
    const keys = holder.apiKeysPage;
    await keys.goto();
    await expect(keys.row(name)).toHaveCount(1, WRITE);
    expect(await holder.apiKeysApi.statusWithKey(apiKey, `/nests/${nest.id}`)).toBe(200);
  });

  test('CN-KEYS-012 EX-12 the ledger takes a time without seconds as the :00 time and still refuses one with no zone', { tag: ['@po-1811'] }, async ({ primary_user, secondary_user, commonFunction }) => {
    // Given a key scoped to the nest: over REST that is what lets a viewer read the ledger.
    const { owner, holder, nest } = await nestWithDocument({ primary_user, secondary_user, commonFunction });
    await requireLedger(owner);
    const name = `${token()} agent`;
    cleanups.push(() => holder.apiKeysApi.revokeKeysNamed(name));
    const { api_key: apiKey } = await holder.apiKeysApi.createKey(name, nest.id);
    const agent = await connectAgent(nest.id, apiKey);
    const ledger = (query) => callRest(apiKey, `/nests/${nest.id}/ledger?${new URLSearchParams(query)}`);

    // When the same hour is asked for with :00 seconds, and as hh:mm with Z and with an offset.
    const sameHour = [
      { from: '2026-12-18T10:00:00Z', to: '2026-12-18T11:00:00Z' },
      { from: '2026-12-18T10:00Z', to: '2026-12-18T11:00Z' },
      { from: '2026-12-18T15:30+05:30', to: '2026-12-18T16:30+05:30' },
    ];
    for (const query of sameHour) {
      const rest = await ledger(query);
      const mcp = JSON.parse(await callTool(agent, 'context_agent_ledger', query));

      // Then REST and MCP both answer for that hour.
      const range = { from: '2026-12-18T10:00:00.000Z', to: '2026-12-18T11:00:00.000Z' };
      expect(rest.status, `REST from=${query.from}: ${JSON.stringify(rest.body).slice(0, 200)}`).toBe(200);
      expect(rest.body.range, `REST from=${query.from}`).toEqual(range);
      expect(mcp.range, `MCP from=${query.from}`).toEqual(range);
    }

    // When the time has no zone.
    const noZone = { from: '2026-12-18T10:00' };
    const refused = await ledger(noZone);
    const toolRefused = await agent.callTool({ name: 'context_agent_ledger', arguments: noZone });

    // Then REST answers 422 naming the field, and the tool answers an error with the same message.
    const message = 'from: Invalid ISO datetime';
    expect(refused.status, 'REST status for a time with no zone').toBe(422);
    expect(refused.body).toMatchObject({ code: 'invalid_field', field: 'from', error: message });
    expect(toolRefused.isError, 'the tool refuses a time with no zone').toBe(true);
    expect(toolRefused.content[0].text).toContain(message);
  });

  test('CN-KEYS-013 EX-9 invalid input to a REST route and to an MCP tool gets the same error as before the upgrade', { tag: ['@po-1811'] }, async ({ primary_user, secondary_user, commonFunction }) => {
    // Given an agent connected with the person's key.
    const { holder, nest, word, title } = await nestWithDocument({ primary_user, secondary_user, commonFunction });
    const name = `${token()} agent`;
    cleanups.push(() => holder.apiKeysApi.revokeKeysNamed(name));
    const { api_key: apiKey } = await holder.apiKeysApi.createKey(name);
    const agent = await connectAgent(nest.id, apiKey);

    // When a REST body has a number where a nest id goes (dry_run: nothing could be saved).
    const body = { nest_id: 7, library_nest_id: nest.id, template_id: 'po1811-probe', title: 'PO1811 probe', dry_run: true };
    const rest = await callRest(apiKey, '/templates/save', { method: 'POST', body: JSON.stringify(body) });

    // Then it gets a 400 whose body is the message alone, naming the field.
    expect(rest).toEqual({ status: 400, body: { error: 'nest_id: Invalid input: expected string, received number' } });

    // When a tool is called with a number for its query.
    const tool = await agent.callTool({ name: 'context_search', arguments: { query: 42 } });

    // Then it gets a tool error with the invalid-params code, naming the argument.
    expect(tool.isError, 'the tool refuses a number for its query').toBe(true);
    expect(tool.content).toEqual([
      { type: 'text', text: 'MCP error -32602: Input validation error: Invalid arguments for tool context_search: Invalid input: expected string, received number at query' },
    ]);

    // And the agent's next valid call works.
    await expect
      .poll(async () => callTool(agent, 'context_search', { query: word }), { ...WRITE, message: `context_search for "${word}" after the invalid input` })
      .toContain(title);
  });
});
