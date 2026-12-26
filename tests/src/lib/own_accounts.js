/**
 * Accounts of a suite's own (suite.json: `"accounts": "own"`).
 *
 * The suites run side by side and share the two test accounts, and with them
 * everything the server keeps or counts per person: the 60 reads a minute of
 * GET /me/chat/unread, the nests they are on, what is unread for them. A suite
 * whose subject is one of those would test its neighbours too.
 *
 * Its `primary_user` and `secondary_user` are then two new people, made for
 * this worker. Only on the throwaway server of the e2e launcher: accounts are
 * not made on a deployed server, where the suite keeps the shared ones.
 */

import path from 'path';
import { randomUUID } from 'crypto';
import { CLOSE_WELCOME_PATH } from '../../e2e-server/lib.mjs';
import { mailSinkStatus } from './mail_sink_api.js';
import { samples } from './roles.js';
import logger from '../helper/logger/logger.js';

/** The answer's data; an error that names the step for any answer but a good one. */
async function must(what, response) {
  if (!response.ok()) throw new Error(`${what} answered ${response.status()}: ${(await response.text()).slice(0, 300)}`);
  return response.json();
}

/**
 * Put a new person behind each configured role, in this worker process only.
 * The role objects are changed in place, so a spec that holds one
 * (`samples.secondary_user`) reads the new person's address too.
 * @param {import('@playwright/test').APIRequest} request
 * @param {string} baseURL
 */
export async function useOwnAccounts(request, baseURL) {
  const { primary_user: admin } = samples;
  if (!admin) return; // no accounts configured: the suites skip
  const launcher = await mailSinkStatus();
  if (!launcher.present) {
    logger.info(`Shared accounts: ${launcher.reason}`);
    return;
  }
  const id = randomUUID().slice(0, 8);
  // The first shared account is the server admin, who may invite people.
  const inviter = await request.newContext({ baseURL, storageState: admin.path });
  try {
    for (const role of Object.values(samples)) {
      const email = `own-${role.alias.replace(/_/g, '-')}-${id}@example.com`;
      const { temporary_password: password } = await must(`POST /auth/invite (${email})`, await inviter.post('/auth/invite', { data: { email } }));
      const person = await request.newContext({ baseURL });
      try {
        await must(`POST /auth/login (${email})`, await person.post('/auth/login', { data: { email, password } }));
        await must(`POST ${CLOSE_WELCOME_PATH} (${email})`, await person.post(CLOSE_WELCOME_PATH, { data: {} }));
        const file = path.join(path.dirname(role.path), `${role.alias}-${id}.json`);
        await person.storageState({ path: file });
        Object.assign(role, { email, password, path: file });
      } finally {
        await person.dispose();
      }
    }
  } finally {
    await inviter.dispose();
  }
}
