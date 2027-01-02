/**
 * First-run onboarding, the final flow (PO-1977).
 *
 * Pages under test: the sign-in page and the Getting started welcome screen.
 * One case starts signed out and signs in; the other starts signed in and
 * walks every step: website and role, the website being read, the facts (when
 * the server reads it), Ask, the recipe pick, an upload, Connect, a reviewer
 * invite, Done. A third case leaves the screen for Ask Hootie and comes back
 * in the same tab (PO-1977 EX-16). Each case records a video of the browser (tests/test-results,
 * uploaded with the run), so the flow can be watched end to end.
 *
 * Conventions
 * -----------
 * - The suite makes its own accounts through the primary (a server admin), as
 *   invited_onboarding.spec.js does, and removes them at the end.
 * - The distill step depends on the server under test: with a model it reads
 *   the site and the facts show; without one it shows the prompt for your own
 *   agent. Both are walked; neither is asserted beyond what the flow needs.
 * - Serial: the cases share the accounts.
 */

import { test, expect } from '../../src/lib/base_test.js';
import { samples } from '../../src/lib/roles.js';

const primaryRole = samples.primary_user ?? null;
const SLOW = { timeout: 30_000 };
const VIDEO = { width: 1280, height: 860 };

/** @type {{ signedOut: { id: string, email: string, password: string }, signedIn: { id: string, email: string, password: string }, reviewer: { id: string, email: string, password: string }, comesBack: { id: string, email: string, password: string }, facts: { id: string, email: string, password: string } } | null} */
let seeded = null;
let skipReason = '';

/** A new browser that records a video of everything it shows. */
async function recordedContext(browser) {
  return browser.newContext({
    baseURL: test.info().project.use.baseURL,
    viewport: VIDEO,
    recordVideo: { dir: test.info().outputPath('video'), size: VIDEO },
  });
}

async function signIn(page, account) {
  await page.getByTestId('login-email-input').fill(account.email);
  await page.getByTestId('login-password-input').fill(account.password);
  await page.getByTestId('login-submit-button').click();
}

/** One MCP tools/call with an API key alone, the way an agent calls. The structured result, or throws. */
async function mcpCall(apiKey, nestId, name, args) {
  const res = await fetch(new URL(`/nests/${nestId}/mcp`, test.info().project.use.baseURL), {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  });
  const raw = await res.text();
  const line = raw.split('\n').find((l) => l.startsWith('data: '));
  const body = JSON.parse(line ? line.slice(6) : raw);
  if (body.error || body.result?.isError) throw new Error(`${name} failed: ${JSON.stringify(body.error ?? body.result)}`);
  return body.result?.structuredContent ?? {};
}

const step = (page, id) => page.getByTestId(`welcome-step-${id}`);
const isOpen = (page, id) => expect(step(page, id)).toHaveAttribute('data-state', 'open', SLOW);

