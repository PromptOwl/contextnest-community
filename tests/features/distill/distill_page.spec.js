/**
 * The Distill page — CN-DISTILL-001 … CN-DISTILL-015
 *
 * Page under test: ui/src/pages/app/distill/ (route `/distill`) with the source
 * tabs in ui/src/lib/distill-sources.tsx.
 *
 * Conventions
 * -----------
 * - No case reads GitHub and no case spends a model key: the answers of
 *   `/distill/jobs`, the job, `/connections` and `/distill/schedules` are
 *   served in the browser of the test. A real schedule needs a model key, and
 *   the server runs it, so CN-DISTILL-007, 008 and 011 serve their schedule
 *   (and its runs) too. CN-DISTILL-010 serves the Drive files. The refusal in CN-DISTILL-001 and the agent prompts in
 *   CN-DISTILL-005 and CN-DISTILL-006 are answers of the real server.
 * - The agent prompt shows only when the server has no model key. On a server
 *   with a model key a start runs a real job, so CN-DISTILL-005 and
 *   CN-DISTILL-006 skip there (`distill.mode` of `GET /onboarding`).
 * - CN-DISTILL-012 to 015 (PO-1898) guard what the funnel events rest on. The
 *   e2e server sends no telemetry, so they check the address and the polling.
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

test.describe('Distill page', { tag: ['@regression', '@area-content-documents-tables-and-views'] }, () => {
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
   * removes it, and a restore brings it back paused. `state.runs[id]` is the run
   * history of a schedule. Returns each call that writes.
   */
  async function serveSchedules(page, state) {
    const writes = [];
    await page.route(/\/distill\/schedules(\/|\?|$)/, async (route, request) => {
      const method = request.method();
      const path = new URL(request.url()).pathname;
      if (method === 'GET' && path === '/distill/schedules') return route.fulfill({ json: { schedules: state.schedules } });
      const id = /^\/distill\/schedules\/([^/]+)/.exec(path)?.[1];
      const row = state.schedules.find((s) => s.id === id);
      if (method === 'GET' && row && path === `/distill/schedules/${id}/runs`) return route.fulfill({ json: { jobs: state.runs?.[id] ?? [] } });
      writes.push(`${method} ${path}`);
      if (!row) return route.fulfill({ status: 404, json: { error: 'Schedule not found.' } });
      if (method === 'PATCH' && path === `/distill/schedules/${id}`) {
        state.patches = [...(state.patches ?? []), request.postDataJSON()];
        Object.assign(row, request.postDataJSON());
        return route.fulfill({ json: { schedule: row } });
      }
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
    await expect(page.getByTestId('distill-when-once'), 'Run once now is the default').toHaveAttribute('aria-checked', 'true');
    await expect(page.getByTestId('distill-when-repeat')).toHaveAttribute('aria-checked', 'false');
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
    // The address the Connect dialog leads with: /mcp/nests/<id> when agents sign in (OAuth), else /nests/<id>/mcp for a key.
    const address = connect.getByTitle("This nest's MCP URL");
    await expect(address).toHaveText(new RegExp(`/(mcp/nests/${nest.id}|nests/${nest.id}/mcp)$`));
    const url = (await address.textContent()).trim();
    await connect.getByRole('button', { name: 'Connect an agent' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('heading', { name: 'Connect your agent' })).toBeVisible();
    await expect(dialog, 'the dialog shows the same address').toContainText(url);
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
    const chip = (id) => page.getByTestId(`distill-schedules-filter-${id}`);
    await expect(chip('active'), 'Active is the default').toHaveAttribute('aria-checked', 'true');
    await expect(filter.getByRole('radio')).toHaveText(['Active 1', 'Inactive 0', 'Deleted 0', 'All 1']);
    const active = page.getByTestId('distill-schedule-active');
    await expect(active).toHaveCount(1);
    await expect(active).toContainText('E2E weekly notes');
    await expect(active).toContainText('Every Monday at 09:00 (Europe/London)');
    await expect(active.getByTestId('distill-schedule-nest'), 'the card names the nest it writes into').toHaveText(nest.name);

    // Delete keeps the schedule, in Deleted. The filter stays on Active.
    await active.getByRole('button', { name: 'Delete the schedule E2E weekly notes', exact: true }).click();
    await expect(page.getByTestId('distill-schedules-empty')).toContainText('No active schedules.');
    await expect(filter.getByRole('radio')).toHaveText(['Active 0', 'Inactive 0', 'Deleted 1', 'All 1']);
    await expect(view.locator('[aria-label="1 active"]'), 'no badge without an active schedule').toHaveCount(0);

    await chip('deleted').click();
    const deleted = page.getByTestId('distill-schedule-deleted');
    await expect(deleted).toContainText('E2E weekly notes');
    await expect(deleted.getByRole('button', { name: 'Run now' }), 'a deleted schedule does not run').toHaveCount(0);
    await expect(deleted.getByRole('button', { name: 'Delete the schedule E2E weekly notes for good', exact: true })).toBeVisible();
    await deleted.getByRole('button', { name: 'Restore', exact: true }).click();
    await expect(page.getByTestId('distill-schedules-empty')).toContainText('No deleted schedules.');

    // Restore brings it back paused.
    await chip('inactive').click();
    const inactive = page.getByTestId('distill-schedule-inactive');
    await expect(inactive).toContainText('E2E weekly notes');
    await expect(inactive).toContainText('Paused');
    await expect(inactive.getByRole('button', { name: 'Resume the schedule E2E weekly notes', exact: true })).toBeVisible();
    await expect(filter.getByRole('radio')).toHaveText(['Active 0', 'Inactive 1', 'Deleted 0', 'All 1']);
    expect(writes).toEqual(['DELETE /distill/schedules/dsch_e2e', 'POST /distill/schedules/dsch_e2e/restore']);
  });

  test('CN-DISTILL-008: /distill?section=schedules opens the Schedules tab, and a schedule card links to its nest', async ({ primary_user }) => {
    const { page } = primary_user;
    await serveSchedules(page, { schedules: [schedule(nest.id)] });

    // The app removes a view parameter from every address, so ?view= is not the tab: the page opens on Distill.
    await page.goto('/distill?view=schedules');
    await expect(page.getByTestId('distill-view-distill')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('distill-form')).toBeVisible();
    await expect(page, 'the app removes view from the address').toHaveURL(/\/distill$/);

    await page.goto('/distill?section=schedules');
    await expect(page.getByTestId('distill-view-schedules')).toHaveAttribute('aria-selected', 'true');
    await expect(page, 'the page removes section from the address').toHaveURL(/\/distill$/);
    const link = page.getByTestId('distill-schedule-active').getByTestId('distill-schedule-nest');
    await expect(link).toHaveText(nest.name);
    await expect(link).toHaveAttribute('href', `/nest/${nest.id}`);
    await link.click();
    await expect(page, 'the link opens the nest in the app').toHaveURL(new RegExp(`/nest/${nest.id}`));
  });

  test('CN-DISTILL-009: the repository list shows 5 repositories, and "Show all 7" opens a dialog that picks any of them', async ({ primary_user }) => {
    const { page } = primary_user;
    const names = Array.from({ length: 7 }, (_, i) => `acme/repo-${i + 1}`);
    await page.route('**/connections', (route) =>
      route.fulfill({ json: { providers: [provider({ connected: true, account_label: 'octo-dev', verified_at: new Date().toISOString() })] } }),
    );
    await page.route('**/connections/github/repos*', (route) =>
      route.fulfill({ json: { repos: names.map((full_name) => ({ full_name, private: true, default_branch: 'main' })), total: names.length, truncated: false } }),
    );
    await page.goto(`/distill?into=${nest.id}&source=github`);
    const panel = page.getByTestId('distill-github-repos');
    await expect(panel.getByRole('button')).toHaveText(names.slice(0, 5));
    const more = page.getByTestId('distill-github-repos-more');
    await expect(more).toHaveText('Show all 7');
    await more.click();

    const all = page.getByTestId('distill-github-repos-all');
    await expect(all).toBeVisible();
    await expect(all.getByRole('button')).toHaveText(names);
    await all.getByRole('button', { name: 'acme/repo-7' }).click();
    await expect(all, 'a pick closes the dialog').toBeHidden();
    await expect(page.locator('#distill-github-repo')).toHaveValue('acme/repo-7');
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });

  test('CN-DISTILL-010: the Drive dialog puts folders first, filters Mine and Shared with me, and sorts by name', async ({ primary_user }) => {
    const { page } = primary_user;
    const file = (id, name, kind, day, shared) => ({ id, name, kind, modified_at: `2026-06-${String(day).padStart(2, '0')}T10:00:00.000Z`, shared });
    const files = [
      file('file_notes_0000001', 'Notes', 'file', 9, false),
      file('folder_meet_000001', 'Meet Recordings', 'folder', 2, false),
      file('file_budget_000001', 'Budget', 'file', 8, true),
      file('folder_team_000001', 'Team Space', 'folder', 5, true),
      file('file_agenda_000001', 'Agenda', 'file', 7, false),
      file('file_roadmap_00001', 'Roadmap', 'file', 6, true),
      file('file_zebra_0000001', 'Zebra', 'file', 1, false),
    ];
    await page.route('**/connections', (route) =>
      route.fulfill({ json: { providers: [provider({ enabled: false, manage_url: null }), provider({ id: 'google', connected: true, account_label: 'pat@example.com', verified_at: new Date().toISOString(), manage_url: 'https://myaccount.google.com/connections' })] } }),
    );
    await page.route('**/connections/google/files*', (route) => route.fulfill({ json: { files } }));
    await page.goto(`/distill?into=${nest.id}&source=gdrive`);
    const rows = (list) => list.getByRole('button');
    const starts = (names) => names.map((n) => new RegExp(`^${n}`));

    // The panel: folders first, then the last changed.
    await expect(rows(page.getByTestId('distill-gdrive-files'))).toHaveText(starts(['Team Space', 'Meet Recordings', 'Notes', 'Budget', 'Agenda']));
    await expect(page.getByTestId('distill-gdrive-files-more')).toHaveText('Show all 7');
    await page.getByTestId('distill-gdrive-files-more').click();
    const all = page.getByTestId('distill-gdrive-files-all');
    await expect(rows(all)).toHaveText(starts(['Team Space', 'Meet Recordings', 'Notes', 'Budget', 'Agenda', 'Roadmap', 'Zebra']));
    await expect(all.getByRole('button', { name: /Budget/ })).toContainText('Shared');
    await expect(all.getByRole('button', { name: /Notes/ })).not.toContainText('Shared');

    await page.getByTestId('distill-gdrive-files-filter-mine').click();
    await expect(rows(all)).toHaveText(starts(['Meet Recordings', 'Notes', 'Agenda', 'Zebra']));
    await page.getByTestId('distill-gdrive-files-filter-shared').click();
    await expect(rows(all)).toHaveText(starts(['Team Space', 'Budget', 'Roadmap']));
    await page.getByTestId('distill-gdrive-files-filter-all').click();

    await page.getByTestId('distill-gdrive-files-sort').selectOption('name');
    await expect(rows(all)).toHaveText(starts(['Meet Recordings', 'Team Space', 'Agenda', 'Budget', 'Notes', 'Roadmap', 'Zebra']));
    await page.getByTestId('distill-gdrive-files-search').fill('ro');
    await expect(rows(all)).toHaveText(starts(['Roadmap']));
  });

  test('CN-DISTILL-011: a schedule card opens its run history, and Edit opens the dialog with its name and timing', async ({ primary_user }) => {
    const { page } = primary_user;
    const state = {
      schedules: [schedule(nest.id)],
      runs: {
        dsch_e2e: [
          job(nest.id, { id: 'run-2', status: 'done', phase: 'done', done_steps: 8, nodes: [{ id: 'a', title: 'A' }, { id: 'b', title: 'B' }] }),
          job(nest.id, { id: 'run-1', status: 'failed', phase: 'failed', error: 'The site answered 500.' }),
        ],
      },
    };
    const writes = await serveSchedules(page, state);
    await page.goto('/distill?section=schedules');
    const card = page.getByTestId('distill-schedule-active');
    await expect(page.getByTestId('distill-schedule-runs')).toHaveCount(0);
    await card.getByTestId('distill-schedule-toggle').click();
    await expect(card.getByTestId('distill-schedule-toggle')).toHaveAttribute('aria-expanded', 'true');
    const runs = card.getByTestId('distill-schedule-run');
    await expect(runs).toHaveCount(2);
    await expect(runs.nth(0)).toContainText('2 drafts');
    await expect(runs.nth(1)).toContainText('The site answered 500.');
    await expect(runs.nth(0).getByRole('button', { name: 'Open' })).toBeVisible();

    await card.getByTestId('distill-schedule-edit').click();
    const dialog = page.getByTestId('distill-schedule-edit-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('#distill-edit-name')).toHaveValue('E2E weekly notes');
    await expect(dialog.locator('#distill-edit-kind')).toHaveValue('week');
    await expect(dialog.locator('#distill-edit-time')).toHaveValue('09:00');
    await expect(dialog.locator('#distill-edit-day')).toHaveValue('1');
    await dialog.locator('#distill-edit-name').fill('E2E notes, renamed');
    await dialog.getByTestId('distill-schedule-edit-save').click();
    await expect(dialog).toBeHidden();
    await expect(card).toContainText('E2E notes, renamed');
    expect(writes).toEqual(['PATCH /distill/schedules/dsch_e2e']);
    expect(state.patches).toEqual([{ name: 'E2E notes, renamed', at_time: '09:00', time_zone: 'Europe/London', weekday: 1 }]);
  });

  test('CN-DISTILL-012 (EX-4): a ph_did on a nest link leaves the address, and does not return after sign-in', { tag: ['@po-1898'] }, async ({ loginPage }) => {
    test.skip((primaryRole?.method || 'manual') !== 'manual', 'primary_user has no email and password sign-in.');
    const { page } = loginPage;
    await page.context().clearCookies();
    await page.goto(`/nest/${nest.id}?ph_did=0193abcd-ef01-7000-8000-123456789abc`);
    await expect(loginPage.emailInput).toBeVisible();
    await expect(page, 'the nest link waits for the sign-in').toHaveURL(/[?&]next=/);
    await expect(page).not.toHaveURL(/ph_did/);

    const addresses = [];
    page.on('framenavigated', (frame) => frame === page.mainFrame() && addresses.push(frame.url()));
    await loginPage.login(primaryRole.email, primaryRole.password);
    await expect(page.getByTestId('nest-setup'), 'the sign-in goes back to the nest').toBeVisible({ timeout: 30_000 });
    await expect(page).toHaveURL(new RegExp(`/nest/${nest.id}`));
    expect(addresses.filter((url) => url.includes('ph_did'))).toEqual([]);
  });

  /** Starts a distill from nest Setup. `answer(n)` is the response to the n-th read of its job; returns the read count. */
  async function distillFromSetup(page, answer) {
    const reads = { count: 0 };
    await page.route('**/onboarding/distill', (route) => route.fulfill({ status: 202, json: { mode: 'server', job: job(nest.id) } }));
    await page.route('**/onboarding/distill/e2e-job', (route) => route.fulfill(answer((reads.count += 1))));
    await page.goto(`/nest/${nest.id}?tab=setup`);
    await page.getByTestId('nest-setup-add-source').click();
    const panel = page.getByTestId('nest-setup-add-source-panel');
    await panel.getByLabel('Site or repo to distill').fill('https://github.com/acme/widgets');
    await panel.getByRole('button', { name: 'Distill', exact: true }).click();
    return reads;
  }

  test('CN-DISTILL-016: Delete for good asks in the app dialog: Cancel keeps the schedule, an error keeps the dialog open, and confirm deletes it', { tag: ['@po-2083'] }, async ({ primary_user }) => {
    const { page } = primary_user;
    const state = { schedules: [{ ...schedule(nest.id), status: 'deleted', enabled: false, deleted_at: new Date().toISOString(), next_due_at: null }] };
    const writes = await serveSchedules(page, state);
    let fail = false;
    await page.route(/\/distill\/schedules\/[^/]+$/, (route) =>
      fail && route.request().method() === 'DELETE' ? route.fulfill({ status: 500, json: { error: 'The server is restarting.' } }) : route.fallback());
    const native = [];
    page.on('dialog', (d) => { native.push(d.message()); void d.dismiss(); });
    await page.goto(`/distill?into=${nest.id}`);
    await page.getByTestId('distill-view-schedules').click();
    await page.getByTestId('distill-schedules-filter-deleted').click();
    const deleted = page.getByTestId('distill-schedule-deleted');
    const remove = deleted.getByRole('button', { name: 'Delete the schedule E2E weekly notes for good', exact: true });
    const dialog = page.getByTestId('distill-schedule-delete-dialog');
    const confirm = page.getByTestId('distill-schedule-delete-confirm');

    await remove.click();
    await expect(dialog).toContainText('E2E weekly notes');
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(deleted).toBeVisible();
    expect(writes, 'Cancel sends nothing').toEqual([]);

    fail = true;
    await remove.click();
    await confirm.click();
    await expect(page.getByText('The server is restarting.')).toBeVisible();
    await expect(dialog, 'an error keeps the dialog open').toBeVisible();

    fail = false;
    await confirm.click();
    await expect(dialog).toHaveCount(0);
    await expect(deleted).toHaveCount(0);
    expect(writes).toHaveLength(1);
    expect(native, 'no browser popup').toEqual([]);
  });

  const finished = () => job(nest.id, { status: 'done', phase: 'done', done_steps: 8, nodes: [{ id: 'distilled/acme/overview', title: 'Acme overview' }] });
  /** True when the job is read once more within 5 seconds. */
  const readAgain = (page) => page.waitForRequest('**/onboarding/distill/e2e-job', { timeout: 5_000 }).then(() => true, () => false);

  test('CN-DISTILL-013 (EX-8): nest Setup polls its distill while the person stays there, and stops when it is done', { tag: ['@po-1898'] }, async ({ primary_user }) => {
    const { page } = primary_user;
    const state = { job: job(nest.id), doneSeen: false };
    const reads = await distillFromSetup(page, () => {
      state.doneSeen = state.job.status === 'done';
      return { json: { job: state.job } };
    });
    await expect.poll(() => reads.count, { message: 'Setup reads the running job again and again', timeout: 15_000 }).toBeGreaterThan(1);

    state.job = finished();
    await expect.poll(() => state.doneSeen, { message: 'Setup sees the end of the job', timeout: 15_000 }).toBe(true);
    expect(await readAgain(page), 'a finished job is not read again').toBe(false);
    await expect(page.getByTestId('nest-setup-page')).toBeVisible();
  });

  test('CN-DISTILL-014 (EX-8): nest Setup keeps reading its distill through server errors until it is done, then stops', { tag: ['@po-1898'] }, async ({ primary_user }) => {
    test.slow();
    const { page } = primary_user;
    // Six errors: more than one read and its React Query retries (at most four requests).
    const errors = 6;
    const reads = await distillFromSetup(page, (n) => {
      if (n <= errors) return { status: 500, json: { error: 'The server is restarting.' } };
      return { json: { job: n === errors + 1 ? job(nest.id) : finished() } };
    });
    await expect.poll(() => reads.count, { message: 'Setup reads on after the errors, and sees the end of the job', timeout: 45_000 }).toBe(errors + 2);
    expect(await readAgain(page), 'a finished job is not read again').toBe(false);
    await expect(page.getByTestId('nest-setup-page')).toBeVisible();
  });

  test('CN-DISTILL-015 (EX-8): nest Setup stops reading a distill that the server does not know', { tag: ['@po-1898'] }, async ({ primary_user }) => {
    test.slow();
    const { page } = primary_user;
    const reads = await distillFromSetup(page, () => ({ status: 404, json: { error: 'Job not found.' } }));
    await expect.poll(() => reads.count, { message: 'Setup reads the job', timeout: 15_000 }).toBeGreaterThan(0);
    // A few retries are fine; reads that never pause are not.
    await expect.poll(() => readAgain(page), { message: 'Setup stops reading a job that is gone', timeout: 30_000 }).toBe(false);
    await expect(page.getByTestId('nest-setup-page')).toBeVisible();
  });
});
