# PRD: Approvals and Notifications in Slack

**Status:** Proposed. Requirements agreed 2026-12-08. Two product sign-offs are still needed (§12). · **Owner:** Qaish · **Builds on:** Surfaces (the Nest Slack app), governance review flow, `STEWARDSHIP.md`

## 1. Problem

A draft submitted for review from the web app, MCP (`context_submit_review`), `ctx push`, an agent or an org contributor never reaches its reviewers in Slack. They hear about it by email, by an in-app notification if they watch the document, or by a line in a team channel from the server-wide Slack webhook. That line has no buttons and isn't addressed to anyone. Reviewers who live in Slack have to switch to the web app to act.

The Nest Slack app can already send DMs, handle button clicks and link a Slack user to a ContextNest account, but:

- Approve and Reject buttons exist only for drafts Nest captured from a Slack channel. They post as cards in that channel.
- Linking only happens from inside Slack: clicking a button, DMing the bot, or opening App Home. The web app has nowhere to connect Slack or see your link.
- Linking works by matching emails. When a person's Slack email differs from their ContextNest email, the link goes to an admin to review.

## 2. Goals / Non-goals

**Goals**

1. A person who can approve a draft gets it in Slack as a DM, and can approve it, send it back or reject it there.
2. Each person connects their own Slack account from the web app with "Sign in with Slack", the same way the platform's Google Drive plugin connects a Google account.
3. The other yes/no decisions in a nest work the same way: access requests, delete and archive requests, and held agent writes.
4. Nothing from a nest reaches anyone who can't read it, in shared channels included.

**Non-goals (this release)**

- Microsoft Teams.
- Edit & approve, bulk approve, or showing document text or diffs in Slack.
- Personal notifications other than verdicts, asking the nest, search, and saving messages from Slack. These are later phases (§13).
- Any change to who may approve. Slack is one more way to call the same governance operations.
- Engine changes. Everything here is community-side: notifications, Surfaces, UI.

## 3. What this builds on

| Piece | Where | Used for |
|---|---|---|
| Review flow and approve gate | `src/governance/review-service.ts` (`submitForReview`, `approve`, `reject` with `kind: "changes" \| "reject"`), `canUserApprove` in `stewardship-service.ts` | Every Slack action calls these |
| Reviewer email at submit | `submitForReview`: reviewer stewards from `resolveStewardsForNode`, minus the submitter | The DM recipient list (A2) |
| SLA escalation | `src/governance/review-sla.ts` | Overdue reminders (A6) |
| Other decisions | `decideAccessRequest` (`access-request-service.ts`), `requestDeletion` / `declineDeletion` and `context_resolve_deletion`, `confirmPendingPush` / `rejectPendingPush` (`nests/push-confirmation-service.ts`) | §H |
| Slack app, bot token, interactivity, App Home, `/nest` | `src/surfaces/adapters/slack/*` | Sending DMs and handling clicks |
| Identity links | `surface_identity_links`, `src/surfaces/services/identity-service.ts` | Who a Slack user is in ContextNest |
| Install OAuth | `startOAuth` and `/oauth/callback` in `src/surfaces/adapters/slack/routes.ts` (one-time state bound to the browser session in `surface_oauth_states`, 10 minutes). The installer is already linked here (`completeInstallerLink`). | The Connect Slack sign-in (D2) |
| OpenID Connect client | `src/auth/oidc.ts`: `discover()`, ID-token checks against the provider's keys with `jose` (issuer, audience, nonce, expiry), PKCE | Checking Slack's ID token (D2) |
| The checks that decide whether Nest may post nest text in a channel | `src/surfaces/core/guard.ts` (`surface_ok`) | Shared channels (§G) |
| Message log | `src/notify/outbound-log.ts` | Recording each DM |

## 4. Review requests by DM (A)

