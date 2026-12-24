/**
 * Mail journey: the emails that bring a person in — CN-JRNY-002
 *
 * One story through the email that brings a person in and the review that
 * then waits for them, on one server, with nothing stubbed between the app and the SMTP socket:
 *
 *   server admin    invites a person by email from Teammates
 *   invited member  gets one email, opens its link and signs in with the
 *                   password it carries
 *   nest owner      makes them the nest's reviewer and asks for a review
 *   reviewer        finds the review in My Work (no email at the event: a
 *                   "needs you" email goes out when its 15-minute window
 *                   closes, PO-1936), opens the document by its link and
 *                   publishes it (Publish since #769; the stored review status
 *                   is still `approved`)
 *
 * PO-1811 upgrades nodemailer (address parsing, the envelope, header encoding
 * and the transport), so this is the journey e2e for EX-3. The REST-level
 * twin, test/email-delivery-real-smtp.test.ts, closes the window and checks
 * the review email itself: one per reviewer, with a link to the document.
 *
 * Conventions
 * -----------
 * - The mail is read from the e2e launcher's SMTP sink
 *   (tests/e2e-server/smtp-sink.mjs, served on GET /mail by
 *   tests/e2e-server/start.mjs) through tests/src/lib/mail_sink_api.js.
 *   Where the launcher runs (the PR build, `npm run regression:local`) the
 *   sink is part of the server under test and its absence fails the test;
 *   against a deployed server there is no way to read its mail, so it skips.
 * - primary_user is the server admin and the nest's owner. The invited person
 *   is a new account (an AUTO_ address at example.com), removed at the end.
 * - The UI is driven where a person acts (Teammates, the sign-in form, the
 *   emailed links, Publish); the nest, the steward role and the review request
 *   are preconditions and go through REST.
 * - The nest is an AUTO_ name in the entity registry and is deleted after the
 *   test; the owner's inbox is settled for this nest only.
 */

import { test, expect } from '../../src/lib/base_test.js';
import { samples } from '../../src/lib/roles.js';
import LoginPage from '../../src/page_factory/auth/login_page.js';
import DocumentReviewPage from '../../src/page_factory/app/document_review_page.js';
import { mailSinkStatus, messagesTo } from '../../src/lib/mail_sink_api.js';

const ownerRole = samples.primary_user ?? null;

/** A write, or a mail on its way, can take seconds on a shared server. */
const WRITE = { timeout: 60_000 };

