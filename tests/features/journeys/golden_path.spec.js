/**
 * Golden path: the whole app, end to end — CN-JRNY-001
 *
 * One story through every persona the product definition names (the
 * Engineering Ops journey pages), on one server, with nothing stubbed:
 *
 *   nest owner      creates a nest on All nests, writes the first document,
 *                   turns review on and invites a member as an editor
 *   invited member  finds the nest in All nests (no Accept step) and connects an agent
 *                   with an API key
 *   agent           reads the approved document over MCP, proposes an edit and
 *                   submits it for review — and keeps reading the approved
 *                   version until a person decides
 *   reviewer        publishes (approves) the change from My Work
 *   agent           now reads the approved change
 *   public reader   opens the document's public link without an account and
 *                   sees the approved text, not who wrote it
 *   server admin    sees the agent's MCP calls in the nest's activity trace
 *
 * It is the simulation the local regression run always includes (@smoke), and
 * the "journey e2e" of product-factory-standard §4.2 for every journey: a
 * change that breaks any hand-off between personas breaks this spec.
 *
 * Conventions
 * -----------
 * - primary_user is the owner, reviewer and server admin; secondary_user is
 *   the invited member, and the agent acts with the member's key, so the
 *   owner is never reviewing their own change (self-approve is off).
 * - The UI is driven where a person acts (All nests, My Work, the public
 *   page); the agent speaks MCP through @modelcontextprotocol/sdk exactly as a
 *   connected client does; preconditions that are not under test (the
 *   document, the review setting, the share, the key, the link) go through
 *   REST.
 * - The nest is an AUTO_ name in the entity registry and is deleted after the
 *   test; the key is revoked and both inboxes are settled for this nest only.
 */

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { test, expect } from '../../src/lib/base_test.js';
import { samples } from '../../src/lib/roles.js';
import { registerEntity } from '../../src/lib/entity_registry.js';

const ownerRole = samples.primary_user ?? null;
const memberRole = samples.secondary_user ?? null;

/** A write can take seconds to land on a shared server. */
const WRITE = { timeout: 60_000 };

/** The text of an MCP tool result, failing the step on a tool error. */
async function callTool(agent, name, args) {
  const result = await agent.callTool({ name, arguments: args });
  const text = (result.content ?? []).map((c) => c.text ?? '').join('\n');
  expect(result.isError, `${name} answered an error: ${text}`).toBeFalsy();
  return text;
}