- **A1.** When a document is submitted for review in a governed nest, each eligible reviewer with a linked Slack account (D9) gets a DM from the Nest app. This applies to every source: the editor, REST, `context_submit_review`, `ctx push`, agents and org contributors.
- **A2.** Eligible means the same people the reviewer email reaches today: every active reviewer steward resolved for the document (document, tag and nest scope), or the nest owner when none resolve. That list is then filtered by `canUserApprove` and by whether the person can open the document. Never the submitter, an agent or a service user.
- **A3.** The message shows the nest name, document title, folder, version, the submitter, their note, the priority, and a Prime badge if the document is prime. No document text. Buttons: **Approve**, **Request changes**, **Reject**, **Open in ContextNest**.
- **A4.** Request changes and Reject open a Slack dialog with a required note, as in the web app. Request changes calls `reject` with `kind: "changes"`, and Reject calls it with `kind: "reject"`. Edit & approve stays in the web app, through the Open button.
- **A5.** Drafts Nest captured from Slack are skipped, because they already have a card in their channel.
- **A6.** When a review escalates (SLA), people already DM'd get an "Overdue" reply in the same thread. Anyone reached for the first time, such as the owner at the last step, gets a new DM.

## 5. Acting from Slack (B)

- **B1.** A click acts as the linked ContextNest user, through `approve` and `reject` in review-service. Every rule applies unchanged: authors can't approve their own work, prime documents, admin-only folders, structure rules. Permission is checked again at click time.
- **B2.** A button acts only on the version it was sent for. If the author has edited the submission since, the click is refused and the message changes to "Updated to vN. Review again".
- **B3.** If the review was already decided or withdrawn, the click changes nothing and the message says who decided it and when.
- **B4.** A click is accepted only from the install's workspace and from the recipient's own DM with the bot. Links made with Connect Slack (D4) skip the "Is this you?" check. It still applies to email-matched links.
- **B5.** Every decision is recorded with the Slack user ID, as `surface_commits` does today, and the version history records the client as `slack`.

## 6. Keeping messages current (C)

- **C1.** When a review is approved, sent back, rejected or withdrawn, from anywhere, every reviewer DM for it updates in place. The buttons are removed, and the message shows the outcome, who decided and when.
- **C2.** The submitter, if linked, gets a DM with the decision and the reviewer's note. This mirrors today's in-app and email verdicts.
- **C3.** If one person would get more than 5 requests within 2 minutes (a bulk submit or `ctx push`), they get one summary DM instead, linking to My Work.

## 7. Connecting Slack (D)

Connect Slack follows the Google Drive plugin's connected-account model (`docs/platform/plugins/google-drive` in the PromptOwl Documents nest).

| Google Drive plugin | Connect Slack |
|---|---|
| Admin sets up the Google OAuth client | The server's existing Slack app (its keys are in Control room → Setup). No new admin secrets. |
| The plugin declares `oauth: { provider: "google" }` | Built into this server, which runs no plugins. The provider is Sign in with Slack (OpenID Connect). |
| The person clicks Connect and signs in to Google | The person clicks Connect Slack and signs in to Slack |
| Scope `drive.readonly` | `openid email profile`: only who they are |
| Keeps a token to read Drive as the person | Keeps no token. The bot sends the DMs, so the user token is revoked right after sign-in. |
| A service account when nobody is connected | Existing links (the installer's, email-matched links made on card clicks, links an admin approved) still count |
| Disconnect revokes access | Disconnect removes the link at once |

- **D1. Account page → Slack card.** It shows when a Slack workspace is connected to the server. It has three states:
  - **Not connected:** a **Connect Slack** button.
  - **Connected:** "Connected as @name in Workspace since date", an on/off switch for Slack notifications, and **Disconnect**.
  - **Needs reconnecting** (an admin revoked the link, or the workspace was disconnected): **Reconnect**.
- **D2. Sign-in.** Connect Slack sends the person to `https://slack.com/openid/connect/authorize` with:
  - `scope=openid email profile`;
  - `team=<the install's workspace ID>`, so someone already signed in to that workspace skips Slack's consent screen;
  - `state`, `nonce`, and a PKCE `code_challenge`.

  The person must already be signed in to ContextNest in that browser. The state is single use, lasts 10 minutes, and is bound to that browser session and user, as in the install flow. This is a separate sign-in from the app install, because Slack refuses to combine Sign in with Slack scopes with any other scopes (`invalid_scope`).

  The code is exchanged with `openid.connect.token`, passing the client ID and secret, the `code_verifier` and the same `redirect_uri`. The ID token is checked with the existing OpenID Connect client (`src/auth/oidc.ts`, issuer `https://slack.com`): signature against Slack's published keys (RS256), issuer, audience (the app's client ID), expiry and nonce.
