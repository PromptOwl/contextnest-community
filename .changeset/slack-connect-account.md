---
"@promptowl/contextnest-community": minor
---

Connect Slack (PO-1762): the Account page has a Slack card where each person connects their own Slack account with Sign in with Slack, as the Google Drive plugin connects a Google account. The emails don't have to match. The card shows "Connected as @name in Workspace", a switch for Slack notifications, and Disconnect; a link an administrator revoked shows Reconnect. Guests, bots, deactivated users and people outside the organization are refused, and no Slack token is kept: the person's token is revoked right after sign-in. New: `GET`, `PATCH` and `DELETE /surfaces/slack/connection`, `GET /surfaces/slack/connect/start` and the `/surfaces/slack/oauth/callback/connect` return. Migration 112 adds the `oauth` link method and the per-person switch.

**Action for administrators of an existing Slack app:** the app now declares the user scopes `openid`, `email` and `profile` (used only by Connect Slack; installs never ask for them). In Control room → Setup, use Download manifest and paste it into your app's manifest in Slack's app settings, or add the three scopes under OAuth & Permissions → User Token Scopes. The bot keeps working without a reinstall. Until the app is updated, Connect Slack tells people to ask their administrator to update it.
