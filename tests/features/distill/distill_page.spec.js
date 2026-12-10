/**
 * The Distill page — CN-DISTILL-001 … CN-DISTILL-008
 *
 * Page under test: ui/src/pages/app/distill/ (route `/distill`) with the source
 * tabs in ui/src/lib/distill-sources.tsx.
 *
 * Conventions
 * -----------
 * - No case reads GitHub and no case spends a model key: the answers of
 *   `/distill/jobs`, the job, `/connections` and `/distill/schedules` are
 *   served in the browser of the test. A real schedule needs a model key, and
 *   the server runs it, so CN-DISTILL-007 and CN-DISTILL-008 serve their
 *   schedule too. The refusal in CN-DISTILL-001 and the agent prompts in
 *   CN-DISTILL-005 and CN-DISTILL-006 are answers of the real server.
 * - The agent prompt shows only when the server has no model key. On a server
 *   with a model key a start runs a real job, so CN-DISTILL-005 and
 *   CN-DISTILL-006 skip there (`distill.mode` of `GET /onboarding`).
 * - The MCP tab (CN-DISTILL-004) has no form: it shows the server MCP endpoint.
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

const schedule = (nestId, patch = {}) => ({
  id: 'dsch_e2e',
  name: 'E2E weekly notes',
  nest_id: nestId,
  source: { kind: 'site', url: 'https://example.com/' },
  locator: 'https://example.com/',
  every_minutes: null,
  at_time: '09:00',
  weekday: 1,
  time_zone: 'Europe/London',
  enabled: true,
  status: 'active',
  deleted_at: null,
  next_due_at: new Date(Date.now() + 86_400_000).toISOString(),
  last_run_at: null,
  last_success_at: null,
  last_job_id: null,
  last_drafts: null,
  last_error: null,
  failures: 0,
  created_at: new Date().toISOString(),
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

  /**
   * Serves the schedules of the page from `state` with the rules of the server
   * (src/distill/schedules.ts): a delete moves a row to Deleted, a second delete
   * removes it, and a restore brings it back paused. Returns each call that writes.
   */
  async function serveSchedules(page, state) {
    const writes = [];
    await page.route(/\/distill\/schedules(\/|\?|$)/, async (route, request) => {
      const method = request.method();
      const path = new URL(request.url()).pathname;
      if (method === 'GET' && path === '/distill/schedules') return route.fulfill({ json: { schedules: state.schedules } });
      writes.push(`${method} ${path}`);
      const id = /^\/distill\/schedules\/([^/]+)/.exec(path)?.[1];
      const row = state.schedules.find((s) => s.id === id);
      if (!row) return route.fulfill({ status: 404, json: { error: 'Schedule not found.' } });
      if (method === 'DELETE' && path === `/distill/schedules/${id}`) {
        if (row.status === 'deleted') {
          state.schedules = state.schedules.filter((s) => s !== row);
          return route.fulfill({ json: { deleted: true, permanent: true } });
        }
        Object.assign(row, { status: 'deleted', enabled: false, deleted_at: new Date().toISOString(), next_due_at: null });
        return route.fulfill({ json: { deleted: true, permanent: false } });
      }
      if (method === 'POST' && path === `/distill/schedules/${id}/restore`) {
        Object.assign(row, { status: 'inactive', enabled: false, deleted_at: null, next_due_at: null });
        return route.fulfill({ json: { schedule: row } });
      }
      return route.fulfill({ status: 500, json: { error: `This test does not serve ${method} ${path}.` } });
    });
    return writes;
  }

  const distillButton = (page) => page.getByTestId('distill-page').getByRole('button', { name: 'Distill', exact: true });
  const start = (page) => distillButton(page).click();

  /** The server distills with its own model key: a start runs a real job there, and no agent prompt shows. */
  async function serverHasModel(page) {
    const res = await page.request.get('/onboarding');
    return res.ok() && (await res.json()).distill?.mode === 'server';
  }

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

  test('CN-DISTILL-004: the MCP tab shows the server MCP endpoint, the command and example asks, and has no form', async ({ primary_user }) => {
    const { page } = primary_user;
    const writes = [];
    page.on('request', (r) => {
      if (r.method() !== 'GET' && /^\/(distill\/(jobs|schedules)|onboarding\/distill)/.test(new URL(r.url()).pathname)) writes.push(`${r.method()} ${r.url()}`);
    });
    await page.goto(`/distill?into=${nest.id}&source=mcp`);
    await expect(page.getByTestId('distill-tab-mcp')).toHaveAttribute('aria-selected', 'true');
    const endpoint = `${new URL(page.url()).origin}/mcp`;
    const panel = page.getByTestId('distill-mcp-endpoint');
    await expect(panel).toContainText(endpoint);
    // With MCP OAuth off, an Authorization header follows the URL.
    await expect(panel).toContainText(`claude mcp add --transport http contextnest ${endpoint}`);
    await expect(panel).toContainText(`Distill https://github.com/owner/repo into the nest "${nest.name}".`);
    await expect(panel).toContainText('Distill the Google Drive folder https://drive.google.com/drive/folders/');
    await expect(panel.getByRole('button', { name: 'Copy MCP endpoint' })).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Copy command' })).toBeVisible();

    // No form: no Repeat box, no start and no agent prompt.
    await expect(page.getByTestId('distill-repeat')).toHaveCount(0);
    await expect(distillButton(page)).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Get the agent prompt' })).toHaveCount(0);
    await expect(page.getByTestId('distill-agent-prompt')).toHaveCount(0);
    // A tab with a form has the Repeat box again.
    await page.getByTestId('distill-tab-site').click();
    await expect(page.getByTestId('distill-repeat')).toBeVisible();
    expect(writes, 'the MCP tab starts nothing').toEqual([]);
  });

  test('CN-DISTILL-005: with no nest chosen, the picker offers a new nest, and the distill creates it with the name of the source', async ({ primary_user, commonFunction }) => {
    const { page } = primary_user;
    test.skip(await serverHasModel(page), 'The server has a model key: a start reads GitHub and spends the key.');
    // An AUTO_ name: the orphan sweep removes the nest if the delete below does not run.
    // The GitHub tab names the nest after the repository and keeps its case (the Site tab uses the lower-case host).
    const name = commonFunction.generateEntityName('distill-new');
    await page.goto('/distill?source=github');
    await expect(page.getByTestId('distill-nest-select')).toContainText('Create a new nest');
    // Empty name field: the distill names the new nest after the source.
    await expect(page.getByTestId('distill-new-nest-name')).toHaveValue('');
    await page.locator('#distill-github-repo').fill(`acme/${name}`);
    await start(page);
    await expect(page.getByTestId('distill-agent-prompt')).toContainText(`Distill https://github.com/acme/${name} into my ContextNest nest "${name}"`);
    await expect(page.getByTestId('distill-nest-select'), 'the new nest is the choice from now on').toContainText(name);

    const listed = await (await page.request.get('/nests')).json();
    const created = listed.nests.find((n) => n.name === name);
    expect(created, 'the server has the new nest').toBeTruthy();
    expect((await page.request.delete(`/nests/${created.id}`)).ok()).toBe(true);
  });

  test('CN-DISTILL-006: with no model key on the server, the Site tab gives a prompt for the own agent with the nest MCP URL, and starts no run', async ({ primary_user }) => {
    const { page } = primary_user;
    test.skip(await serverHasModel(page), 'The server has a model key: a start runs on the server, and no agent prompt shows.');
    await page.goto(`/distill?into=${nest.id}&source=site`);
    await expect(page.getByTestId('distill-tab-site')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('distill-nest-select')).toContainText(nest.name);
    await expect(distillButton(page), 'no address, no start').toBeDisabled();
    await page.locator('#distill-site-url').fill('https://example.com/');
    await start(page);
    const prompt = page.getByTestId('distill-agent-prompt');
    // "This server has no model key …" or "Server-side distill is off …": both end the same.
    await expect(prompt).toContainText('your own agent runs the distill');
    await expect(prompt).toContainText(`Distill https://example.com/ into my ContextNest nest "${nest.name}"`);
    await expect(prompt).toContainText('1. Fetch https://example.com/ with your own web tool.');
    await expect(page.getByTestId('distill-progress')).toHaveCount(0);

    // The agent must be connected to this nest: its MCP URL and the Connect dialog are next to the prompt.
    const connect = page.getByTestId('distill-agent-connect');
    await expect(connect).toContainText(`Connect your agent to the nest "${nest.name}"`);
    await expect(connect).toContainText(`/nests/${nest.id}/mcp`);
    await connect.getByRole('button', { name: 'Connect an agent' }).click();
    await expect(page.getByRole('dialog').getByText(`Connect to ${nest.name}`)).toBeVisible();
  });

  test('CN-DISTILL-007: the Schedules tab filters by status, Delete moves a schedule to Deleted, and Restore brings it back as Inactive', async ({ primary_user }) => {
    const { page } = primary_user;
    const state = { schedules: [schedule(nest.id)] };
    const writes = await serveSchedules(page, state);
    await page.goto(`/distill?into=${nest.id}`);
    const view = page.getByTestId('distill-view-schedules');
    await expect(view.locator('[aria-label="1 active"]'), 'the badge counts the active schedules').toBeVisible();
    await view.click();
    await expect(view).toHaveAttribute('aria-selected', 'true');

    const filter = page.getByTestId('distill-schedules-filter');
    await expect(filter, 'Active is the default').toHaveValue('active');
    await expect(filter.locator('option')).toHaveText(['Active (1)', 'Inactive (0)', 'Deleted (0)', 'All (1)']);
    const active = page.getByTestId('distill-schedule-active');
    await expect(active).toHaveCount(1);
    await expect(active).toContainText('E2E weekly notes');
    await expect(active).toContainText('Every Monday at 09:00 (Europe/London)');
    await expect(active.getByTestId('distill-schedule-nest'), 'the card names the nest it writes into').toHaveText(nest.name);

    // Delete keeps the schedule, in Deleted. The filter stays on Active.
    await active.getByRole('button', { name: 'Delete the schedule E2E weekly notes', exact: true }).click();
    await expect(page.getByTestId('distill-schedules-empty')).toHaveText('No active schedules.');
    await expect(filter.locator('option')).toHaveText(['Active (0)', 'Inactive (0)', 'Deleted (1)', 'All (1)']);
    await expect(view.locator('[aria-label="1 active"]'), 'no badge without an active schedule').toHaveCount(0);

    await filter.selectOption('deleted');
    const deleted = page.getByTestId('distill-schedule-deleted');
    await expect(deleted).toContainText('E2E weekly notes');
    await expect(deleted.getByRole('button', { name: 'Run now' }), 'a deleted schedule does not run').toHaveCount(0);
    await expect(deleted.getByRole('button', { name: 'Delete the schedule E2E weekly notes for good', exact: true })).toBeVisible();
    await deleted.getByRole('button', { name: 'Restore', exact: true }).click();
    await expect(page.getByTestId('distill-schedules-empty')).toHaveText('No deleted schedules.');

    // Restore brings it back paused.
    await filter.selectOption('inactive');
    const inactive = page.getByTestId('distill-schedule-inactive');
    await expect(inactive).toContainText('E2E weekly notes');
    await expect(inactive).toContainText('Paused');
    await expect(inactive.getByRole('button', { name: 'Resume', exact: true })).toBeVisible();
    await expect(filter.locator('option')).toHaveText(['Active (0)', 'Inactive (1)', 'Deleted (0)', 'All (1)']);
    expect(writes).toEqual(['DELETE /distill/schedules/dsch_e2e', 'POST /distill/schedules/dsch_e2e/restore']);
  });

  test('CN-DISTILL-008: /distill?view=schedules opens the Schedules tab, and a schedule card links to its nest', async ({ primary_user }) => {
    const { page } = primary_user;
    await serveSchedules(page, { schedules: [schedule(nest.id)] });
    await page.goto('/distill?view=schedules');
    await expect(page.getByTestId('distill-view-schedules')).toHaveAttribute('aria-selected', 'true');
    await expect(page, 'the page removes view from the address').toHaveURL(/\/distill$/);
    const link = page.getByTestId('distill-schedule-active').getByTestId('distill-schedule-nest');
    await expect(link).toHaveText(nest.name);
    await expect(link).toHaveAttribute('href', `/nest/${nest.id}`);
    await link.click();
    await expect(page, 'the link opens the nest in the app').toHaveURL(new RegExp(`/nest/${nest.id}`));
  });
});

