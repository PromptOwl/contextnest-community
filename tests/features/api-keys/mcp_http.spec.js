/**
 * MCP over HTTP with an API key (PO-1811) — CN-KEYS-010, CN-KEYS-011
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
});
