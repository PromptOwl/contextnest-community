---
"@promptowl/contextnest-community": minor
---

Connect Slack ([Engineering Ops task](https://nest.promptowl.ai/nest/0918c6ae-07a2-4ba2-b0b8-cd8f254b23a2?doc=nodes%2Fprojects%2Ftasks%2Fcommunity-nest-reviewers-get-approval-requests-as-slack-dms-and-decide-them-there-after-they-connect)): the Account page has a Slack card where each person connects their own Slack account with Sign in with Slack, as the Google Drive plugin connects a Google account. The emails don't have to match. The card shows "Connected as @name in Workspace", a switch for Slack notifications, and Disconnect; a link an administrator revoked shows Reconnect. Guests, bots, deactivated users and people outside the organization are refused, and no Slack token is kept: the person's token is revoked right after sign-in. New: `GET`, `PATCH` and `DELETE /surfaces/slack/connection`, `GET /surfaces/slack/connect/start` and the `/surfaces/slack/oauth/callback/connect` return. Migration 117 adds the `oauth` link method and the per-person switch.

No change to the Slack app is needed. The manifest still declares no user scopes: Slack accepts Sign in with Slack's `openid`, `email` and `profile` without them, so an existing app works with Connect Slack as it is.
