# PRD: Approvals and Notifications in Slack

**Status:** Proposed. Requirements agreed 2026-12-08. Two product sign-offs (S1, S2) and one product decision (S3) are still needed (§12). · **Owner:** Qaish · **Task:** [PO-1762](https://nest.promptowl.ai/nest/0918c6ae-07a2-4ba2-b0b8-cd8f254b23a2?doc=nodes%2Fprojects%2Ftasks%2Fcommunity-nest-reviewers-get-approval-requests-as-slack-dms-and-decide-them-there-after-they-connect) · **Builds on:** Surfaces (the Nest Slack app), governance review flow, `STEWARDSHIP.md`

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
- **A2.** Eligible means the people the reviewer email reaches today: every active reviewer steward resolved for the document (document, tag and nest scope). If none resolves, the nest owner is messaged. That is a change from today: `resolveStewardsForNode` drops the owner fallback, so in that case today's email reaches nobody. Without it, a nest with no reviewer stewards would message no one until the SLA's last step. The list is then filtered by `canUserApprove` and by whether the person can open the document. Never the submitter, an agent or a service user. The owner fallback lives in the DM recipient code, not in `resolveStewardsForNode`, so the reviewer email and the SLA steps don't change (whether the email should get the same fallback is open: S3).
- **A3.** The message shows the nest name, document title, folder, version, the submitter, their note, the priority, and a Prime badge if the document is prime. No document text. Buttons: **Approve**, **Request changes**, **Reject**, **Open in ContextNest**.
- **A4.** Request changes and Reject open a Slack dialog with a required note, as in the web app. Request changes calls `reject` with `kind: "changes"`, and Reject calls it with `kind: "reject"`. Edit & approve stays in the web app, through the Open button.
- **A5.** Drafts Nest captured from Slack are skipped, because they already have a card in their channel.
- **A6.** When a review escalates (SLA), people already DM'd get an "Overdue" reply in the same thread. Anyone reached for the first time, such as the owner at the last step, gets a new DM.

## 5. Acting from Slack (B)

- **B1.** A click acts as the linked ContextNest user, through `approve` and `reject` in review-service. Every rule applies unchanged: authors can't approve their own work, prime documents, admin-only folders, structure rules. Permission is checked again at click time.
- **B2.** A button acts only on the version it was sent for. If the author has edited the submission since, the click is refused and the message changes to "Updated to vN. Review again".
- **B3.** If the review was already decided or withdrawn, the click changes nothing and the message says who decided it and when.
- **B4.** A click is accepted only from the install's workspace and from the recipient's own DM with the bot. Links made with Connect Slack (D4) skip only the "Is this you?" check, which still applies to email-matched links. The workspace and own-DM checks apply to every link.
- **B5.** Every decision is recorded with the Slack user ID, as `surface_commits` does today, and the version history records the client as `slack`.

## 6. Keeping messages current (C)

- **C1.** When a review is approved, sent back, rejected or withdrawn, from anywhere, every reviewer DM for it updates in place. The buttons are removed, and the message shows the outcome, who decided and when.
- **C2.** The submitter, if linked, gets a DM with the decision and the reviewer's note. This mirrors today's in-app and email verdicts.
- **C3.** If one person would get more than 5 requests within 2 minutes (a bulk submit or `ctx push`), they get one summary DM instead, linking to My Work. The count is read from the DM records in the database (one row per DM sent, with its time), not from memory, so several server instances count the same.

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
  - `team=<the install's workspace ID>`, which names the workspace to sign in to. Slack's docs say that if that workspace "has been previously authenticated", the person is signed in directly without the consent screen.
  - `state`, `nonce`, and a PKCE `code_challenge` using S256. Slack documents `code_verifier` on the token exchange, but not which challenge method it accepts. S256 is the standard choice.

  The person must already be signed in to ContextNest in that browser. The state is single use, lasts 10 minutes, and is bound to that browser session and user, as in the install flow. This is a separate sign-in from the app install, because Slack refuses to combine Sign in with Slack scopes with any other scopes (`invalid_scope`).

  The code is exchanged with `openid.connect.token`, passing the client ID and secret, the `code_verifier` and the same `redirect_uri`. The ID token is checked with the existing OpenID Connect client (`src/auth/oidc.ts`, issuer `https://slack.com`): signature against Slack's published keys (RS256), issuer, audience (the app's client ID), expiry and nonce.
