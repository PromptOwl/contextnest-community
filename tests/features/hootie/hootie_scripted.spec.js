/**
 * Hootie on Home, with the scripted model — CN-HOOTIE-001 … CN-HOOTIE-004
 *
 * Page under test: Home's Hootie (ui/src/pages/app/chat/page.tsx with
 * ui/src/components/HootiePanel.tsx and its Confirm card,
 * ui/src/components/HootieCard.tsx), over POST /hootie/chat and
 * POST /hootie/confirm (src/hootie/routes.ts, confirm-routes.ts).
 *
 * The model is the e2e server's scripted model (src/hootie/scripted-model.ts,
 * on with HOOTIE_SCRIPTED_MODEL=true in tests/e2e-server/lib.mjs). The admin
 * stores a message's turns with POST /hootie/script; when someone asks that
 * message, its tool calls run through the real tool loop, access checks,
 * Confirm card and citations. Only the model's words are scripted. A round
 * that says {{tool_results}} repeats, on screen, everything the tools handed
 * the model, so anything that leaked would show.
 *
 * Cast: primary_user owns two nests, "Fernhill" (holds a secret) and
 * "Juniper" (holds "Renewal notice"); secondary_user reads Juniper only, or
 * edits it where a case says so. Each message carries the run's nonce, so
 * scripts never collide. Skips when the server has no scripted model (404).
 *
 *   CN-HOOTIE-001 (PO-1643 H-A1, H-A2; denied) a person who reads one of two
 *                 nests gets an answer from that nest only; the owner, asking
 *                 the same, sees both (the control)
 *   CN-HOOTIE-002 (PO-1644 H-B1, H-B4, H-B9) an edit waits for its Confirm
 *                 card: Cancel changes nothing; Confirm makes the change
 *   CN-HOOTIE-003 (PO-1644 H-B8, EX-35; denied) a person made a Viewer after
 *                 the card was drawn: Confirm is refused, nothing changes;
 *                 asked again, nothing is proposed
 *   CN-HOOTIE-004 (#773 W-1) a pin card uses the pin menu's words
 *   CN-HOOTIE-005 (#776 walk 2 B-1) a channel thread holding a Hootie answer
 *                 with "What shaped this answer" opens: the thread, the
 *                 shaped panel and the asker's Confirm card, no error page
 */

import { test, expect } from '../../src/lib/base_test.js';
import { samples } from '../../src/lib/roles.js';

const primaryRole = samples.primary_user ?? null;
const secondaryRole = samples.secondary_user ?? null;
const SLOW = { timeout: 30_000 };