test.describe('Mail journey', { tag: ['@regression', '@area-keys-connect-and-headless', '@area-nest-home-and-information-architecture', '@area-public-links-and-reader', '@area-retrieval-visibility', '@area-review-and-approval', '@area-sharing-visibility-and-access', '@journey-agent', '@journey-invited-member', '@journey-nest-owner', '@journey-reviewer', '@journey-server-admin'] }, () => {
  test.skip(!ownerRole, 'primary_user is not configured. See tests/env.template.');

  // Undo steps for this test, run newest first, whatever happened.
  const cleanups = [];
  test.afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()().catch(() => {});
    }
  });

  test('CN-JRNY-002 EX-3 an invited person signs in from the emailed link and password, and a reviewer finds the review in My Work and publishes it', { tag: ['@po-1811'] }, async ({
    primary_user,
    commonFunction,
    browser,
  }) => {
    test.setTimeout(5 * 60_000);
    const sink = await mailSinkStatus();
    test.skip(!sink.present, `The mail of the server under test cannot be read here: ${sink.reason}`);

    await primary_user.initialize();
    const owner = primary_user.newDocumentApi;
    test.skip(!(await owner.isServerAdmin()), 'primary_user is not a server admin, so it cannot invite.');
    test.skip(!(await owner.canCreateNests()), 'This account may not create nests here.');
    const baseURL = test.info().project.use.baseURL;
    const email = `${commonFunction.generateEntityName('po1811-mail').toLowerCase()}@example.com`;
    const teammate = async () =>
      ((await owner.expectOk('GET', '/auth/teammates')).teammates ?? []).find((t) => (t.email ?? '').toLowerCase() === email);
    cleanups.push(async () => {
      const row = await teammate();
      if (row) await owner.request('DELETE', `/auth/users/${row.id}`);
    });

    let password = '';
    let signInLink = '';
    /** @type {import('@playwright/test').Page} */
    let person;

    await test.step('server admin: invites a person by email from Teammates', async () => {
      const tm = primary_user.teammatesPage;
      await tm.goto();
      await tm.openInvite();
      await tm.inviteEmail.fill(email);
      await tm.inviteSubmit.click();
      await expect(tm.resultDialog).toBeVisible(WRITE);
      password = (await tm.resultPassword.first().innerText()).trim();
      expect(password.length, 'the temporary password shown to the admin').toBeGreaterThan(0);
      await tm.resultDone.click();
      expect((await teammate())?.is_invited, 'the account waits to be claimed').toBeTruthy();
    });

    await test.step('invited member: gets one email with the password and a sign-in link', async () => {
      await expect.poll(async () => (await messagesTo(email)).length, { ...WRITE, message: `an email to ${email}` }).toBeGreaterThan(0);
      const mails = await messagesTo(email);
      expect(mails.map((m) => m.subject), 'emails to the invited person').toHaveLength(1);
      const [invite] = mails;
      // To them alone, with the password the admin was shown.
      expect(invite.envelopeTo.map((a) => a.toLowerCase())).toEqual([email]);
      expect(invite.to.toLowerCase()).toContain(email);
      expect(invite.text, 'the email carries the temporary password').toContain(password);
      // And a link to this server that names them.
      signInLink = invite.links.find((l) => new URL(l).searchParams.get('invite') === email) ?? '';
      expect(signInLink, `links in the email: ${invite.links.join(', ')}`).not.toBe('');
      expect(new URL(signInLink).origin).toBe(new URL(baseURL).origin);
    });

    await test.step('invited member: opens the emailed link and signs in with the emailed password', async () => {
      const context = await browser.newContext({ baseURL });
      cleanups.push(() => context.close());
      person = await context.newPage();
      await person.goto(signInLink);
      const login = new LoginPage(person);
      await login.emailInput.waitFor({ state: 'visible', ...WRITE });
      await login.login(email, password);
      await expect(person.getByTestId('user-menu-trigger').first()).toBeVisible(WRITE);
      // Stored: the account is claimed.
      expect((await teammate())?.is_invited, 'the account is claimed after sign-in').toBeFalsy();
    });

    let nest;
    let doc;
    const title = 'PO1811 release plan';
    await test.step('nest owner: makes them the reviewer and asks for a review', async () => {
      nest = await owner.createNest(commonFunction.generateEntityName('po1811-mail-review'), 'Mail journey (safe to delete)');
      cleanups.push(() => owner.deleteCreatedNests());
      cleanups.push(() => owner.settleNotificationsFor(nest.id));
      // Reviewer is a paid seat: the admin confirms the billing change, as the Stewards dialog asks.
      const steward = await owner.page.request.post(`/nests/${nest.id}/stewards`, {
        data: { scope: 'nest', users: [{ email, role: 'reviewer' }] },
        headers: { 'X-Confirm-Billing': 'true' },
        ...WRITE,
      });
      expect(steward.status(), `make ${email} the nest's reviewer: ${await steward.text()}`).toBe(201);
      await owner.requireReview(nest.id);
      doc = await owner.createDocument(nest.id, { title, content: `# ${title}\n\nShip on Friday.\n` });
      await owner.submitForReview(nest.id, doc.id, 'Ready for a look.');
      await expect.poll(async () => (await owner.latestReview(nest.id, doc.id))?.status ?? null, WRITE).toBe('pending');
    });

    await test.step('reviewer: the review waits in My Work, and no email went out at the event', async () => {
      const waiting = async () => {
        const res = await person.request.get('/me/notifications?unread=true', WRITE);
        expect(res.status()).toBe(200);
        return ((await res.json()).notifications ?? []).filter((n) => n.nest_id === nest.id && n.kind === 'review_requested');
      };
      await expect.poll(async () => (await waiting()).length, { ...WRITE, message: `a review request in ${email}'s inbox` }).toBe(1);
      // Only the invite has been mailed to them.
      expect((await messagesTo(email)).map((m) => m.subject), 'emails to the reviewer').toHaveLength(1);
    });

    await test.step('reviewer: opens the document by its link and publishes it', async () => {
      const review = new DocumentReviewPage(person);
      await review.openLink(`/?nest=${nest.id}&doc=${encodeURIComponent(doc.id)}`);
      await expect(review.title).toContainText(title);
      // The link lands on the review: the reviewer's decision is on screen.
      await expect(review.publishButton).toBeVisible(WRITE);
      await expect(review.rejectButton).toBeVisible();
      await review.publish();
      // Stored: the review is approved (Publish is the approval).
      await expect.poll(async () => (await owner.latestReview(nest.id, doc.id))?.status ?? null, WRITE).toBe('approved');
    });
  });
});