test.describe('First-run onboarding: the final flow', { tag: ['@regression', '@area-first-run-and-self-host', '@journey-invited-member'] }, () => {
  test.skip(!primaryRole, 'primary_user is needed. See tests/env.template.');
  test.describe.configure({ mode: 'serial' });

  test.beforeAll(async ({ primary_user }) => {
    await primary_user.initialize();
    const api = primary_user.myWorkApi;
    if (!(await api.isServerAdmin())) {
      skipReason = 'The primary account is not a server admin, so it cannot make the accounts this suite needs.';
      return;
    }
    const state = await api.request('GET', '/onboarding');
    if (!state.ok || state.data?.enabled !== true) {
      skipReason = 'The Getting started screen is turned off on the server under test.';
      return;
    }
    if (!('recipe_set' in (state.data ?? {}))) {
      skipReason = 'The server under test does not serve the final first-run flow yet (pre-PO-1977).';
      return;
    }
    const stamp = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const invite = async (label) => {
      const email = `auto-${label}-${stamp}@example.com`;
      const made = await api.expectOk('POST', '/auth/invite', { email });
      return { id: made.user.id, email, password: made.temporary_password };
    };
    seeded = {
      signedOut: await invite('firstrun-out'),
      signedIn: await invite('firstrun-in'),
      reviewer: await invite('firstrun-reviewer'),
      comesBack: await invite('firstrun-back'),
      facts: await invite('firstrun-facts'),
    };
  });

  test.beforeEach(() => {
    test.skip(!!skipReason, skipReason);
  });

  test.afterAll(async ({ primary_user }) => {
    if (!seeded) return;
    await primary_user.initialize();
    const api = primary_user.myWorkApi;
    for (const account of Object.values(seeded)) {
      await api.request('DELETE', `/auth/users/${account.id}`).catch(() => {});
    }
  });

  test('CN-ONBOARD-010 EX-1 a signed-out visitor gets the sign-in page, and after signing in the welcome screen opens on Start with your website', { tag: ['@po-1977'] }, async ({ browser }) => {
    const ctx = await recordedContext(browser);
    try {
      const page = await ctx.newPage();
      await page.goto('/');
      await expect(page.getByTestId('login-email-input')).toBeVisible(SLOW);
      await expect(page.getByTestId('welcome-screen')).toHaveCount(0);

      await signIn(page, seeded.signedOut);
      await expect(page.getByTestId('welcome-screen')).toBeVisible(SLOW);
      await isOpen(page, 'website');
      for (const role of ['developer', 'marketer', 'product', 'strategy', 'operations', 'service']) {
        await expect(page.getByTestId(`welcome-role-${role}`)).toBeVisible();
      }
      await expect(page.getByText('Pick what this nest is for')).toBeVisible();
      await expect(page.getByTestId('setup-checklist')).toHaveCount(0);
    } finally {
      await ctx.close();
    }
  });

  test('CN-ONBOARD-011 EX-3 EX-6 EX-7 EX-9 EX-10 EX-11 EX-12 a signed-in newcomer walks every step from website to Done', { tag: ['@po-1977'] }, async ({ browser }) => {
    test.setTimeout(240_000);
    const ctx = await recordedContext(browser);
    let nestId = null;
    try {
      // Signed in before the page opens: the session comes from the API.
      const login = await ctx.request.post('/auth/login', { data: { email: seeded.signedIn.email, password: seeded.signedIn.password } });
      expect(login.ok(), await login.text()).toBe(true);
      const page = await ctx.newPage();
      await page.goto('/');
      await expect(page.getByTestId('welcome-screen')).toBeVisible(SLOW);

      // 1. Start with your website.
      await page.getByTestId('welcome-website').fill('example.com');
      await page.getByTestId('welcome-role-marketer').click();
      await page.getByTestId('welcome-build').click();
      await expect(page.getByTestId('setup-checklist')).toBeVisible(SLOW);

      // 2. Watch it learn: a server read, or the prompt for your own agent.
      await isOpen(page, 'learn');
      const learn = step(page, 'learn');
      const agent = learn.getByTestId('distill-agent-prompt');
      const progress = learn.getByTestId('distill-progress');
      await expect(agent.or(progress)).toBeVisible(SLOW);
      if (await agent.isVisible()) {
        await learn.getByRole('button', { name: 'My agent has read it' }).click();
      } else {
        const next = learn.getByTestId('welcome-learn-next');
        const retry = learn.getByRole('button', { name: 'Try another address' });
        await expect(next.or(retry)).toBeVisible({ timeout: 120_000 });
        if (await next.isVisible()) {
          await next.click();
          // 3. Check five facts, when there are any.
          await isOpen(page, 'check');
          const check = step(page, 'check');
          const firstApprove = check.locator('[data-testid^="fact-approve-"]').first();
          if (await firstApprove.isVisible().catch(() => false)) await firstApprove.click();
          await check.getByRole('button', { name: /Continue|Check them later/ }).first().click();
        } else {
          await learn.getByRole('button', { name: 'Skip for now' }).click();
        }
      }

      // 4. Ask it something (skipped here: it leaves the screen for the nest).
      if ((await step(page, 'ask').getAttribute('data-state')) === 'open') {
        await step(page, 'ask').getByRole('button', { name: 'Continue' }).click();
      }

      // 5. Pick what this nest is for: Marketer pre-picks Run go-to-market.
      await isOpen(page, 'recipe');
      await expect(page.getByTestId('welcome-recipe-gtm-factory')).toHaveAttribute('aria-checked', 'true', SLOW);
      await page.getByTestId('welcome-recipe-next').click();
      await expect(page.getByTestId('recipe-applied')).toBeVisible(SLOW);
      await expect(page.getByTestId('recipe-applied')).toContainText('is set up');
      await page.getByTestId('welcome-recipe-next').click();

      // 6. Add more sources: Upload files only, by default.
      await isOpen(page, 'sources');
      await expect(page.getByTestId('welcome-source-upload')).toBeVisible();
      await expect(page.getByTestId('welcome-source-github')).toHaveCount(0);
      await page.getByTestId('welcome-upload-input').setInputFiles({
        name: 'Pricing.md',
        mimeType: 'text/markdown',
        buffer: Buffer.from('# Pricing\n\nThe Team plan is billed per person each month.\n'),
      });
      await expect(page.getByTestId('welcome-uploaded')).toBeVisible(SLOW);
      await expect(page.getByTestId('checklist-sources')).toHaveAttribute('data-done', 'true');
      await page.getByTestId('welcome-sources-next').click();

      // 7. Connect your AI tool: Claude first, never "Customize".
      await isOpen(page, 'connect');
      const claude = page.getByTestId('welcome-connect-claude');
      await expect(claude).toBeVisible();
      await expect(claude).toContainText('Plugins');
      await expect(claude).not.toContainText('Customize');
      await page.getByTestId('welcome-tool-chatgpt').click();
      await expect(page.getByTestId('other-tool-chatgpt')).toBeVisible();
      await expect(claude).toHaveCount(0);
      await page.getByTestId('welcome-tool-codex').click();
      await expect(page.getByTestId('other-tool-codex')).toContainText('codex mcp add contextnest');
      await page.getByTestId('welcome-tool-antigravity').click();
      await expect(page.getByTestId('other-tool-antigravity')).toContainText('MCP Servers');
      await expect(page.getByTestId('other-tool-codex')).toHaveCount(0);
      await step(page, 'connect').getByRole('button', { name: 'Continue' }).click();

      // 8. Invite a reviewer.
      await isOpen(page, 'invite');
      await page.getByTestId('welcome-reviewer').fill(seeded.reviewer.email);
      await page.getByTestId('welcome-invite').click();
      // The share as an editor and the reviewer role can each take a paid
      // seat: the app's billing confirm may ask once for each.
      const billing = page.getByTestId('billing-confirm-dialog');
      const invited = page.getByTestId('welcome-invited');
      for (let asked = 0; asked < 3; asked++) {
        await expect(billing.or(invited).first()).toBeVisible(SLOW);
        if (await invited.isVisible()) break;
        // A yes resends the same request with the confirm header; wait for it.
        const resent = page.waitForResponse((r) => r.request().headers()['x-confirm-billing'] === 'true', SLOW);
        await page.getByTestId('billing-confirm').click();
        await resent;
      }
      await expect(invited).toBeVisible(SLOW);

      const state = await ctx.request.get('/onboarding');
      nestId = (await state.json()).nest?.id ?? null;
      expect((await state.json()).recipe_set).toBe(true);

      // Done opens the nest.
      await page.getByTestId('welcome-done').click();
      await expect(page.getByTestId('welcome-screen')).toHaveCount(0, SLOW);
    } finally {
      // The nest is this suite's own: put it away with the account.
      if (nestId) await ctx.request.post(`/nests/${nestId}/archive`).catch(() => {});
      await ctx.close();
    }
  });

  test('CN-ONBOARD-013 PO-2066 a brand-new account checks its website facts: Looks right publishes one, Remove archives another, and with review on Looks right waits for a reviewer while Remove stays', { tag: ['@po-2066'] }, async ({ browser }) => {
    test.setTimeout(180_000);
    const ctx = await recordedContext(browser);
    let nestId = null;
    let keyId = null;
    try {
      const login = await ctx.request.post('/auth/login', { data: { email: seeded.facts.email, password: seeded.facts.password } });
      expect(login.ok(), 'the new account could not sign in').toBe(true);
      const key = await (await ctx.request.post('/auth/keys', { data: { label: 'e2e distill stand-in' } })).json();
      keyId = key.id;

      // The e2e server has no model, so Distill would hand the site to the
      // person's own agent and skip Check five facts. This stands in for a
      // server read: the facts are real drafts, written the way Distill writes
      // them (context_create with publish: false), and only the job's
      // progress is played. Looks right and Remove hit the real server.
      const JOB = 'e2e-po-2066';
      let facts = [];
      const job = (status) => ({
        id: JOB, nest_id: nestId, url: 'https://example.com/', source_kind: 'site', status,
        phase: status === 'done' ? 'done' : 'writing', done_steps: status === 'done' ? 4 : 3, total_steps: 4,
        nodes: status === 'done' ? facts : [], error: null, error_code: null, created_at: new Date().toISOString(),
      });
      const page = await ctx.newPage();
      await page.route('**/onboarding/distill', async (route) => {
        if (route.request().method() !== 'POST') return route.continue();
        nestId = route.request().postDataJSON().nest_id;
        facts = [];
        for (const title of ['Acme sells widgets', 'Acme ships worldwide', 'Acme has a support line']) {
          const made = await mcpCall(key.api_key, nestId, 'context_create', { title, content: `# ${title}\n\nRead from the website.`, publish: false });
          facts.push({ id: made.id, title });
        }
        await route.fulfill({ json: { mode: 'server', job: job('running') } });
      });
      await page.route(`**/onboarding/distill/${JOB}`, (route) => route.fulfill({ json: { job: job('done') } }));

      await page.goto('/');
      await expect(page.getByTestId('welcome-screen')).toBeVisible(SLOW);
      await isOpen(page, 'website');
      await page.getByTestId('welcome-website').fill('example.com');
      await page.getByTestId('welcome-role-marketer').click();
      await page.getByTestId('welcome-build').click();

      await isOpen(page, 'learn');
      await page.getByTestId('welcome-learn-next').click();

      // Check five facts: both drafts show, and neither is in review.
      await isOpen(page, 'check');
      const check = step(page, 'check');
      const before = await ctx.request.get(`/nests/${nestId}/nodes/${encodeURIComponent(facts[0].id)}`);
      expect((await before.json()).node.status, 'the stand-in fact should be a draft, as Distill writes it').toBe('draft');

      await check.getByTestId(`fact-approve-${facts[0].id}`).click();
      await expect(check.getByTestId(`fact-${facts[0].id}`)).toHaveAttribute('data-verdict', 'approved', SLOW);
      await expect(page.getByText('That fact was not approved')).toHaveCount(0);
      await check.getByTestId(`fact-remove-${facts[1].id}`).click();
      await expect(check.getByTestId(`fact-${facts[1].id}`)).toHaveAttribute('data-verdict', 'removed', SLOW);

      const approved = await (await ctx.request.get(`/nests/${nestId}/nodes/${encodeURIComponent(facts[0].id)}`)).json();
      expect(approved.node.status).toBe('published');

      // Review turned on mid-run: Looks right keeps the edit for a reviewer,
      // says so in place of the button, and Remove is still there.
      const review = await ctx.request.patch(`/nests/${nestId}/settings`, { data: { stewardship_enabled: true } });
      expect(review.ok(), await review.text()).toBe(true);
      await check.getByTestId(`fact-approve-${facts[2].id}`).click();
      await expect(check.getByTestId(`fact-held-${facts[2].id}`)).toBeVisible(SLOW);
      await expect(check.getByTestId(`fact-approve-${facts[2].id}`)).toHaveCount(0);
      await expect(check.getByTestId(`fact-remove-${facts[2].id}`)).toBeVisible();
      await expect(check.getByTestId(`fact-${facts[2].id}`)).not.toHaveAttribute('data-verdict', 'approved');
      const held = await (await ctx.request.get(`/nests/${nestId}/nodes/${encodeURIComponent(facts[2].id)}`)).json();
      expect(held.node.status).toBe('draft');
    } finally {
      if (keyId) await ctx.request.delete(`/auth/keys/${keyId}`).catch(() => {});
      if (nestId) await ctx.request.post(`/nests/${nestId}/archive`).catch(() => {});
      await ctx.close();
    }
  });

  test('CN-ONBOARD-012 EX-16 after Ask Hootie and back to All nests, the checklist still ticks the website and the question, Ask it something is open and Run go-to-market is pre-selected', { tag: ['@po-1977'] }, async ({ browser }) => {
    test.setTimeout(240_000);
    const ctx = await recordedContext(browser);
    let nestId = null;
    try {
      const login = await ctx.request.post('/auth/login', { data: { email: seeded.comesBack.email, password: seeded.comesBack.password } });
      expect(login.ok(), await login.text()).toBe(true);
      const before = await (await ctx.request.get('/onboarding')).json();
      test.skip(before.hootie_enabled !== true, 'Hootie is off on the server under test, so the welcome screen has no Ask Hootie.');
      const page = await ctx.newPage();
      await page.goto('/');
      await expect(page.getByTestId('welcome-screen')).toBeVisible(SLOW);

      // Given: a website, the role Marketer and Build my nest, so "Add your website" is ticked.
      await page.getByTestId('welcome-website').fill('example.com');
      await page.getByTestId('welcome-role-marketer').click();
      await page.getByTestId('welcome-build').click();
      await expect(page.getByTestId('setup-checklist')).toBeVisible(SLOW);
      nestId = (await (await ctx.request.get('/onboarding')).json()).nest?.id ?? null;
      expect(nestId).toBeTruthy();

      // Watch it learn: the prompt for your own agent, or a server read.
      await isOpen(page, 'learn');
      const learn = step(page, 'learn');
      const agent = learn.getByTestId('distill-agent-prompt');
      const progress = learn.getByTestId('distill-progress');
      await expect(agent.or(progress)).toBeVisible(SLOW);
      if (await agent.isVisible()) {
        await learn.getByRole('button', { name: 'My agent has read it' }).click();
      } else {
        const next = learn.getByTestId('welcome-learn-next');
        await expect(next, 'the server read of example.com did not finish').toBeVisible({ timeout: 120_000 });
        await next.click();
        await isOpen(page, 'check');
        await step(page, 'check').getByRole('button', { name: /Continue|Check them later/ }).first().click();
      }
      await isOpen(page, 'ask');
      await expect(page.getByTestId('checklist-website')).toHaveAttribute('data-done', 'true');

      // When: Ask Hootie opens the nest (the welcome screen goes away) ...
      await page.getByTestId('welcome-ask').click();
      await expect(page.getByTestId('welcome-screen')).toHaveCount(0, SLOW);
      await expect(page).toHaveURL(new RegExp(`/nest/${nestId}`), SLOW);
      // ... and the person comes back through All nests, in the same tab.
      await page.getByTestId('document-sidebar-all-nests').click();
      await expect(page.getByTestId('welcome-screen')).toBeVisible(SLOW);

      // Then: the checklist still ticks the website and the question, and Ask it something is open.
      await expect(page.getByTestId('checklist-website')).toHaveAttribute('data-done', 'true', SLOW);
      await expect(page.getByTestId('checklist-asked')).toHaveAttribute('data-done', 'true');
      await isOpen(page, 'ask');
      // And step 5 pre-selects Run go-to-market, the Marketer card.
      await step(page, 'ask').getByRole('button', { name: 'Continue' }).click();
      await isOpen(page, 'recipe');
      await expect(page.getByTestId('welcome-recipe-gtm-factory')).toHaveAttribute('aria-checked', 'true', SLOW);

      // The server still has the screen on the same nest, with no recipe applied.
      const state = await (await ctx.request.get('/onboarding')).json();
      expect(state.nest?.id).toBe(nestId);
      expect(state.show).toBe(true);
      expect(state.recipe_set).toBe(false);
    } finally {
      // The nest is this suite's own: put it away with the account.
      if (nestId) await ctx.request.post(`/nests/${nestId}/archive`).catch(() => {});
      await ctx.close();
    }
  });
});