- **D3. Checks on return.** The server reads the Slack user ID (`sub`, also `https://slack.com/user_id`) and the workspace ID (`https://slack.com/team_id`) from the ID token. The token has no Enterprise ID, so that comes from the bot's `users.info`. The server then links that Slack user to the signed-in ContextNest user.
  - The workspace must be one this server is connected to. Otherwise: "This Slack workspace isn't connected to ContextNest", and nothing is linked. This check is required, not optional: Slack treats `team` only as a hint and can sign the person in to another workspace without telling the app.
  - Bots, deactivated users, guests and people outside the organization (Slack Connect) are refused. This is the same rule email matching uses (`identity-rules.ts` condition 2), checked with the bot's `users.info`.
  - The emails don't have to match. Signing in to both accounts proves it's the same person. The Slack email is saved on the link.
  - If that Slack user is already linked to another ContextNest account, the link is refused with "ask an administrator".
  - If this person is already linked to another Slack user in that workspace, both accounts are shown and they can replace the old link, which is then revoked.
- **D4.** The link is recorded as method `oauth`, already confirmed.
- **D5.** No Slack user token is kept. After reading who the person is, the server calls `auth.revoke` with the user token, which Slack documents as the way to sign someone out of a Sign in with Slack app. No refresh token is requested or stored. Nothing secret is stored per person.
- **D6.** After connecting, the bot DMs a welcome: "You're connected. Review requests for the nests you review will come here." It says how to turn them off. The existing "your account was linked" email still goes out.
- **D7.** Every "link your account" prompt starts this flow:
  - the App Home "Link my account" button;
  - the prompt an unlinked person gets after clicking a button on a channel card;
  - the prompt someone gets when they DM the bot before linking;
  - "Get review requests in Slack" in the review email and on My Work.

  The email-matched `/link/:token` page is no longer issued for new links. Existing links keep working.
- **D8.** Disconnecting, from the Account page or the App Home "Unlink" button, takes effect at once. DMs stop, and open DMs change to "No longer connected". Admins can still list and revoke links (Surfaces links), and the person is told.
- **D9.** DMs go to anyone with an active link, by any method, so installers and existing users aren't asked to link again.
- **D10.** Email matching when someone clicks a channel card (drafts captured from Slack) stays as it is.

## 8. Settings and limits (E)

- **E1.** New admin setting in Surfaces settings: "Send approvals to people in Slack". On by default when a workspace is connected.
- **E2.** Each person can turn it on or off on the Account page and in App Home. Email keeps working as it does now.
- **E3.** Sending never slows down or fails the action. It runs in the background after the node lock is released, as the existing notifications do. Each DM is written to the message log, and failures are logged there.
- **E4.** Private personal nests only notify their owner. Calls to Slack go through `slackCall` and respect its rate limits.
- **E5.** This needs the Nest Slack app and the Surfaces feature. Surfaces needs `FEATURE_SURFACES`, the workflow plane and metacognition switched on, and AUTH_MODE=key. That dependency is accepted for this release.

## 9. Slack app changes (F)

- **F1.** The manifest does **not** get `openid`, `email` or `profile`. Slack's Sign in with Slack setup asks only for a Redirect URL, and the scopes are requested in the sign-in link. `oauth_config.scopes.user` lists the user scopes requested *at install*, and Slack refuses an install that mixes Sign in with Slack scopes with other scopes. The manifest keeps "no user scopes" (Surfaces PRD §5.4). See S2 for the short-lived token the sign-in creates.
- **F2.** The sign-in returns to `/surfaces/slack/oauth/callback/connect`. Slack accepts a `redirect_uri` that is a subdirectory of a configured Redirect URL, and the install's `/surfaces/slack/oauth/callback` is already configured. Keeping the install and the person's sign-in on separate routes keeps the two flows apart.
- **F3.** Existing servers need no Slack app change and no reinstall: no scopes change and the redirect URL is already configured. This needs confirming once in a real workspace (§12).
- **F4.** Works for both the server's own Slack app and a customer-owned app. A Slack app that isn't publicly distributed can only be authorized in the workspace that owns it (`invalid_team_for_non_distributed_app`). That is the same limit the install has, so Connect works wherever the install works.

