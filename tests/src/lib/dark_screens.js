/**
 * The screens of the web app, for the dark theme's sweep: what they are
 * called, how to get to each, and the two nests they show.
 *
 * The nests are arranged over REST once per worker: Fernhill, with a document
 * in every state, a table, an artifact, tasks in every stage and a talk; and
 * Juniper, which is empty. What a fresh server cannot hold (an agent's
 * suggestion, a month of agent work, a memory digest) is answered in the
 * browser, with the other suites' own stand-ins.
 *
 * To add a screen, add a row to the group it belongs to. `ready` is what a
 * person waits for; `act` is what they do to get to the dialog or menu.
 */

import { samples } from './roles.js';
import { stubSurfaces, stubSurfacesOn } from './control_room_stubs.js';
import { stubDashboard } from './control_room_dashboard_stubs.js';
import { expect } from '@playwright/test';
import { stubHealth } from './sidebar_rail_stubs.js';
import { stubKeys } from './api_keys_stubs.js';
import { stubTrace, traceRow } from './activity_trace_stubs.js';
import { stubMessageLog, messageRow } from './message_log_stubs.js';
import { stubMemory } from './memory_stubs.js';

const LOAD = { timeout: 20_000 };

/** A page with no colors of its own: black words on whatever is behind it. */
export const PLAIN_ARTIFACT = '<!doctype html><html><head><title>Floor plan</title></head><body style="font:20px sans-serif"><h1>Floor plan</h1><p>Two rooms and a yard.</p></body></html>';

const RICH = `# Launch plan

The plan for the **spring launch**, with a [map](https://example.com/map), \`inline code\`, a link to [[Runbook]] and one to [[Nowhere yet]].

## What we do

- Book the venue
- Send the _invitations_

1. Open the doors
2. Start the talk

- [ ] Order the banners
- [x] Brief the support team

> Doors open at nine.

| Day | Who | State |
| --- | --- | --- |
| Monday | Ada | Ready |
| Tuesday | Grace | Waiting |

\`\`\`js
// Count the chairs
const chairs = rooms.map((r) => r.seats).reduce((a, b) => a + b, 0);
console.log("chairs", chairs, true, null, /ok/);
\`\`\`

---

### Later

Ask @${samples.secondary_user?.email ?? 'someone@example.com'} about the music.
`;

const day = (n) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
export const docUrl = (nestId, nodeId) => `/nest/${nestId}?doc=${encodeURIComponent(nodeId)}`;