test.describe('Golden path', { tag: ['@regression', '@area-keys-connect-and-headless', '@area-nest-home-and-information-architecture', '@area-public-links-and-reader', '@area-retrieval-visibility', '@area-review-and-approval', '@area-sharing-visibility-and-access', '@journey-agent', '@journey-invited-member', '@journey-nest-owner', '@journey-reviewer', '@journey-server-admin'] }, () => {
  test.skip(!ownerRole || !memberRole, 'primary_user and secondary_user are both needed. See tests/env.template.');

  // Undo steps for this test, run newest first, whatever happened.
  const cleanups = [];
  test.afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()().catch(() => {});
    }
  });

  test('CN-JRNY-001: a nest goes from its first document to an agent change a person approved, served to agents and to the public @smoke', async ({
    primary_user,
    secondary_user,
    commonFunction,
    browser,
  }) => {
    test.setTimeout(5 * 60_000);

    await primary_user.initialize();
    const owner = primary_user.readerModeApi;
    test.skip(!(await owner.canCreateNests()), 'This account may not create nests here.');

    const nestName = commonFunction.generateEntityName('golden-path');
    const run = Date.now().toString(36);
    const docTitle = `Release checklist ${run}`;
    const approvedLine = 'Tag the build and write the release notes.';
    const proposedLine = `Run the smoke suite before tagging (${run}).`;
    let nest;
    let doc;
    let agent;

    await test.step('nest owner: creates a nest from All nests', async () => {
      const nests = primary_user.nestsPage;
      await nests.goto();
      await nests.createNest(nestName, 'Golden path simulation (safe to delete)');
      // Where the nest's agents run (PO-1411). Its choices are the dashboard
      // suite's to check; here the owner moves on.
      await nests.harnessSkip.click({ timeout: 15_000 }).catch(() => {});
      await expect(primary_user.page).toHaveURL(/\/nest\/[^/]+/, WRITE);

      nest = (await owner.listNests()).find((n) => n.name === nestName);
      expect(nest, `nest "${nestName}" exists on the server`).toBeTruthy();
      registerEntity('nests', { id: nest.id, name: nest.name });
      owner.nestIds.add(nest.id);
      cleanups.push(() => owner.deleteCreatedNests());
      expect(primary_user.page.url()).toContain(nest.id);
    });

    await test.step('nest owner: writes the first document, then turns review on and invites a member', async () => {
      doc = await owner.createDocument(nest.id, {
        title: docTitle,
        content: `# ${docTitle}\n\n1. ${approvedLine}\n`,
      });
      await owner.governNest(nest.id);
      await owner.addCollaborator(nest.id, memberRole.email, 'write');
      cleanups.push(() => owner.settleNotificationsFor(nest.id));
    });

    await test.step('invited member: finds the nest in All nests at once, with no Accept step', async () => {
      await secondary_user.initialize();
      const member = secondary_user.readerModeApi;
      cleanups.push(() => member.settleNotificationsFor(nest.id));
      const nests = secondary_user.nestsPage;
      // Being added is membership (PO-1853 EX-12); on a loaded server the list can lag.
      await expect(async () => {
        await nests.goto();
        await expect(nests.nestCard(nestName)).toBeVisible({ timeout: 10_000 });
      }).toPass({ timeout: 60_000, intervals: [1_000, 3_000, 5_000] });
    });

    await test.step('invited member: connects an agent with an API key', async () => {
      const member = secondary_user.readerModeApi;
      const key = await member.createApiKey(`${nestName} agent`);
      cleanups.push(() => member.revokeApiKey(key.id));

      agent = new Client({ name: 'golden-path-agent', version: '1.0.0' });
      const transport = new StreamableHTTPClientTransport(new URL(`/nests/${nest.id}/mcp`, process.env.BASE_URL), {
        requestInit: { headers: { Authorization: `Bearer ${key.apiKey}` } },
      });
      await agent.connect(transport);
      cleanups.push(() => agent.close());

      const { tools } = await agent.listTools();
      const names = tools.map((t) => t.name);
      for (const tool of ['context_get', 'context_update', 'context_submit_review']) expect(names).toContain(tool);
    });

    await test.step('agent: reads the approved document over MCP', async () => {
      const text = await callTool(agent, 'context_get', { title: docTitle });
      expect(text).toContain(approvedLine);
    });

    await test.step('agent: proposes an edit and submits it for review', async () => {
      await callTool(agent, 'context_update', {
        title: docTitle,
        content: `# ${docTitle}\n\n1. ${proposedLine}\n2. ${approvedLine}\n`,
      });
      await callTool(agent, 'context_submit_review', { title: docTitle, note: 'Adds the smoke run before tagging.' });
      await expect
        .poll(async () => (await owner.latestReview(nest.id, doc.id))?.status ?? null, WRITE)
        .toBe('pending');
    });

    await test.step('agent: keeps reading the approved version while the change waits for a person', async () => {
      const text = await callTool(agent, 'context_get', { title: docTitle });
      expect(text).toContain(approvedLine);
      expect(text).not.toContain(proposedLine);
    });

    await test.step('reviewer: publishes the change from My Work', async () => {
      const myWork = primary_user.myWorkPage;
      await expect(async () => {
        await myWork.goto();
        await expect(myWork.workRow(docTitle)).toBeVisible({ timeout: 10_000 });
      }).toPass({ timeout: 60_000, intervals: [1_000, 3_000, 5_000] });

      // Since #769 every review screen says Publish, never Approve. The row's
      // Publish confirms this one row through the batch route; the review is
      // approved.
      await myWork.rowApprove(docTitle).click();
      const confirm = myWork.reasonDialog('Publish 1 document?');
      await expect(confirm).toBeVisible();
      await myWork.reasonConfirm.click();
      await expect(myWork.toast('1 document published')).toBeVisible(WRITE);
      await expect(myWork.workRow(docTitle)).toHaveCount(0);

      await expect
        .poll(async () => (await owner.latestReview(nest.id, doc.id))?.status ?? null, WRITE)
        .toBe('approved');
      const verdict = await owner.latestReview(nest.id, doc.id);
      expect(verdict.resolvedBy).toBe(ownerRole.email);
    });

    await test.step('agent: now reads the approved change', async () => {
      await expect
        .poll(async () => callTool(agent, 'context_get', { title: docTitle }), WRITE)
        .toContain(proposedLine);
    });

    await test.step('public reader: opens the public link without an account and reads the approved text', async () => {
      const { link } = await owner.expectOk('POST', `/nests/${nest.id}/publications`, { node_id: doc.id });
      expect(link).toMatch(/\/p\/[^/]+$/);

      const context = await browser.newContext();
      cleanups.push(() => context.close());
      const stranger = await context.newPage();
      await stranger.goto(link);
      await expect(stranger.getByText(proposedLine)).toBeVisible(WRITE);
      const html = await stranger.content();
      expect(html).not.toContain(memberRole.email);
      expect(html).not.toContain(ownerRole.email);
    });

    await test.step("server admin: sees the agent's MCP calls in the nest's activity trace", async () => {
      await expect
        .poll(async () => {
          const { events } = await owner.expectOk('GET', `/nests/${nest.id}/trace?kind=mcp&limit=100`);
          return (events ?? [])
            .filter((e) => (e.user_email ?? e.userEmail ?? '').toLowerCase() === memberRole.email.toLowerCase())
            .map((e) => e.tool)
            .filter(Boolean);
        }, WRITE)
        .toEqual(expect.arrayContaining(['context_get', 'context_update', 'context_submit_review']));
    });
  });
});