test.describe('Hootie on Home (scripted model)', { tag: ['@regression', '@area-hootie-nest-agent'] }, () => {
  test.skip(!primaryRole, 'primary_user is not configured. See tests/env.template.');

  const cleanups = [];
  test.afterEach(async () => {
    while (cleanups.length) await cleanups.pop()().catch(() => {});
  });

  /** The owner, two nests and the run's nonce. Skips without the scripted model. */
  async function arrange(primary, commonFunction) {
    await primary.initialize();
    const api = primary.readerModeApi;
    const probe = await api.request('POST', '/hootie/script', { message: 'probe', rounds: [] });
    test.skip(probe.status === 404, 'This server has no scripted model (HOOTIE_SCRIPTED_MODEL).');
    expect(probe.ok, `POST /hootie/script: HTTP ${probe.status}`).toBe(true);
    const nonce = commonFunction.generateEntityName('h').replace(/\W/g, '').slice(-10);
    const fernhill = await api.createNest(commonFunction.generateEntityName('Fernhill'), 'Hootie suite (safe to delete)');
    const juniper = await api.createNest(commonFunction.generateEntityName('Juniper'), 'Hootie suite (safe to delete)');
    cleanups.push(() => api.deleteCreatedNests());
    const secret = await api.createDoc(fernhill.id, { title: `Fernhill Pricing ${nonce}`, content: `# Pricing\n\n${nonce} FERNSECRET floor is 12%.\n` });
    const notice = await api.createDoc(juniper.id, { title: `Renewal notice ${nonce}`, content: `# Renewal notice\n\nNotice is due 60 days before the term ends. JUNIPERFACT${nonce}\n` });
    /** Store a message's turns. */
    const script = async (message, rounds) => expect((await api.request('POST', '/hootie/script', { message, rounds })).ok).toBe(true);
    const body = async (nestId, nodeId) => JSON.stringify((await api.request('GET', `/nests/${nestId}/nodes/${nodeId}`)).data);
    return { api, nonce, fernhill, juniper, secret, notice, script, body };
  }

  /** Share Juniper with secondary_user at `permission`; skips on a full plan. */
  async function shareJuniper(world, secondary, permission) {
    test.skip(!secondaryRole, 'secondary_user is not configured. See tests/env.template.');
    const res = await world.api.grant(world.juniper.id, secondaryRole.email, permission);
    test.skip(res.status === 402, `No free ${permission} seat on this server.`);
    expect(res.ok, `share: HTTP ${res.status}`).toBe(true);
    await secondary.initialize();
    await secondary.readerModeApi.settleInvitesFor(world.juniper.id).catch(() => {});
    cleanups.push(() => secondary.readerModeApi.settleNotificationsFor(world.juniper.id));
  }

  /** Home's Hootie, asked `message`; returns the panel. */
  async function ask(role, message) {
    const page = role.page;
    await page.setViewportSize({ width: 1440, height: 900 });
    if (!(await page.getByTestId('hootie-input').isVisible().catch(() => false))) {
      await page.goto('/');
      await page.getByTestId('one-chat-hootie').click(SLOW);
    }
    const input = page.getByTestId('hootie-input');
    await expect(input).toBeVisible(SLOW);
    await input.fill(message);
    await input.press('Enter');
    const reply = page.getByTestId('hootie-assistant').last();
    // The answer is in once its card or its last words are drawn.
    await expect(reply).not.toBeEmpty(SLOW);
    return { page, reply };
  }

  test('CN-HOOTIE-001 (H-A1, H-A2): a person who reads one of two nests gets nothing from the other', async ({ primary_user, secondary_user, commonFunction }) => {
    const w = await arrange(primary_user, commonFunction);
    await shareJuniper(w, secondary_user, 'read');
    const message = `What do we know about renewals and pricing? ${w.nonce}`;
    await w.script(message, [
      {
        calls: [
          // The nonce is in both nests' documents; only Juniper's may come back.
          { name: 'context_search', input: { query: w.nonce } },
          { name: 'context_list', input: { nest: w.fernhill.id } },
        ],
      },
      { text: `From [[${w.notice.title}]]. I was shown: {{tool_results}}` },
    ]);

    // Dana (secondary): Juniper only.
    const { page, reply } = await ask(secondary_user, message);
    await expect(reply).toContainText('I was shown:', SLOW);
    await expect(reply.getByTestId('hootie-citation').filter({ hasText: w.notice.title })).toBeVisible();
    const seen = await page.getByTestId('hootie-panel').innerText();
    expect(seen).not.toContain('FERNSECRET');
    expect(seen).not.toContain(`Fernhill Pricing ${w.nonce}`);
    expect(seen).not.toContain(w.fernhill.name);

    // The control: the owner, asking the same, is shown Fernhill's document.
    const owner = await ask(primary_user, message);
    await expect(owner.reply).toContainText(`Fernhill Pricing ${w.nonce}`, SLOW);
  });

  test('CN-HOOTIE-002 (H-B1, H-B4, H-B9): an edit waits for Confirm; Cancel changes nothing, Confirm makes it', async ({ primary_user, commonFunction }) => {
    const w = await arrange(primary_user, commonFunction);
    const line = `Send it by email too ${w.nonce}.`;
    const message = `Add the email rule to the renewal notice ${w.nonce}`;
    await w.script(message, [{ calls: [{ name: 'context_update', input: { nest: w.juniper.id, id: w.notice.id, append: line } }] }, { text: 'Proposed; confirm it on the card.' }]);

    const first = await ask(primary_user, message);
    const card = first.reply.getByTestId('hootie-card-confirm');
    await expect(card).toBeVisible(SLOW);
    await expect(card.getByTestId('hootie-confirm-action')).toContainText(w.juniper.name);
    expect(await w.body(w.juniper.id, w.notice.id)).not.toContain(line);
    await card.getByTestId('hootie-confirm-cancel').click();
    await expect(card).toContainText('Cancelled. Nothing changed.');
    expect(await w.body(w.juniper.id, w.notice.id)).not.toContain(line);

    const second = await ask(primary_user, message);
    const card2 = second.reply.getByTestId('hootie-card-confirm');
    await card2.getByTestId('hootie-confirm').click();
    await expect(card2.getByTestId('hootie-confirm-action')).toContainText('Done', SLOW);
    await expect.poll(() => w.body(w.juniper.id, w.notice.id), SLOW).toContain(line);
  });

  test('CN-HOOTIE-003 (H-B8, EX-35): made a Viewer after the card was drawn, Confirm is refused; asked again, nothing is proposed', async ({ primary_user, secondary_user, commonFunction }) => {
    const w = await arrange(primary_user, commonFunction);
    await shareJuniper(w, secondary_user, 'write');
    const line = `Editor line ${w.nonce}.`;
    const message = `Append my line to the renewal notice ${w.nonce}`;
    await w.script(message, [{ calls: [{ name: 'context_update', input: { nest: w.juniper.id, id: w.notice.id, append: line } }] }, { text: 'Proposed. Tool said: {{tool_results}}' }]);

    const { reply } = await ask(secondary_user, message);
    const card = reply.getByTestId('hootie-card-confirm');
    await expect(card).toBeVisible(SLOW);
    // The owner makes them a Viewer before they press Confirm.
    const demoted = await w.api.setPermission(w.juniper.id, secondaryRole.email, 'read');
    expect(demoted.ok, `demote: HTTP ${demoted.status}`).toBe(true);
    await card.getByTestId('hootie-confirm').click();
    await expect(card.getByTestId('hootie-confirm-action')).toContainText('Not done', SLOW);
    expect(await w.body(w.juniper.id, w.notice.id)).not.toContain(line);

    // As a Viewer, the same request proposes nothing: no card, and Hootie is told why.
    const again = await ask(secondary_user, message);
    await expect(again.reply).toContainText('Tool said:', SLOW);
    await expect(again.reply).toContainText(/read-only/i);
    await expect(again.reply.getByTestId('hootie-card-confirm')).toHaveCount(0);
    expect(await w.body(w.juniper.id, w.notice.id)).not.toContain(line);
  });

  test('CN-HOOTIE-004 (W-1): a pin card says "Pin to my Home" and "Pin for everyone", the pin menu words', async ({ primary_user, commonFunction }) => {
    const w = await arrange(primary_user, commonFunction);
    const message = `Pin the renewal notice ${w.nonce}`;
    await w.script(message, [
      {
        calls: [
          { name: 'call_tool', input: { tool: 'context_app_pin', arguments: { nest: w.juniper.id, node: w.notice.id, target: 'home' } } },
          { name: 'call_tool', input: { tool: 'context_app_pin', arguments: { nest: w.juniper.id, node: w.notice.id, target: 'nest' } } },
        ],
      },
      { text: 'Two pins to confirm. Tool said: {{tool_results}}' },
    ]);
    const { reply } = await ask(primary_user, message);
    const card = reply.getByTestId('hootie-card-confirm');
    await expect(card).toBeVisible(SLOW);
    const titles = await card.getByTestId('hootie-confirm-action').allInnerTexts();
    expect(titles.some((t) => t.startsWith('Pin to my Home'))).toBe(true);
    expect(titles.some((t) => t.startsWith('Pin for everyone'))).toBe(true);
    expect(titles.join(' ')).not.toMatch(/whole team|your Home/);
    await card.getByTestId('hootie-confirm-cancel').click();
  });

  test('CN-HOOTIE-005 (B-1): a channel thread with a Hootie answer opens, with What shaped this answer and the Confirm card', async ({ primary_user, commonFunction }) => {
    const w = await arrange(primary_user, commonFunction);
    const line = `Send it by post too ${w.nonce}.`;
    const question = `add the post rule to the renewal notice ${w.nonce}`;
    // In a channel the model is asked the message without its @names.
    await w.script(question, [{ calls: [{ name: 'context_update', input: { nest: w.juniper.id, id: w.notice.id, append: line } }] }, { text: 'Proposed; confirm it on the card.' }]);
    const made = await w.api.request('POST', `/nests/${w.juniper.id}/channels`, { name: 'general', purpose: 'Team talk' });
    expect(made.ok || made.status === 409, `channel: HTTP ${made.status}`).toBe(true);
    const posted = await w.api.request('POST', `/nests/${w.juniper.id}/nodes/${encodeURIComponent('nodes/channels/general')}/annotations`, { body: `@hootie ${question}` });
    expect(posted.ok, `post: HTTP ${posted.status}`).toBe(true);
    const tid = posted.data?.thread?.id;
    expect(tid).toBeTruthy();
    // Hootie answers in the thread: an answer with its shaped record and an open card.
    await expect
      .poll(async () => {
        const v = await w.api.request('GET', `/nests/${w.juniper.id}/channels/general?thread=${tid}`);
        const msgs = [v.data?.thread?.post, ...(v.data?.thread?.replies ?? [])].filter(Boolean);
        return msgs.some((m) => m.shaped && m.confirm?.card);
      }, { timeout: 45_000 })
      .toBe(true);

    const page = primary_user.page;
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/nest/${w.juniper.id}/chat?channel=general&thread=${tid}`);
    const card = page.getByTestId('hootie-card-confirm');
    await expect(card).toBeVisible(SLOW);
    await expect(page.getByText('Something broke while rendering this page')).toHaveCount(0);
    await expect(page.getByTestId('hootie-shaped').first()).toBeVisible();
    await page.getByTestId('hootie-shaped-toggle').first().click();
    await expect(page.getByTestId('hootie-shaped-panel').first()).toBeVisible();
    await expect(card.getByTestId('hootie-confirm-action')).toContainText(w.juniper.name);
    await card.getByTestId('hootie-confirm-cancel').click();
    await expect(card).toContainText('Cancelled. Nothing changed.');
  });
});