/** Create the two nests as primary_user. @returns the world the screens open. */
export async function arrangeWorld(primary, secondary, commonFunction) {
  await primary.initialize();
  await secondary.initialize();
  const api = primary.chatApi;
  const theirs = secondary.chatApi;
  const other = samples.secondary_user.email;
  const [fernhill, juniper] = await Promise.all(['fernhill', 'juniper'].map((n) => api.createNest(commonFunction.generateEntityName(n), 'Dark theme suite (safe to delete)')));
  const at = `/nests/${fernhill.id}`;
  const w = { api, theirs, fernhill, juniper, docs: {} };
  await api.expectOk('PATCH', `${at}/settings`, {
    task_rules: { exclusive_namespaces: ['stage'], default_stage_tag: 'stage:todo', stage_order: ['todo', 'doing', 'review', 'done'], ticket_numbering: true, ticket_prefix: 'FH' },
  });
  const share = await api.grant(fernhill.id, other, 'write');
  if (!share.ok) throw new Error(`share: HTTP ${share.status}`);

  // Documents, one in each state.
  const make = async (key, doc) => (w.docs[key] = await api.createDoc(fernhill.id, doc));
  await make('runbook', { title: 'Runbook', folder: 'guides', tags: ['howto'] });
  await make('plan', { title: 'Launch plan', folder: 'plans', tags: ['launch', 'spring'], content: RICH });
  await make('table', { title: 'Price list', type: 'table', content: 'sku:key,name,price:number,updated:date\nA-1,Chair,12,2026-01-04\nA-2,Table,80,2026-02-01\nA-3,Lamp,,2026-03-09\n' });
  await make('artifact', { title: 'Floor plan', type: 'artifact', content: PLAIN_ARTIFACT });
  await api.governNest(fernhill.id);
  await make('draft', { title: 'Press note', folder: 'plans' });
  w.docs.waiting = await theirs.createDoc(fernhill.id, { title: 'Refund rules', folder: 'guides', content: '# Refund rules\n\nWe refund within 30 days.\n' });
  await theirs.request('POST', `${at}/nodes/${w.docs.waiting.id}/submit-review`, { priority: 'urgent' });
  w.docs.rejected = await theirs.createDoc(fernhill.id, { title: 'Discount rules', folder: 'guides' });
  await theirs.request('POST', `${at}/nodes/${w.docs.rejected.id}/submit-review`, { priority: 'low' });
  await api.request('POST', `${at}/nodes/${w.docs.rejected.id}/reject`, { note: 'Two prices do not match.' });
  // Published, then changed by someone else and waiting again: a before and an after.
  w.docs.changed = await theirs.createDoc(fernhill.id, { title: 'Opening hours', folder: 'guides', content: '# Opening hours\n\nWe open at nine.\n\nClosed on Sunday.\n' });
  await theirs.request('POST', `${at}/nodes/${w.docs.changed.id}/submit-review`, {});
  await api.request('POST', `${at}/nodes/${w.docs.changed.id}/approve`, {});
  await theirs.request('PATCH', `${at}/nodes/${w.docs.changed.id}`, { content: '# Opening hours\n\nWe open at eight.\n\nClosed on Sunday.\n\nOpen late on Friday.\n' });
  await theirs.request('POST', `${at}/nodes/${w.docs.changed.id}/submit-review`, { priority: 'high' });

  // Tasks in every stage and of every priority, one overdue.
  const task = (title, tags, extra = {}) => api.expectOk('POST', `${at}/nodes`, { title, type: 'task', folder: 'tasks', content: `# ${title}\n\nNotes.\n`, tags, ...extra });
  w.docs.task = (await task('Book the venue', ['stage:todo', 'priority:urgent', 'events'], { due: day(-2), assignee: samples.primary_user.email })).node;
  await task('Order the banners', ['stage:doing', 'priority:high'], { due: day(0), assignee: other });
  await task('Write the invitations', ['stage:review', 'priority:medium'], { due: day(5) });
  await task('Pick the music', ['stage:done', 'priority:low']);

  // A talk.
  for (const c of ['general', 'garden']) await api.ensureChannel(fernhill.id, c);
  await api.ensureChannel(juniper.id, 'garden');
  const first = await api.post(fernhill.id, 'general', 'Lunch at 12?');
  const rich = await theirs.post(fernhill.id, 'general', `The dates are in [[${w.docs.plan.id}]], the map is [here](https://example.com/map).\n\n> Doors open at nine.\n\n- one\n- two\n\n\`\`\`js\nconst n = 1; // seats\n\`\`\`\n\n@${samples.primary_user.email} can you look at \`seats\`?`);
  for (const line of ['I am in', 'Me too', 'Half past is better', 'Fine']) await theirs.reply(fernhill.id, 'general', first.id, line);
  await api.reply(fernhill.id, 'general', rich.id, 'Looks right to me');
  const message = `${at}/channels/general/messages/${rich.message_id}`;
  await theirs.request('POST', `${message}/reactions`, { emoji: '👍' });
  await api.request('POST', `${message}/save`);
  await api.request('POST', `${message}/pin`);
  await theirs.post(fernhill.id, 'garden', 'The beans are up');
  await theirs.addComment(fernhill.id, w.docs.plan.id, `@${samples.primary_user.email} is the date right?`);
  await api.addComment(fernhill.id, w.docs.plan.id, 'The venue is not booked yet.');

  // Two nests that a reader opens in their owner's colors.
  w.branded = {};
  for (const [key, colors] of [['pale', { accent_color: '#fde68a', header_bg_color: '#fef9c3', page_tint_color: '#fde68a' }], ['dark', { accent_color: '#1e3a8a', header_bg_color: '#0f172a', page_tint_color: '#1e3a8a' }]]) {
    const branded = await api.createNest(commonFunction.generateEntityName(`yard-${key}`), 'Dark theme suite (safe to delete)');
    await api.createDoc(branded.id, { title: 'Welcome', content: '# Welcome to the yard\n\nRead the [map](https://example.com/map) first.\n\n| Day | Who |\n| --- | --- |\n| Monday | Ada |\n\n`code` and more.\n' });
    await api.expectOk('PATCH', `/nests/${branded.id}/reader-mode`, { enabled: true });
    await api.expectOk('PATCH', `/nests/${branded.id}/branding`, { site_title: 'The yard', banner_headline: 'Open all summer', footer_text: 'See you there', ...colors });
    await api.grant(branded.id, other, 'read');
    w.branded[key] = branded;
  }

  // What Hootie answers, from a script: its words, a source, and a change that waits for a yes.
  w.ask = `What do we know about the launch? ${Date.now()}`;
  w.scripted = (
    await api.request('POST', '/hootie/script', {
      message: w.ask,
      rounds: [
        { calls: [{ name: 'context_get', input: { nest: fernhill.id, id: w.docs.plan.id } }] },
        { calls: [{ name: 'context_update', input: { nest: fernhill.id, id: w.docs.plan.id, append: 'Send it by email too.' } }] },
        { text: 'The launch is in **spring**. From [[Launch plan]].\n\n| Day | Who |\n| --- | --- |\n| Monday | Ada |\n\n`npm run launch`\n\nI can add the email line; confirm it on the card.' },
      ],
    })
  ).ok;
  return w;
}

