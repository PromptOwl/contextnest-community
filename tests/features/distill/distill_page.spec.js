/**
 * The Distill page — CN-DISTILL-001 … CN-DISTILL-005
 *
 * Page under test: ui/src/pages/app/distill/ (route `/distill`) with the source
 * tabs in ui/src/lib/distill-sources.tsx.
 *
 * Conventions
 * -----------
 * - No case reads GitHub and no case spends a model key: the answers of
 *   `/distill/jobs`, the job and `/connections` are served in the browser of
 *   the test. The refusal in CN-DISTILL-001 and the agent prompts in
 *   CN-DISTILL-004 and CN-DISTILL-005 are answers of the real server.
 * - The suite skips when the server under test does not ship the page
 *   (`GET /distill/jobs` answers 404).
 */

import { test, expect } from '../../src/lib/base_test.js';
import { samples } from '../../src/lib/roles.js';

const primaryRole = samples.primary_user ?? null;

const job = (nestId, patch = {}) => ({
  id: 'e2e-job',
  nest_id: nestId,
  url: 'https://github.com/acme/widgets',
  source_kind: 'github',
  status: 'running',
  phase: 'extracting',
  done_steps: 2,
  total_steps: 8,
  nodes: [],
  error: null,
  error_code: null,
  created_at: new Date().toISOString(),
  updated_at: new Date().toISOString(),
  ...patch,
});

const provider = (patch = {}) => ({
  id: 'github',
  enabled: true,
  connected: false,
  account_label: null,
  verified_at: null,
  stale: false,
  error: null,
  manage_url: 'https://github.com/apps/nest-test/installations/new',
  ...patch,
});

