/**
 * A message that arrives in the open conversation is read (PO-2137)
 *
 * Page under test: the nest chat page, route /nest/<id>/chat (ui/src/components/chat/useChannels.ts).
 * The page is told of a new message by the event stream and shows it at once. It marked the message as read only when it
 * re-read the channel list, once a minute while the stream is up, so whoever left sooner had it counted as unread
 * everywhere: the rail, My Work, another device.
 *
 * primary_user is Priya (owns the nest, has the chat open), secondary_user is Dana (a writer, posts over REST).
 */

import { test, expect } from '../../src/lib/base_test.js';
import { samples } from '../../src/lib/roles.js';

const primaryRole = samples.primary_user ?? null;
const secondaryRole = samples.secondary_user ?? null;

test.describe('Chat: read on screen', { tag: ['@regression', '@area-agent-team-stream-and-chat'] }, () => {
  test.skip(!primaryRole || !secondaryRole, 'primary_user and secondary_user must be configured. See tests/env.template.');

  let seeded = null;
  let skipReason = null;

  test.beforeAll(async ({ primary_user, secondary_user, commonFunction }) => {
    test.setTimeout(180_000);
    await primary_user.initialize();
    await secondary_user.initialize();
    const api = primary_user.chatApi;
    const nest = await api.createNest(commonFunction.generateEntityName('chat-read'), 'Chat read on screen suite (safe to delete)');
    seeded = { api, nestId: nest.id };
    if (!(await api.chatOn(nest.id))) {
      if (process.env.CN_EXPECT_TEAM_CHAT === '1') throw new Error('Team chat is off on the server under test (TEAM_CHAT_ENABLED).');
      skipReason = 'Team chat is off on the server under test (TEAM_CHAT_ENABLED).';
      return;
    }
    const share = await api.grant(nest.id, secondaryRole.email, 'write');
    if (share.status === 402) {
      skipReason = 'No free Editor seat on this server.';
      return;
    }
    expect(share.ok, `share: HTTP ${share.status}`).toBe(true);
    await api.ensureChannel(nest.id, 'general');
    await api.ensureChannel(nest.id, 'launch');
    seeded.first = (await api.post(nest.id, 'general', 'Is the room booked?')).id;
    const dana = secondary_user.chatApi;
    seeded.dm = await dana.conversation(nest.id, [primaryRole.email]);
    await dana.postIn(nest.id, seeded.dm, 'Coffee later?');
  });

  test.afterAll(async () => {
    await seeded?.api.deleteCreatedNests().catch(() => {});
  });

  test.beforeEach(() => {
    test.skip(!!skipReason, skipReason ?? '');
  });

  /** What the server counts as unread for Priya in one container. Not from /me/chat/unread, which takes 60 reads a minute from everyone who shares the account. */
  const unread = async (priya, id) => {
    const what = id.startsWith('nodes/conversations/') ? 'conversations' : 'channels';
    return (await priya.chatApi.expectOk('GET', `/nests/${seeded.nestId}/${what}`))[what].find((c) => c.id === id).unread;
  };

  // Shorter than the minute between two reads of the list.
  const SOON = { timeout: 10_000 };

  test('CN-CHREAD-001 a message that arrives in the open channel is read, also a second one', { tag: ['@po-2137'] }, async ({ primary_user, secondary_user }) => {
    await primary_user.initialize();
    await secondary_user.initialize();
    const chat = primary_user.chatPage;
    await chat.openChannel(seeded.nestId, 'general');
    await expect(chat.post(seeded.first)).toBeVisible();
    for (const body of ['Yes, from nine.', 'And the badges are here.']) {
      const { id } = await secondary_user.chatApi.post(seeded.nestId, 'general', body);
      await expect(chat.post(id)).toBeVisible();
      await expect.poll(() => unread(primary_user, 'nodes/channels/general'), SOON).toBe(0);
    }
  });

  test('CN-CHREAD-002 the same in an open direct message', { tag: ['@po-2137'] }, async ({ primary_user, secondary_user }) => {
    await primary_user.initialize();
    await secondary_user.initialize();
    const chat = primary_user.chatPage;
    await chat.openConversation(seeded.nestId, seeded.dm);
    await expect.poll(() => unread(primary_user, seeded.dm), SOON).toBe(0);
    const { id } = await secondary_user.chatApi.postIn(seeded.nestId, seeded.dm, 'At three?');
    await expect(chat.post(id)).toBeVisible();
    await expect.poll(() => unread(primary_user, seeded.dm), SOON).toBe(0);
  });

  test('CN-CHREAD-003 a message in a channel that is not open stays unread', { tag: ['@po-2137'] }, async ({ primary_user, secondary_user }) => {
    await primary_user.initialize();
    await secondary_user.initialize();
    const chat = primary_user.chatPage;
    await chat.openChannel(seeded.nestId, 'general');
    await expect(chat.post(seeded.first)).toBeVisible();
    // a new channel may begin with a message of the nest's agent
    const before = await unread(primary_user, 'nodes/channels/launch');
    await secondary_user.chatApi.post(seeded.nestId, 'launch', 'The date moved.');
    await primary_user.page.waitForTimeout(3_000);
    expect(await unread(primary_user, 'nodes/channels/launch')).toBe(before + 1);
  });
});