## 10. Shared channels (G)

There are two kinds of shared channel: channels shared with another company (Slack Connect), and channels shared between workspaces of one Enterprise Grid organization. The app treats both as external (`channels.ts:75`), and this release keeps that.

The rule: nothing from the nest is posted in a shared channel, anything your people do there happens privately, and outside people get nothing and can't start anything.

Already true today, and kept:

- Nest text is never posted (`surface_ok` is always false), so cards show a generic title.
- Nothing is captured unless an admin turns external capture on for that channel. Messages written by outside people or guests are never read.
- Only members of the home workspace can press buttons, and outside people can't link.

For the features in this PRD and the later phases:

- **G1.** Approval DMs and notifications are always DMs to home-workspace members, never posts in a channel.
- **G2.** Ask the nest and search (later phase): in a shared channel the answer always goes by DM, with a note only the asker sees. Outside people get the same private refusal.
- **G3.** Link previews, if ever added, are never shown in shared channels.
- **G4.** Save to nest (later phase): messages written by outside people are refused. The draft records that it came from a shared channel, and the confirmation is private.
- **G5. Fixes for existing behaviour:**
  - The disconnect notice says "by an administrator" in shared channels instead of the admin's name or email (`lifecycle-service.ts:216`).
  - Webhook setup (the server-wide webhook and per-nest webhook connectors) warns: "Don't point this at a channel shared with another company." Review lines carry titles, submitter emails and notes, and the server can't tell from the URL whether a channel is shared.

## 11. Other decisions in Slack (H)

These use the same DM, buttons, in-place updates and rules as A–C.