- **D3. Checks on return.** The server reads the Slack user ID (`sub`, also `https://slack.com/user_id`) and the workspace ID (`https://slack.com/team_id`) from the ID token. Slack's documented ID token and `userInfo` examples include no Enterprise ID, so that comes from the bot's `users.info`. The server then links that Slack user to the signed-in ContextNest user.
  - The workspace in the ID token must be one this server is connected to. Otherwise: "This Slack workspace isn't connected to ContextNest", and nothing is linked. Passing `team` doesn't make this check unnecessary. The Sign in with Slack page doesn't promise the person ends up in that workspace. For app installs, Slack calls `team` "a hint rather than a guarantee" that "falls back to another workspace when it can't", and the person can switch workspaces on the consent screen.
  - Bots, deactivated users, guests and people outside the organization (Slack Connect) are refused. This is the same rule email matching uses (`identity-rules.ts` condition 2), checked with the bot's `users.info`.
  - The emails don't have to match. Signing in to both accounts proves it's the same person. The Slack email is saved on the link: the ID token's `email` when Slack marks it verified (`email_verified`), otherwise the email from the bot's `users.info`.
  - If that Slack user is already linked to another ContextNest account, the link is refused with "ask an administrator".
  - If this person is already linked to another Slack user in that workspace, the link is refused: "You're already connected as @name. Disconnect first." Nothing is replaced. The Account page shows **Connect Slack** only when the person isn't connected, so this happens only when a link was made another way (for example by the installer link or email matching) in another tab.
