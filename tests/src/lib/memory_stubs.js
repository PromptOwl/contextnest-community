/**
 * Memory Stubs — forced Memory screen states.
 *
 * Loading skeletons (the list answers too fast to observe), a refresh that
 * fails after a good load, and digest-pane failures cannot be arranged on a
 * shared server. They are answered here, at the network boundary, with the
 * response shapes of the PRD's public interfaces (section 12.2). The UI under
 * test is real.
 */

const pathOf = (url) => {
  try {
    return new URL(url).pathname;
  } catch {
    return '';
  }
};

/** A Forget row as GET /nests/:nest/memory returns it (PRD 12.2). */
export function forgetRow(over = {}) {
  return {
    id: 'f1', name: 'Superseded pricing notes', owner: { name: 'Dana Whitfield' }, cadence: 'Weekly · Mondays 06:00', state: 'active', state_lines: [],
    last_run: { at: '2026-12-14T06:00:00Z', status: 'ok', due: 130, judged: 10, lines: 9, reviewer: 'Marcus Lee', cost_usd: 0.21 },
    next_run: '2026-12-21T06:00:00Z', proposals_this_month: 9, approved: 0, decided: 0, approved_display: '–', cost_this_month_usd: 0.5,
    backlog: 120, backlog_display: '120 waiting · Drains at the review budget · about 5 weeks · $0 while waiting',
    autopilot: { on: false, since: null, dropped_at: null }, ...over,
  };
}

/** A Learn row (PRD 12.2). */
export function learnRow(over = {}) {
  return {
    id: 'l1', name: 'Keep meeting captures current', type: 'keep_current', creator: { name: 'Dana Whitfield' }, owner: { name: 'Dana Whitfield' }, cadence: 'After each capture',
    state: 'active', state_lines: [], last_run: null, next_run: null, proposals_this_month: 14, approved: 12, decided: 14, approved_display: '12 of 14',
    cost_this_month_usd: 2.41, source_nest_name: null, can_pause: true, can_run: true, ...over,
  };
}

/** The fixture's Memory response (examples.md fixture), as the owner (a manager) sees it.
 *  `can_change_budget` / `can_change_cap` are not in the PRD (questions.md Q26). */
export function fixtureMemory() {
  return {
    settings: { weekly_review_budget: 25, used_this_week: 9, left_this_week: 16, week_resets_at: '2026-12-21T00:00:00Z', cost_cap_usd: 40, cost_this_month_usd: 3.2, can_change_budget: true, can_change_cap: true },
    strip: {},
    learn: [learnRow(), learnRow({ id: 'l2', name: 'Weekly pricing distill', type: 'distill', creator: { name: 'Priya Shah' }, cost_this_month_usd: null, can_pause: true, can_run: false })],
    forget: [
      forgetRow(),
      forgetRow({ id: 'f2', name: 'Expired review_by dates', cost_this_month_usd: 0.09, backlog: 0, backlog_display: '–' }),
      forgetRow({ id: 'f3', name: 'Meeting notes older than 180 days', cost_this_month_usd: 0.2, backlog: 0, backlog_display: '–' }),
      forgetRow({ id: 'f4', name: 'Customer contacts who have left', last_run: null, proposals_this_month: null, cost_this_month_usd: 0, backlog: null, backlog_display: '–' }),
    ],
  };
}

/**
 * Answer GET /nests/:nestId/memory. `mode`: 'pending' never answers (skeleton),
 * 'error' answers 500, 'ok-then-error' answers the fixture once and 500 after,
 * or a response body.
 */
export async function stubMemory(page, nestId, mode = fixtureMemory()) {
  const state = { calls: 0 };
  await page.route((url) => pathOf(url) === `/nests/${nestId}/memory`, async (route) => {
    state.calls++;
    if (mode === 'pending') return; // never fulfilled: the request stays open
    if (mode === 'error' || (mode === 'ok-then-error' && state.calls > 1)) return route.fulfill({ status: 500, json: { error: 'internal', message: 'boom' } });
    return route.fulfill({ json: mode === 'ok-then-error' ? fixtureMemory() : mode });
  });
  return state;
}

/** An 8-line Forget digest (EX-3.1) as a document_archive deletion request. */
export function digest(over = {}) {
  const line = (i, verdict, title) => ({ id: `line-${i}`, node_id: `nodes/pricing/n${i}`, verdict, title, path: '/pricing', reason: 'Superseded by "Q4 2026 pricing".', newer_node_id: 'nodes/pricing/q4-2026-pricing', ticked: true });
  return {
    id: 'dr-1', kind: 'document_archive', status: 'open', rule_name: 'Superseded pricing notes',
    headline: 'This rule proposes retiring 5, refreshing 2 and merging 1.', routed_as: 'Came to you as steward of /pricing',
    lines: [
      line(1, 'retire', 'Q3 2026 pricing — Standard and Growth tiers'), line(2, 'retire', 'Partner discount sheet (2025)'), line(3, 'retire', 'Old price calculator notes'),
      line(4, 'retire', 'Pilot pricing — Northwind Labs'), line(5, 'retire', 'Bundle pricing — 2025 launch'), line(6, 'refresh', 'Pricing objection handling'),
      line(7, 'refresh', 'Enterprise tier FAQ'), line(8, 'merge', 'Discount approval matrix (2025)'),
    ],
    ...over,
  };
}

/** Answer the digest's deletion-request reads; `detail`: 'pending' | body. `decide`: 'error' | body. */
export async function stubDigest(page, { detail = digest(), decide = 'error' } = {}) {
  const state = { decides: 0 };
  await page.route((url) => /\/deletion-requests/.test(pathOf(url)), async (route, request) => {
    if (request.method() === 'POST' && /\/decide$/.test(pathOf(request.url()))) {
      state.decides++;
      if (decide === 'error') return route.fulfill({ status: 500, json: { error: 'internal' } });
      return route.fulfill({ json: decide });
    }
    if (detail === 'pending') return;
    return route.fulfill({ json: { requests: [detail], request: detail } });
  });
  return state;
}

/** Answer GET /control-room/memory: 'pending' then, after `release()`, 500. */
export async function stubControlRoomMemory(page) {
  let release;
  const gate = new Promise((r) => (release = r));
  await page.route((url) => pathOf(url) === '/control-room/memory', async (route) => {
    await gate;
    return route.fulfill({ status: 500, json: { error: 'internal' } });
  });
  return { release: () => release() };
}