test.describe('Distill page', () => {
  test.skip(!primaryRole, 'primary_user is not configured. See tests/env.template.');

  let nest;

  test.beforeEach(async ({ primary_user, commonFunction }) => {
    await primary_user.initialize();
    const probe = await primary_user.page.request.get('/distill/jobs');
    test.skip(probe.status() === 404, 'The server under test does not ship the Distill page.');
    nest = await primary_user.nestOverviewApi.createNest(commonFunction.generateEntityName('distill'), 'Distill suite (safe to delete)');
  });

  test.afterEach(async ({ primary_user }) => {
    if (!primary_user._initialized) return;
    await primary_user.nestOverviewApi.deleteCreatedNests().catch(() => {});
  });

  /** Serves the jobs of the page from `state`, and returns the requests to start one. */
  async function serveJobs(page, state) {
    const starts = [];
    await page.route('**/distill/jobs', async (route, request) => {
      if (request.method() !== 'POST') return route.fulfill({ json: { jobs: state.job ? [state.job] : [] } });
      starts.push(request.postDataJSON());
      if (state.refusal) return route.fulfill(state.refusal);
      state.job = job(nest.id);
      return route.fulfill({ status: 202, json: { mode: 'server', job: state.job } });
    });
    await page.route('**/onboarding/distill/e2e-job', (route) => route.fulfill({ json: { job: state.job } }));
    return starts;
  }

  const start = (page) => page.getByTestId('distill-page').getByRole('button', { name: 'Distill', exact: true }).click();

  test('CN-DISTILL-001: the rail opens the page, and a private address is refused in place', async ({ primary_user }) => {
    const { page } = primary_user;
    await page.goto('/');
    await page.getByTestId('document-sidebar-dashboard-distill').click();
    await expect(page).toHaveURL(/\/distill$/);
    await page.goto(`/distill?into=${nest.id}&source=site`);
    await expect(page.getByTestId('distill-nest-select')).toContainText(nest.name);
    await expect(page, 'the page removes its parameters from the address').toHaveURL(/\/distill$/);
    await page.locator('#distill-site-url').fill('https://127.0.0.1/');
    await start(page);
    await expect(page.getByTestId('distill-error')).toContainText('private or local');
  });

  test('CN-DISTILL-002 (DP-01): a public repository shows progress, then the drafts, and the run stays after a reload', async ({ primary_user }) => {
    const { page } = primary_user;
    const state = { job: null, refusal: null };
    const starts = await serveJobs(page, state);
    await page.route('**/connections', (route) => route.fulfill({ json: { providers: [provider({ enabled: false, manage_url: null })] } }));
    await page.goto(`/distill?into=${nest.id}`);
    await expect(page.getByTestId('connection-card-github'), 'no Connect control without the app (DP-12)').toHaveCount(0);
    await page.locator('#distill-github-repo').fill('acme/widgets');
    await page.locator('#distill-github-ref').fill('main');
    await start(page);
    await expect(page.getByTestId('distill-progress')).toContainText('Extracting');
    expect(starts).toEqual([{ nest_id: nest.id, source: { kind: 'github', repo: 'acme/widgets', ref: 'main' } }]);

    await page.reload();
    await expect(page.getByTestId('distill-progress')).toContainText('Extracting');

    state.job = job(nest.id, { status: 'done', phase: 'done', done_steps: 8, nodes: [{ id: 'distilled/acme/overview', title: 'Acme overview' }] });
    await expect(page.getByTestId('distill-result').getByRole('link', { name: 'Acme overview' })).toHaveAttribute(
      'href',
      `/nest/${nest.id}?doc=distilled%2Facme%2Foverview`,
    );
    await expect(page.getByTestId('distill-recent-runs')).toContainText('1 draft');
  });

  test('CN-DISTILL-003 (DP-02, DP-08): a private repository shows the notice, and a refusal offers the correct next step', async ({ primary_user }) => {
    const { page } = primary_user;
    const state = { job: null, refusal: null };
    await serveJobs(page, state);
    let view = provider();
    await page.route('**/connections', (route) => route.fulfill({ json: { providers: [view] } }));
    await page.route('**/connections/github/repos*', (route) =>
      route.fulfill({ json: { repos: [{ full_name: 'acme/secret-api', private: true, default_branch: 'main' }], total: 1, truncated: false } }),
    );
    await page.goto(`/distill?into=${nest.id}`);
    const connect = page.getByTestId('connection-connect-github');
    await expect(connect).toHaveText('Connect GitHub');
    await page.locator('#distill-github-repo').fill('acme/secret-api');
    await expect(connect, 'the form values come back after the connect').toHaveAttribute('href', new RegExp(encodeURIComponent(encodeURIComponent('acme/secret-api'))));
    state.refusal = { status: 404, json: { error: 'GitHub cannot find that repository, or it is private.', code: 'github_repo_not_found' } };
    await start(page);
    await expect(page.getByTestId('distill-next-step')).toHaveText('Connect GitHub');

    view = provider({ connected: true, account_label: 'octo-dev', verified_at: '2026-01-01T00:00:00.000Z', stale: true });
    await page.goto(`/distill?into=${nest.id}&connected=github`);
    await expect(page.getByText('GitHub is connected.')).toBeVisible();
    await page.getByTestId('distill-github-repos').getByRole('button', { name: /secret-api/ }).click();
    await expect(page.getByTestId('distill-private-notice')).toContainText('Each person with access to drafts in this nest can read the result.');
    state.refusal = { status: 409, json: { error: 'The last check of your GitHub access is too old.', code: 'connection_stale' } };
    await start(page);
    await expect(page.getByTestId('distill-next-step')).toHaveText('Refresh the GitHub connection');
  });

  test('CN-DISTILL-004: the MCP tab gives a prompt for the own agent with the nest MCP URL, and starts no run', async ({ primary_user }) => {
    const { page } = primary_user;
    await page.goto(`/distill?into=${nest.id}&source=mcp`);
    await expect(page.getByTestId('distill-tab-mcp')).toHaveAttribute('aria-selected', 'true');
    const get = page.getByRole('button', { name: 'Get the agent prompt', exact: true });
    await expect(get, 'no text, no prompt').toBeDisabled();
    await page.locator('#distill-mcp-what').fill('the Notion page "Roadmap"');
    await get.click();
    const prompt = page.getByTestId('distill-agent-prompt');
    await expect(prompt).toContainText('Your own agent reads this source with its MCP servers.');
    await expect(prompt).toContainText(`Distill the Notion page "Roadmap" into my ContextNest nest "${nest.name}"`);
    await expect(prompt).toContainText('1. Read the Notion page "Roadmap" with your own tools: your MCP servers');
    await expect(page.getByTestId('distill-progress')).toHaveCount(0);

    // The agent must be connected to this nest: its MCP URL and the Connect dialog are next to the prompt.
    const connect = page.getByTestId('distill-agent-connect');
    await expect(connect).toContainText(`Connect your agent to the nest "${nest.name}"`);
    await expect(connect).toContainText(`/nests/${nest.id}/mcp`);
    await connect.getByRole('button', { name: 'Connect an agent' }).click();
    await expect(page.getByRole('dialog').getByText(`Connect to ${nest.name}`)).toBeVisible();
  });

  test('CN-DISTILL-005: with no nest chosen, the picker offers a new nest, and the distill creates it with the name of the source', async ({ primary_user, commonFunction }) => {
    const { page } = primary_user;
    // An AUTO_ name: the orphan sweep removes the nest if the delete below does not run.
    const name = commonFunction.generateEntityName('distill-new');
    await page.goto('/distill?source=mcp');
    await expect(page.getByTestId('distill-nest-select')).toContainText('Create a new nest');
    await expect(page.getByText('The distill creates a new nest with the name of the source.')).toBeVisible();
    await page.locator('#distill-mcp-what').fill(name);
    await page.getByRole('button', { name: 'Get the agent prompt', exact: true }).click();
    await expect(page.getByTestId('distill-agent-prompt')).toContainText(`into my ContextNest nest "${name}"`);
    await expect(page.getByTestId('distill-nest-select'), 'the new nest is the choice from now on').toContainText(name);

    const listed = await (await page.request.get('/nests')).json();
    const created = listed.nests.find((n) => n.name === name);
    expect(created, 'the server has the new nest').toBeTruthy();
    expect((await page.request.delete(`/nests/${created.id}`)).ok()).toBe(true);
  });
});