| Decision | Who gets the DM (today's notification list) | Buttons | Calls |
|---|---|---|---|
| Access request | Nest owner and admins (`nestAdminEmails`), minus the requester. Clicks are re-checked with `canDecideAccessRequests`. | Approve / Deny (with an optional note) | `decideAccessRequest` (`context_resolve_access_request`) |
| Delete or archive request | Nest owner and admins (`nestAdminEmails`), minus the requester | Delete or Archive / Decline (with a required note) | The `context_resolve_deletion` path (`delete` / `decline`) |
| Agent write held for confirmation | Nest owner and reviewer stewards (`notifyPendingPush`), minus the submitter | Confirm / Discard, and Open in ContextNest | `confirmPendingPush` / `rejectPendingPush`, re-checked with `canConfirmPush` / `canRejectPush` |

- **H1.** App Home's "My pending" becomes **My Work**: every review, access request, delete or archive request and held agent write waiting on this person, from any source, with the same buttons. It reads the same data as `context_my_work`, and Slack-captured cards keep their current section.
- **H2.** "Always allow" on held agent writes stays in the web app.

## 12. Decisions

| # | Decision | Outcome |
|---|---|---|
| 1 | Which approvals | Document reviews, plus §H (access, delete and archive, held agent writes) and My Work in App Home |
| 2 | Who gets the DM | The same people today's notification goes to (A2, §H) |
| 3 | Must people link first | Yes, through Connect Slack |
| 4 | Linking method | Sign in with Slack (OpenID Connect), as the Drive plugin connects a Google account |
| 5 | Depends on Surfaces | Accepted for this release (E5) |
| 6 | Old email-matched link page | Not issued for new links. Existing links keep working (D7). |
| 7 | Who receives DMs | Anyone with an active link (D9) |
| 8 | Email matching on channel-card clicks | Kept (D10) |
| 9 | Grid channels shared between workspaces | Treated as external |
| 10 | Saving messages written by outside people | Refused (G4) |
| 11 | Asking and searching in shared channels | Answers by DM (G2) |

**Needs product sign-off before build**

- **S1.** The Surfaces design rule "No DM nudges, ever" (`src/surfaces/services/home-service.ts`). This feature sends a DM per approval, so it needs an explicit exception.
- **S2.** The manifest keeps "no user scopes" (F1), but each Connect sign-in creates a user token limited to `openid email profile` for a few seconds before it is revoked (D5). Confirm this fits the least-privilege rule in Surfaces PRD §5.4.

The roadmap already lists the related decision, what "signed in" means for a Slack identity, for Misha.

**Checked against Slack's docs on 2026-12-08** (docs.slack.dev: Sign in with Slack, `openid.connect.token`, `openid.connect.userInfo`, `auth.revoke`, the app manifest reference, Installing with OAuth):

- **Endpoints:** `https://slack.com/openid/connect/authorize`, `openid.connect.token`, `openid.connect.userInfo`. The issuer is `https://slack.com`, signing is RS256, and the keys are published at `https://slack.com/openid/connect/keys`.
- **ID-token fields:** `sub` and `https://slack.com/user_id` (the Slack user ID), `https://slack.com/team_id`, `email`, `email_verified`, `nonce`. Neither the ID token nor `userInfo` includes an Enterprise ID.
- **Security parameters:** `state` and `nonce` are supported. PKCE is supported: `code_verifier` is required when the sign-in link sent a `code_challenge`.
- **Workspace hint:** `team` is only a hint, and Slack may fall back to another workspace without telling the app.
- **Scope mixing:** Sign in with Slack scopes can't be combined with other scopes in one flow (`invalid_scope`).
- **Distribution:** an app that isn't distributed only works in the workspace that owns it.
- **Redirect URL:** `redirect_uri` may be a subdirectory of a configured Redirect URL.
- **Revoking:** `auth.revoke` is documented for signing a user out of a Sign in with Slack app.

**To confirm in a real workspace (the docs don't settle these):**

- Slack accepts the `openid` scopes without them being declared in the app's configuration. The setup section lists only a Redirect URL, but the docs don't say so outright. If Slack refuses, the fallback is declaring them, which brings back the reinstall question and S2 as first written.
- Slack returns the code with a normal redirect (GET), as its guide describes. Its discovery document lists `response_modes_supported: ["form_post"]`. A cross-site POST wouldn't carry the `SameSite=Lax` session cookie, so the callback's session check would fail. If Slack posts, the callback answers with a page that re-requests itself on this server, which brings the cookie.
- Enterprise Grid: a workspace-level install in a Grid organization, and someone signing in who belongs to several of its workspaces.

## 13. Later phases

1. **Personal notifications by DM**, each with its own on/off switch, and bursts grouped:
   - mentions and comment replies, with a Reply button that calls `context_comment`;
   - board tasks assigned to you;
   - being added to a nest;
   - failed workflow runs, sent to the nest's owners.
2. **Ask the nest and search** with `/nest ask` and `/nest search`, or a DM to the bot. Answers come as the asker from what they can read (`context_ask_nest`, `context_search`), shown only to them. G2 applies.
3. **Save to nest** from a message's menu, written as the person and going to review (`context_create` and `context_submit_review`). G4 applies.

Kept in the web app: nest settings, stewards, sharing and visibility, structure rules, the graph, editing workflows, hiring agents, API keys, Edit & approve, and diffs.

## 14. Test plan (write first)

- **Recipients:** document, tag and nest stewards; falling back to the owner; leaving out the submitter, agents and service users; leaving out people who can't open the document; private personal nests; Slack-captured drafts skipped.
- **Actions:** approve, request changes and reject each call review-service with the right `kind`. A clicker who isn't allowed gets the refusal and nothing changes. A click on an old version is refused (B2). A click on something already decided is a no-op (B3). A click from another workspace, another channel or someone else's DM is refused (B4).
- **Updates:** every recipient's DM updates on a decision from the web, MCP or Slack. Withdrawals and edits that move the review to a new version update the DMs. Bursts become one summary (C3).
- **Connect:** the state is single use, expires, and is tied to one session and user. The ID token is refused for a wrong nonce, audience, issuer or signature, or when expired. A missing or wrong PKCE verifier is refused. A different workspace in `https://slack.com/team_id` than the `team` hint is refused. Guests and outside users are refused. A Slack user linked to another account is refused, and replacing your own link works. `auth.revoke` is called and nothing secret is stored. Disconnect stops DMs at once.
- **Shared channels:** no nest text is ever posted in an `is_ext_shared` channel by any path. The disconnect notice leaves out the name there.
- **§H:** each decision type sends to its list, re-checks its gate and updates in place.
- **Delivery:** a Slack outage or a 429 never fails or slows the action, and every send is in the message log.