- **D4.** The link is recorded as method `oauth`, already confirmed.
- **D5.** No Slack user token is kept. After reading who the person is, the server calls `auth.revoke` with the user token, which Slack documents as the way to sign someone out of a Sign in with Slack app. No refresh token is requested or stored. Nothing secret is stored per person. Order: the link is written first, then `auth.revoke` runs whatever the outcome; a failed revoke is logged and not retried. The token is only ever in memory for that one request, so if the server stops between the two steps the token stays valid at Slack, but nothing holds it. Slack answers the revoke with a `tokens_revoked` event that names only the user token (`tokens.oauth`). That event must not uninstall the app: only a `tokens_revoked` event that names the bot token does. (Found in manual QA on #778: treating every `tokens_revoked` event as an uninstall made the first Connect Slack remove the whole workspace.)
- **D6.** After connecting, the bot DMs a welcome: "You're connected. Review requests for the nests you review will come here." It says how to turn them off. The existing "your account was linked" email still goes out.
- **D7.** Every "link your account" prompt starts this flow:
  - the App Home "Link my account" button;
  - the prompt an unlinked person gets after clicking a button on a channel card;
  - the prompt someone gets when they DM the bot before linking;
  - "Get review requests in Slack" in the review email and on My Work.

  The email-matched `/link/:token` page is no longer issued for new links. Existing links keep working.
- **D8.** Disconnecting, from the Account page or the App Home "Unlink" button, takes effect at once. DMs stop, and open DMs change to "No longer connected". Admins can still list and revoke links (Surfaces links), and the person is told. A revoked link is never reused: Connect or Reconnect makes a new, confirmed link.
- **D9.** DMs go to anyone with an active link, by any method, so installers and existing users aren't asked to link again.
- **D10.** Email matching when someone clicks a channel card (drafts captured from Slack) stays as it is.

## 8. Settings and limits (E)

- **E1.** New admin setting in Surfaces settings: "Send approvals to people in Slack". On by default when a workspace is connected.
- **E2.** Each person can turn it on or off on the Account page and in App Home. Email keeps working as it does now.
- **E3.** Sending never slows down or fails the action. It runs in the background after the node lock is released, as the existing notifications do. Each DM is written to the message log, and failures are logged there.
- **E4.** Private personal nests only notify their owner. Calls to Slack go through `slackCall` and respect its rate limits.
- **E5.** This needs the Nest Slack app and the Surfaces feature. Surfaces needs `FEATURE_SURFACES`, the workflow plane and metacognition switched on, and AUTH_MODE=key. That dependency is accepted for this release.

## 9. Slack app changes (F)

- **F1.** Add `openid`, `email` and `profile` to `oauth_config.scopes.user` in the manifest (`src/surfaces/adapters/slack/manifest.ts` and `docs/surfaces/slack-app-manifest.json`). Slack's main Sign in with Slack guide lists only a Redirect URL under app setup, but its "Setting up Sign in with Slack links" page says: "Add the following user scopes to your app setup in Slack. openid, email, profile". Declaring them is the documented path. This changes the manifest's "no user scopes" rule (Surfaces PRD §5.4, cited at the top of `manifest.ts`), so it **needs sign-off (S2)**. Until the real-workspace test (§12) is done, the manifest declares them. If that test shows Slack accepts the scopes undeclared, the declaration is removed and the manifest keeps "no user scopes".
- **F2. Installs must not ask for them.** The manifest reference describes `oauth_config.scopes.user` as the user scopes "to request upon app installation". Slack also says a flow that mixes Sign in with Slack user scopes with other scopes is a scope conflict (`invalid_scope`). This server's own install link names only the bot scopes (`scope=` in `startOAuth`, no `user_scope`), so it isn't affected. Two changes in Control room:
  - The by-hand guide (`SlackAppCard.tsx`) gains a row: "In OAuth & Permissions → User Token Scopes, add: openid, email, profile".
  - Its last step, "use Install App → Reinstall to Workspace", changes to "Open Slack to approve". Slack's own button may ask for every declared scope at once and fail with the conflict above.
- **F3.** The sign-in returns to `/surfaces/slack/oauth/callback/connect`. Slack accepts a `redirect_uri` that is a subdirectory of a configured Redirect URL, and the install's `/surfaces/slack/oauth/callback` is already configured, so no new URL is needed. Separate routes keep the install and the person's sign-in apart.
- **F4. Existing servers:** the admin downloads the manifest again (Download manifest in Control room) and pastes it into the app's manifest in Slack's app settings, or adds the three user scopes by hand. Setup doesn't explain updating an existing app today, so the release notes say so. Per Slack's distribution docs, existing installs keep their current tokens when scopes change, so the bot keeps working without a reinstall. Connect gets each person's own token through their own sign-in, so the install shouldn't need to be authorized again for it. That follows from the docs rather than being stated in them, and needs a test (§12). If Slack refuses the sign-in with a scope error because the app wasn't updated, the person sees "Ask your administrator to update the Slack app (Control room → Setup)".
- **F5.** Works for both the server's own Slack app and a customer-owned app. A Slack app that isn't publicly distributed can only be authorized on the workspace where it was created (`invalid_team_for_non_distributed_app` elsewhere). That is the same limit the install has, so Connect works wherever the install works.

## 10. Shared channels (G)

There are two kinds of shared channel: channels shared with another company (Slack Connect), and channels shared between workspaces of one Enterprise Grid organization. The app treats both as external (`is_ext_shared` in `listInstallChannels`, `src/surfaces/adapters/slack/channels.ts`), and this release keeps that.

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
  - The disconnect notice says "by an administrator" in shared channels instead of the admin's name or email (the channel notice in `disconnectInstall`, `src/surfaces/services/lifecycle-service.ts`).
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
| 2 | Who gets the DM | The people today's notification goes to (§H), and for reviews the nest owner when no reviewer steward resolves, which today's email doesn't do (A2) |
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
- **S2.** The manifest declares the user scopes `openid`, `email` and `profile` (F1), which ends the "no user scopes" rule in Surfaces PRD §5.4. They are identity-only scopes, are never requested at install (F2), and each Connect sign-in's user token is revoked within seconds (D5). Confirm this fits the least-privilege intent. If the real-workspace test shows Slack accepts them undeclared, the manifest is unchanged and only the short-lived token needs sign-off.
- **S3.** Whether the reviewer email also falls back to the nest owner when no reviewer steward resolves (A2). Today it reaches nobody in that case. If yes, the fallback moves into a shared recipient function so email and Slack reach the same people.

The roadmap already lists the related decision, what "signed in" means for a Slack identity, for Misha.

**Checked against Slack's docs on 2026-12-08** (docs.slack.dev: Sign in with Slack, Setting up Sign in with Slack links, `openid.connect.token`, `openid.connect.userInfo`, `auth.revoke`, the app manifest reference, Installing with OAuth, App distribution):

- **Endpoints:** `https://slack.com/openid/connect/authorize`, `openid.connect.token`, `openid.connect.userInfo`. The issuer is `https://slack.com`, signing is RS256, and the keys are published at `https://slack.com/openid/connect/keys` (Sign in with Slack page; `slack.com` itself wasn't reachable from here, so the live discovery document wasn't read).
- **ID-token fields:** `sub` and `https://slack.com/user_id` (the Slack user ID), `https://slack.com/team_id`, `email`, `email_verified`, `nonce`. The documented examples of the ID token and `userInfo` show no Enterprise ID, and the page says "some additional fields may be included".
- **Security parameters:** `state` and `nonce` are supported. PKCE: `code_verifier` is "required when the authorization request included a `code_challenge`". The challenge method isn't stated.
- **`team` on sign-in:** names the workspace. "If that workspace has been previously authenticated, the user will be signed in directly, bypassing the consent screen." The "hint, may fall back" wording is on the install page (D3).
- **User scopes in app setup:** the Sign in with Slack links page says to add `openid`, `email` and `profile` as user scopes in the app's setup (F1).
- **Scope mixing:** Sign in with Slack scopes can't be combined with other scopes in one flow (`invalid_scope`).
- **Changing scopes:** "existing app installs keep their current tokens with the old scopes" and need to re-authorize only to get the new ones (App distribution).
- **Distribution:** an app that isn't distributed can only be authorized on the workspace where it was created (`invalid_team_for_non_distributed_app`).
- **Redirect URL:** `redirect_uri` "must be either an exact match or a subdirectory of one of the redirect URLs in your app settings".
- **Revoking:** `auth.revoke` needs no scopes and is documented "to log a user out of a Sign In With Slack app".

**To confirm in a real workspace (the docs don't settle these):**

- Whether Slack accepts the `openid` scopes without them being declared in the app (F1). If it does, the manifest stays as it is.
- After the manifest gains the user scopes, the existing bot token keeps working and Connect works without the admin authorizing the install again (F4).
- Slack accepts an S256 PKCE challenge on the sign-in link.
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
- **Connect:** the state is single use, expires, and is tied to one session and user: a return completed in another browser session, or by another person, is refused. If `users.info` fails, nothing is linked and the person is told to try again. The ID token is refused for a wrong nonce, audience, issuer or signature, or when expired. A missing or wrong PKCE verifier is refused. A `https://slack.com/team_id` that isn't a workspace this server is connected to is refused, even when it differs from the `team` that was asked for. Guests and outside users are refused. A Slack user linked to another account is refused. A second link for the same person is refused with "Disconnect first", and nothing is replaced. `auth.revoke` is called and nothing secret is stored. If `auth.revoke` fails, the link still completes and the failure is logged. Disconnect stops DMs at once. A scope error from Slack shows the "ask your administrator" message (F4).
- **Manifest and install:** the manifest declares `openid`, `email` and `profile` as user scopes, and the server's install link still sends only `scope=` with the bot scopes and no `user_scope` (F1, F2). The by-hand guide lists the user scopes and no longer says "Reinstall to Workspace".
- **Shared channels:** no nest text is ever posted in an `is_ext_shared` channel by any path. The disconnect notice leaves out the name there.
- **§H:** each decision type sends to its list, re-checks its gate and updates in place.
- **Delivery:** a Slack outage or a 429 never fails or slows the action, and every send is in the message log.