/** The nest agent's cards in a channel: its opening, and a suggestion in each state. */
async function stubAgentCards(page, w) {
  await page.route(
    (url) => url.pathname === `/nests/${w.fernhill.id}/channels/garden`,
    async (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      const res = await route.fetch();
      const body = await res.json();
      const list = body.posts;
      const like = list?.[0];
      if (!like) return route.fulfill({ response: res });
      const when = new Date().toISOString();
      const card = { kind: 'new', node_id: w.docs.draft.id, title: 'We water on Friday', preview: 'The beans get water every Friday.', folder: 'decisions', tags: ['garden'], status: 'pending', can_decide: true, can_approve_always: true, sources: { message_ids: [], authors: ['Ada Lovelace'], from: when, to: when } };
      const say = (n, more) => ({ ...structuredClone(like), id: `stub-${n}`, message_id: `stub-m-${n}`, replies: [], reply_count: 0, body: '', cards: [], mentions: [], nest_agent: true, author_name: 'Fernhill agent', created_at: when, ...more });
      list.unshift(
        say(1, { opener: { state: 'found', channel: 'garden', nest: 'Fernhill', docs: [{ id: w.docs.plan.id, title: 'Launch plan', status: 'in_review', owner: 'Ada' }], questions: [{ text: 'When do we water?', doc_id: null }], listening: true, agent_name: 'Fernhill agent' } }),
        say(2, { proposal: card }),
        say(3, { proposal: { ...card, kind: 'edit', base_version: 2, diff: [{ op: '-', text: 'We water on Monday.' }, { op: '+', text: 'We water on Friday.' }], auto_note: 'This one asks: it changes a document.' } }),
        say(4, { proposal: { ...card, status: 'approved', decided_by_name: 'Ada', decided_at: when, can_undo: true } }),
        say(5, { proposal: { ...card, error: 'It could not be saved. Try again.' } }),
        say(6, { proposal: { ...card, status: 'rejected', decided_by_name: 'Grace' } }),
      );
      await route.fulfill({ response: res, json: body });
    },
  );
}

/** The navigation rail: measured by itself, not again on every screen it stands beside. */
export const RAIL = '[data-testid="document-sidebar"]';

const nest = (w, path = '') => `/nest/${w.fernhill.id}${path}`;
const dialog = (p) => p.locator('[role="dialog"],[role="alertdialog"]').filter({ visible: true }).first();
const menu = (p) => p.locator('[role="menu"],[role="listbox"]').filter({ visible: true }).first();
const doc = (key) => (w) => docUrl(w.fernhill.id, w.docs[key].id);
const onDoc = (p) => p.getByTestId('document-page');
/** The document's own text, in the editor (its owner's) or not. */
const body = (p) => p.locator('[data-testid="document-page"] .ProseMirror, [data-testid="document-view-surface"]').filter({ visible: true }).first();

/** In the chat across nests: the button that opens its list in a narrow window; and a nest's channel somebody wrote in. */
const openList = (p) => p.getByTestId('chat-open-sidebar').or(p.getByTestId('one-chat-open-list')).filter({ visible: true }).first();
export const gardenOf = async (p, nestName) => {
  const row = p.getByTestId('one-chat-list').locator('div', { has: p.getByRole('heading', { name: nestName, exact: true }) }).last().locator('..').getByTestId('one-chat-channel').filter({ hasText: 'garden' }).first();
  await row.click();
  await p.getByTestId('chat-post').filter({ hasText: 'The beans are up' }).first().waitFor(LOAD);
};

/**
 * name, url: what it is and where. ready(page, world): the locator that says
 * it is there. before: stand-ins. act: the steps to the dialog or menu; may
 * return a locator to wait for. probe: options for the measuring.
 * width: the window's, when not a laptop's.
 * as: 'nobody' for a person who is not signed in, or another role.
 */
