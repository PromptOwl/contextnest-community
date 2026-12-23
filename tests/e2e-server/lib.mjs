// @ts-check

/**
 * The pure parts of the e2e server launcher (start.mjs): what the server is
 * started with, what the license check is answered with, and who is seeded.
 * Kept apart so test/e2e-server.test.ts can check them without starting anything.
 */

/** Feature switches turned on for the server under test, so no suite skips for "off here". */
export const FEATURE_ENV = Object.freeze({
  FEATURE_WORKFLOW_PLANE: 'true',
  FEATURE_METACOGNITION: 'true',
  FEATURE_SURFACES: 'true',
  FEATURE_SURFACES_TEAMS: 'true',
  EXPERIMENTAL_DOC_STREAM: 'true',
  EXPERIMENTAL_DOC_PINS: 'true',
  EXPERIMENTAL_AGENT_STREAM: 'true',
  HOOTIE_ENABLED: 'true',
});

/**
 * People added to the server's directory besides the two test accounts.
 * qa-viewer stays on the free seat: the suites pick it first when they want to
 * see the "this gives someone a billed role" step.
 */
export const FREE_SEAT_PEOPLE = Object.freeze(['qa-viewer@example.com']);
/** These already hold a paid seat, so granting them a role asks nothing. */
export const PAID_SEAT_PEOPLE = Object.freeze(['qa-editor@example.com', 'qa-reviewer@example.com']);
export const DIRECTORY_PEOPLE = Object.freeze([...FREE_SEAT_PEOPLE, ...PAID_SEAT_PEOPLE]);

/**
 * Closes the welcome screen for the signed-in account (what its Skip button
 * calls). The launcher calls it for each test account, so their dashboard is
 * the nest list whether or not they own a nest.
 */
export const CLOSE_WELCOME_PATH = '/onboarding/dismiss';

/** The standing nest that gives the seeded people a paid seat. No AUTO_ prefix: the orphan sweep keeps it. */
export const SEATS_NEST_NAME = 'E2E seats (seeded, keep)';

/** Loaded into the server under test before its own code. A file URL, so a path with spaces works. */
export const KEEP_ALIVE_MODULE = new URL('./keep-alive.mjs', import.meta.url).href;

/**
 * Read the launcher's settings from the environment.
 * The two accounts are the same variables Playwright reads (tests/env.template),
 * so the seed and the specs cannot disagree.
 * @param {Record<string, string | undefined>} env
 */
export function readSettings(env) {
  const port = Number(env.E2E_SERVER_PORT || 3838);
  const licensePort = Number(env.E2E_LICENSE_PORT || 4010);
  const smtpPort = Number(env.E2E_SMTP_PORT || 4025);
  const accounts = [
    { email: env.TEST_ACCOUNT1_USER, password: env.TEST_ACCOUNT1_PW, name: 'E2E Admin' },
    { email: env.TEST_ACCOUNT2_USER, password: env.TEST_ACCOUNT2_PW, name: 'E2E Member' },
  ].filter((a) => a.email || a.password);

  if (!accounts[0]?.email || !accounts[0]?.password) {
    throw new Error('TEST_ACCOUNT1_USER and TEST_ACCOUNT1_PW are required: the first account is the server admin.');
  }
  for (const a of accounts) {
    if (!a.email || !a.password) throw new Error('Each test account needs both _USER and _PW.');
  }
  return {
    port,
    licensePort,
    smtpPort,
    baseUrl: `http://127.0.0.1:${port}`,
    licenseUrl: `http://127.0.0.1:${licensePort}`,
    dataRoot: env.E2E_DATA_ROOT || null,
    scriptedModel: env.E2E_SCRIPTED_MODEL !== 'false',
    accounts: /** @type {Array<{email: string, password: string, name: string}>} */ (accounts),
    serverCommand: (env.E2E_SERVER_CMD || 'node dist/index.js').split(' ').filter(Boolean),
  };
}

/**
 * Environment for the server under test: a fresh SQLite data folder, key auth,
 * every feature switch on, and nothing that reaches outside the machine.
 * @param {ReturnType<typeof readSettings>} settings
 * @param {string} dataRoot
 * @param {string} [nodeOptions] NODE_OPTIONS already set for the launcher; kept.
 */
export function serverEnv(settings, dataRoot, nodeOptions = '') {
  return {
    // Idle connections outlive the pause between a spec's API calls (keep-alive.mjs).
    NODE_OPTIONS: `${nodeOptions} --import ${KEEP_ALIVE_MODULE}`.trim(),
    // The server does not read a .env file (src/config.ts). A checkout .env
    // would replace DATA_ROOT and PORT and send the run to the dev database.
    E2E_SERVER: '1',
    PORT: String(settings.port),
    DATA_ROOT: dataRoot,
    DB_DRIVER: 'sqlite',
    AUTH_MODE: 'key',
    MANUAL_SIGN_IN: 'open',
    NEST_CREATION: 'everyone',
    PUBLIC_BASE_URL: `http://localhost:${settings.port}`,
    // The license check goes to the launcher's own endpoint, never to PromptOwl.
    PROMPTOWL_KEY: 'pk_e2e_local_server',
    PROMPTOWL_API_URL: settings.licenseUrl,
    TELEMETRY_ENABLED: 'false',
    // Mail goes to the launcher's sink, which discards it. With mail set up the
    // server writes its message log and shows the mail-dependent UI.
    SMTP_URL: `smtp://127.0.0.1:${settings.smtpPort}`,
    NOTIFY_EMAIL_FROM: 'e2e-server@example.com',
    DRIFT_SCAN_INTERVAL_MS: '0',
    // Hootie answers from scripts (src/hootie/scripted-model.ts), never a real
    // model: specs store a message's turns with POST /hootie/script. Test only;
    // a server with NODE_ENV=production refuses to start with it.
    // E2E_SCRIPTED_MODEL=false starts the server with no model (Hootie's no-key screens).
    HOOTIE_SCRIPTED_MODEL: settings.scriptedModel === false ? 'false' : 'true',
    ...FEATURE_ENV,
  };
}

/**
 * The answer to the server's license check: a valid enterprise license owned by
 * the first test account, which makes that account the server admin.
 * @param {string} ownerEmail
 */
export function licenseAnswer(ownerEmail) {
  return {
    valid: true,
    tier: 'enterprise',
    org: 'E2E (local server)',
    limits: { maxNests: 0, maxUsers: 0, plan: 'enterprise', maxAccountOwners: null, maxSubscribers: null },
    suspended: false,
    owner_email: ownerEmail,
  };
}