export const SCREENS = {
  'Sign in': [
    { name: 'Sign in', as: 'nobody', url: () => '/', ready: (p) => p.getByTestId('login-email-input') },
    { name: 'Sign in: create an account', as: 'nobody', url: () => '/', ready: (p) => p.getByTestId('login-email-input'), act: (p) => p.getByTestId('login-register-toggle').click() },
    {
      name: 'Sign in: refused', as: 'nobody', url: () => '/', ready: (p) => p.getByTestId('login-email-input'),
      act: async (p) => {
        await p.getByTestId('login-email-input').fill('nobody@example.com');
        await p.getByTestId('login-password-input').fill('not-the-password');
        await p.getByTestId('login-submit-button').click();
        return p.getByTestId('login-error');
      },
    },
    { name: 'The page `ctx setup` opens', as: 'nobody', url: () => '/setup', ready: (p) => p.getByRole('heading').first() },
  ],

  Chat: [
    { name: 'Chat: a channel', url: (w) => nest(w, '/chat?channel=general'), ready: (p) => p.getByTestId('chat-post').filter({ hasText: 'Lunch at 12?' }) },
    {
      name: 'Chat: replies, the tools on a message and a half-typed reply', url: (w) => nest(w, '/chat?channel=general'), ready: (p) => p.getByTestId('chat-post').first(),
      act: async (p) => {
        await p.getByTestId('thread-more').first().click();
        await p.getByTestId('post-reply').first().click();
        await p.getByTestId('inline-reply-composer').getByRole('textbox').fill('Half a sentence');
        await p.getByTestId('chat-post').nth(1).hover();
      },
    },
    { name: 'Chat: choosing a reaction', url: (w) => nest(w, '/chat?channel=general'), ready: (p) => p.getByTestId('reactions').first(), act: async (p) => { await p.getByTestId('reaction-add').first().click(); return p.getByTestId('reaction-picker'); } },
    { name: 'Chat: naming a person with @', url: (w) => nest(w, '/chat?channel=general'), ready: (p) => p.getByTestId('chat-composer').last(), act: async (p) => { await p.getByTestId('chat-composer').last().getByRole('textbox').pressSequentially('@e'); return p.getByTestId('mention-picker'); } },
    { name: 'Chat: a channel nobody has written in', url: (w) => `/nest/${w.juniper.id}/chat?channel=general`, ready: (p) => p.getByTestId('chat-page') },
    { name: 'Chat: the menu of a channel', url: (w) => nest(w, '/chat?channel=garden'), ready: (p) => p.getByTestId('channel-actions'), act: async (p) => { await p.getByTestId('channel-actions').click(); return menu(p); } },
    { name: 'Chat: a new channel', url: (w) => nest(w, '/chat?channel=general'), ready: (p) => p.getByTestId('channel-new'), act: async (p) => { await p.getByTestId('channel-new').click(); return p.getByTestId('new-channel-name'); } },
    { name: 'Chat: a new conversation', url: (w) => nest(w, '/chat?channel=general'), ready: (p) => p.getByTestId('dm-new').first(), act: async (p) => { await p.getByTestId('dm-new').first().click(); return p.getByTestId('new-conversation'); } },
    { name: 'Chat: who is in the channel', url: (w) => nest(w, '/chat?channel=general'), ready: (p) => p.getByTestId('chat-members-open'), act: async (p) => { await p.getByTestId('chat-members-open').click(); return p.getByTestId('member-row').first(); } },
    { name: 'Chat: saved messages', url: (w) => nest(w, '/chat?channel=general'), ready: (p) => p.getByTestId('chat-saved'), act: async (p) => { await p.getByTestId('chat-saved').getByRole('button').click(); return p.getByTestId('saved-row').first(); } },
    { name: 'Chat: pinned messages', url: (w) => nest(w, '/chat?channel=general'), ready: (p) => p.getByTestId('pins-button'), act: async (p) => { await p.getByTestId('pins-button').click(); return p.getByTestId('pins-panel'); } },
    {
      name: 'Chat across nests: a channel, with words in the message box', url: () => '/chat', ready: (p) => p.getByTestId('one-chat-list'),
      act: async (p, w) => { await gardenOf(p, w.fernhill.name); await p.getByTestId('chat-composer').last().getByRole('textbox').fill('A few words of my own'); },
    },
    // As narrow as a pane of another program's window: the list is a sheet over the talk.
    { name: 'Chat across nests: 700 wide, its list open', width: 700, url: () => '/chat', ready: openList, act: async (p) => { await openList(p).click(); return p.getByTestId('one-chat-list'); } },
    { name: 'Chat across nests: 700 wide', width: 700, url: () => '/chat', ready: openList, act: async (p, w) => {
      await openList(p).click();
      await gardenOf(p, w.fernhill.name);
      // The list may stay over the talk: close it, the talk is what this screen is about.
      if (await p.getByTestId('one-chat-list').isVisible()) await p.keyboard.press('Escape');
      await p.getByTestId('one-chat-list').waitFor({ state: 'hidden' });
    } },
    { name: 'Chat: searching messages', url: (w) => nest(w, '/chat?channel=general'), ready: (p) => p.getByTestId('chat-search').first(), act: async (p) => { await p.getByTestId('chat-search').first().fill('beans'); await p.getByTestId('chat-search-messages').click(); return p.getByTestId('search-hit').first(); } },
    { name: "Chat: the nest agent's cards", before: stubAgentCards, url: (w) => nest(w, '/chat?channel=garden'), ready: (p) => p.getByTestId('suggestion-card').first() },
  ],

  Home: [
    { name: 'Home', url: () => '/', ready: (p) => p.getByTestId('one-chat') },
    { name: 'Home: mentions', url: () => '/', ready: (p) => p.getByTestId('one-chat-mentions'), act: async (p) => { await p.getByTestId('one-chat-mentions').click(); return p.getByTestId('my-work-mention').first(); } },
    { name: 'Home: agents', url: () => '/', ready: (p) => p.getByTestId('one-chat-agents'), act: async (p) => { await p.getByTestId('one-chat-agents').click(); return p.getByTestId('agents-room'); } },
    { name: 'Home: Hootie, before a question', url: () => '/', ready: (p) => p.getByTestId('one-chat-hootie'), act: async (p) => { await p.getByTestId('one-chat-hootie').click(); return p.getByTestId('hootie-input'); } },
    {
      name: "Home: Hootie's answer, its sources and a change to confirm", needs: (w) => w.scripted, url: () => '/', ready: (p) => p.getByTestId('one-chat-hootie'),
      act: async (p, w) => {
        await p.getByTestId('one-chat-hootie').click();
        await p.getByTestId('hootie-input').fill(w.ask);
        await p.getByTestId('hootie-input').press('Enter');
        await p.getByTestId('hootie-card-confirm').last().waitFor(LOAD);
        await p.getByTestId('hootie-shaped-toggle').last().click();
        return p.getByTestId('hootie-shaped-panel').last();
      },
    },
    { name: 'All nests', url: () => '/all-nests', ready: (p, w) => p.getByText(w.fernhill.name).first() },
    { name: 'All nests: a new nest', url: () => '/all-nests', ready: (p) => p.getByRole('button', { name: 'New Nest', exact: true }), act: async (p) => { await p.getByRole('button', { name: 'New Nest', exact: true }).click(); return dialog(p); } },
    { name: 'Search (Ctrl+K)', url: () => '/', ready: (p) => p.getByTestId('one-chat'), act: async (p) => { await p.keyboard.press('Control+k'); await p.getByTestId('quick-open-input').fill('Launch'); return p.locator('div:has(> div > [data-testid="quick-open-input"]) button').filter({ hasText: 'Launch plan' }).first(); } },
    { name: 'Keyboard shortcuts', url: () => '/account', ready: (p) => p.getByTestId('account-page'), act: async (p) => { await p.keyboard.press('?'); return dialog(p); } },
    { name: 'The account menu', url: () => '/account', ready: (p) => p.getByTestId('user-menu-trigger').filter({ visible: true }), act: async (p) => { await p.getByTestId('user-menu-trigger').filter({ visible: true }).click(); return menu(p); } },
    { name: 'How it works', url: () => '/guide', ready: (p) => p.getByTestId('page-title') },
    { name: 'Docs for agents', url: () => '/account', ready: (p) => p.getByTestId('document-sidebar-docs'), act: async (p) => { await p.getByTestId('document-sidebar-docs').click(); return p.locator('pre,code').first(); } },
    { name: 'A nest that is not there', url: () => '/nest/00000000-0000-4000-8000-000000000000', ready: (p) => p.getByText(/doesn.t exist or you don.t have access/) },
  ],

  Documents: [
    { name: "A nest's documents, a badge for each state", url: (w) => nest(w, '?tab=documents'), ready: (p) => p.getByTestId('documents-home').or(p.locator('[data-testid^="document-row-"]')).first() },
    { name: 'The same, with documents chosen', url: (w) => nest(w, '?tab=documents'), ready: (p) => p.getByTestId('select-all-docs'), act: async (p) => { await p.locator('[data-testid^="document-row-"] [role="checkbox"]').first().click(); return p.getByTestId('bulk-bar'); } },
    { name: 'A nest with nothing in it', url: (w) => `/nest/${w.juniper.id}?tab=documents`, ready: (p) => p.getByTestId('nest-empty').or(p.getByTestId('documents-home')).first() },
    { name: 'A document: code, table, quote, list, links', url: doc('plan'), ready: body, act: async (p) => { await p.getByTestId('markdown-editor-toolbar').getByRole('button', { name: 'Preview' }).click(); return p.getByTestId('document-page').getByText('Doors open at nine.').first(); } },
    { name: 'A document: its comments', url: doc('plan'), ready: body, act: async (p) => { await p.getByTestId('document-editor-comments-toggle').click(); return p.getByTestId('annotations-panel'); } },
    { name: 'A document: draft', url: doc('draft'), ready: onDoc },
    { name: 'A document: published', url: doc('runbook'), ready: onDoc },
    { name: 'A document: waiting for review', url: doc('waiting'), ready: onDoc },
    { name: 'A document: rejected', url: doc('rejected'), ready: onDoc },
    { name: 'A document: its menu', url: doc('plan'), ready: onDoc, act: async (p) => { await p.getByTestId('document-editor-more').click(); return menu(p); } },
    { name: 'A document: versions', url: doc('changed'), ready: onDoc, act: async (p) => { await p.getByTestId('document-editor-more').click(); await p.getByRole('menuitem', { name: 'Version history', exact: true }).click(); return dialog(p).getByText(/^Version \d/).first(); } },
    { name: 'A document: what changed in a version', url: doc('changed'), ready: onDoc, act: async (p) => { await p.getByTestId('document-editor-more').click(); await p.getByRole('menuitem', { name: 'Version history', exact: true }).click(); await dialog(p).locator('div[role="button"]').filter({ hasText: /^Version \d/ }).first().click(); return p.getByTestId('diff-viewer'); } },
    { name: 'A document: sharing it', url: doc('plan'), ready: onDoc, act: async (p) => { await p.getByTestId('document-editor-share').click(); return dialog(p); } },
    { name: 'The editor', url: doc('plan'), ready: (p) => p.getByTestId('markdown-editor-content') },
    { name: 'The editor: Markdown', url: doc('plan'), ready: onDoc, act: async (p) => { await p.getByTestId('document-editor-markdown-toggle').click(); return p.getByTestId('document-editor-raw-markdown'); } },
    { name: 'The editor: a new document', url: (w) => nest(w, '?tab=documents'), ready: (p) => p.getByTestId('top-bar-new-document'), act: async (p) => { await p.getByTestId('top-bar-new-document').click(); const blank = p.getByTestId('new-document-blank'); await blank.or(p.getByPlaceholder('Untitled')).first().waitFor(LOAD); if (await blank.isVisible()) await blank.click(); return p.getByPlaceholder('Untitled'); } },
    { name: 'A table', url: doc('table'), ready: (p) => p.getByText('Lamp').or(p.locator('input[value="Lamp"]')).first() },
    { name: 'A table: its CSV', url: doc('table'), ready: (p) => p.getByRole('button', { name: 'CSV', exact: true }).or(p.getByRole('radio', { name: 'CSV' })).or(p.getByRole('tab', { name: 'CSV' })).first(), act: async (p) => { await p.getByRole('button', { name: 'CSV', exact: true }).or(p.getByRole('radio', { name: 'CSV' })).or(p.getByRole('tab', { name: 'CSV' })).first().click(); } },
    { name: 'Around an artifact', url: doc('artifact'), ready: (p) => p.locator('iframe').first() },
    { name: 'Reviewing a change', url: (w) => nest(w, `?tab=review&review=${encodeURIComponent(w.docs.changed.id)}`), ready: (p) => p.getByTestId('review-pane').or(p.getByTestId('review-actions-publish')).first() },
  ],

  Boards: [
    { name: 'A board', url: (w) => nest(w, '/board'), ready: (p) => p.getByTestId('board-card').first() },
    { name: 'A board as a list', url: (w) => nest(w, '/board'), ready: (p) => p.getByTestId('board-card').first(), act: async (p) => { await p.getByRole('radio', { name: 'List' }).click(); return p.getByRole('radio', { name: 'List', checked: true }); } },
    { name: 'A board: a new task', url: (w) => nest(w, '/board'), ready: (p) => p.getByTestId('board-card').first(), act: async (p) => { await p.locator('main').getByRole('button', { name: /Add task/ }).first().click(); return p.getByTestId('create-task-dialog'); } },
    { name: 'A board with no tasks', url: (w) => `/nest/${w.juniper.id}/board`, ready: (p) => p.locator('main').getByRole('button').first() },
    { name: 'A task', url: doc('task'), ready: (p) => p.getByTestId('task-details') },
    { name: 'The graph', url: (w) => nest(w, '/graph'), ready: (p) => p.locator('main svg circle').first() },
    { name: 'Definitions', url: (w) => nest(w, '/definitions'), ready: (p) => p.locator('main').getByRole('heading').first() },
    { name: 'Structure', url: (w) => nest(w, '/structure'), ready: (p) => p.getByTestId('structure-mode').or(p.locator('main').getByRole('heading')).first() },
    { name: 'Workflows', url: (w) => nest(w, '/workflows'), ready: (p) => p.locator('main').getByRole('tab').or(p.locator('main').getByRole('heading')).first() },
  ],

  'A nest: Stream, Setup and people': [
    { name: "A nest's Stream", url: (w) => nest(w, '?tab=stream'), ready: (p) => p.getByTestId('nest-stream') },
    { name: 'Setup', url: (w) => nest(w, '?tab=setup'), ready: (p) => p.getByTestId('nest-setup-page') },
    { name: 'Setup: people', url: (w) => nest(w, '?tab=setup&section=people'), ready: (p) => p.getByTestId('nest-setup-page') },
    { name: 'Setup: agents', url: (w) => nest(w, '?tab=setup&section=agents'), ready: (p) => p.getByTestId('nest-setup-page') },
    { name: 'Setup: memory', before: (p, w) => stubMemory(p, w.fernhill.id), url: (w) => nest(w, '/setup/memory'), ready: (p) => p.getByTestId('memory-page') },
    { name: 'Stewards', url: (w) => nest(w, '?tab=stewards'), ready: (p) => p.getByTestId('steward-owner-row').or(p.getByTestId('nest-stewards-section')).first() },
    { name: "A nest's trace", url: (w) => nest(w, '/trace'), ready: (p) => p.locator('main').getByRole('heading').first() },
  ],

  'My work': [
    { name: 'My Work', url: () => '/my-work', ready: (p) => p.getByTestId('my-work-row').or(p.getByTestId('my-work-task-row')).first() },
    { name: 'My Drafts', url: () => '/my-drafts', ready: (p) => p.getByText('Press note').first() },
    { name: 'Distill', url: () => '/distill', ready: (p) => p.getByTestId('distill-page') },
    { name: 'Distill: schedules', url: () => '/distill?section=schedules', ready: (p) => p.getByTestId('distill-page') },
  ],

  'The rail and a color of your own': [
    { name: 'The rail', url: (w) => doc('plan')(w), ready: (p) => p.getByTestId('document-sidebar').getByText('Launch plan'), probe: { within: RAIL, ignore: [] } },
    // A server's navigation color (Server settings): a dark one, a pale one, one in between.
    ...[['dark', '#1e293b'], ['pale', '#fde68a'], ['middling', '#0d9488']].map(([word, navColor]) => ({
      name: `The rail in a ${word} color (${navColor})`, before: (p) => stubHealth(p, { navColor }), url: (w) => doc('plan')(w), ready: (p) => p.getByTestId('document-sidebar').getByText('Launch plan'), probe: { within: RAIL, ignore: [], lightIsFine: [RAIL] },
    })),
    // A nest's own brand, as its reader sees it inside the web app.
    ...[['pale', 'pale'], ['dark', 'dark']].map(([word, key]) => ({
      name: `A nest with a ${word} brand, to its reader`, as: 'secondary_user', url: (w) => `/nest/${w.branded[key].id}`, ready: (p) => p.locator('[data-reader-branded]').getByText('Welcome to the yard').first(), probe: { lightIsFine: ['[data-reader-brand-header]', '[data-reader-branded] section[aria-label]'] },
    })),
  ],

  Settings: [
    { name: 'Your Account', url: () => '/account', ready: (p) => p.getByTestId('account-page') },
    { name: 'Your Account: changing the password', url: () => '/account', ready: (p) => p.getByTestId('account-change-password'), act: async (p) => { await p.getByTestId('account-change-password').click(); return dialog(p); } },
    { name: 'API keys', before: (p) => stubKeys(p, [{ id: 'k1', label: 'Laptop', prefix: 'cnst_abc', created_at: '2026-01-04 10:00:00', last_used_at: null, capability: 'write', nests: [] }]), url: () => '/api-keys', ready: (p) => p.getByTestId('page-title') },
    { name: 'Teams', url: () => '/teams', ready: (p) => p.getByTestId('page-title') },
    { name: 'Teammates', url: () => '/teammates', ready: (p) => p.getByText(samples.secondary_user.email).first() },
    ...['Basic', 'Features'].map((tab) => ({ name: `Server settings: ${tab}`, tab, url: () => '/settings', ready: (p) => p.getByRole('tab').first(), act: async (p) => { await p.getByRole('tab', { name: tab }).first().click(); } })),
    { name: 'Templates', url: () => '/templates', ready: (p) => p.getByTestId('templates-page') },
    { name: 'Activity trace', before: (p) => stubTrace(p, Array.from({ length: 6 }, (_, i) => traceRow(i))), url: () => '/trace', ready: (p) => p.getByTestId('page-title') },
    { name: 'Message log', before: (p) => stubMessageLog(p, Array.from({ length: 6 }, (_, i) => messageRow(i))), url: () => '/messages', ready: (p) => p.getByTestId('page-title') },
    { name: 'A toast', probe: { toasts: true, within: '[data-sonner-toaster]' }, url: () => '/account', ready: (p) => p.getByTestId('account-page'), act: async (p) => {
      await p.route('**/auth/profile', (r) => r.fulfill({ status: 500, json: { error: 'The server is busy.' } }));
      await p.getByTestId('account-edit-name').click();
      await p.getByTestId('account-name-input').fill('Ada');
      await p.getByRole('button', { name: 'Save', exact: true }).click();
      const toast = p.locator('[data-sonner-toast]').first();
      await toast.waitFor(LOAD);
      await toast.hover(); // it stays while the pointer is on it
      return toast;
    } },
  ],

  'Control room': [
    ...[['Overview, with its charts', 'overview'], ['Decision ledger', 'ledger'], ['Agents', 'agents']].map(([name, section]) => ({ name: `Control room: ${name}`, before: async (p) => { await stubSurfacesOn(p); await stubDashboard(p, { paused: true }); }, url: () => `/control-room?section=${section}`, ready: (p) => p.getByTestId(`cr-${section}`) })),
    { name: 'Control room: one decision', before: async (p) => { await stubSurfacesOn(p); await stubDashboard(p); }, url: () => '/control-room?section=ledger', ready: (p) => p.getByTestId('cr-ledger-row').first(), act: async (p) => { await p.getByTestId('cr-ledger-row').first().click(); return p.getByTestId('cr-trace'); } },
    { name: 'Control room: day zero', before: async (p) => { await stubSurfacesOn(p); await stubDashboard(p, { empty: true, coldStart: 'none' }); }, url: () => '/control-room?section=overview', ready: (p) => p.getByTestId('cr-overview-empty') },
    { name: 'Control room: setup', before: (p) => stubSurfaces(p), url: () => '/control-room?section=setup', ready: (p) => p.getByTestId('setup-wizard') },
  ],
};

/** Go to a screen and wait until it stands still. */
export async function openScreen(page, screen, w, quiet) {
  await screen.before?.(page, w);
  await page.goto(screen.url(w));
  await screen.ready(page, w).waitFor({ state: 'visible', ...LOAD });
  await quiet();
  const then = await screen.act?.(page, w);
  if (then) await then.waitFor({ state: 'visible', ...LOAD });
  await quiet();
}

export { stubHealth };

/**
 * The server lets one person read their unread counts 60 times a minute, and
 * these suites open more pages than that. So one real answer, read once with
 * patience and cut down to these nests, serves every page.
 */
export async function readUnread(api, nestIds) {
  let all = null;
  await expect(async () => {
    all = await api.expectOk('GET', '/me/chat/unread');
    // The server keeps its answer for some seconds: not one from before the channels were made.
    for (const id of nestIds) expect(JSON.stringify(all.nests.find((n) => n.nest_id === id)?.channels ?? []), 'the new channels').toContain('garden');
  }).toPass({ timeout: 90_000, intervals: [2_000, 5_000] });
  return { ...all, nests: all.nests.filter((n) => nestIds.includes(n.nest_id)) };
}
export const serveUnread = (page, unread) => page.route((url) => url.pathname === '/me/chat/unread', (route) => route.fulfill({ json: unread }));
