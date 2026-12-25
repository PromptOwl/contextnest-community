---
"@promptowl/contextnest-community": minor
---

Your app bar, kept on the server. The hosted apps can now save the apps each person pins to their bar, in order, and show the same bar on every device. `GET /me/apps-bar` returns `{ apps }`: the app ids in order, or `null` when the person never set a bar, so the apps show their defaults. `PUT /me/apps-bar` replaces the list (at most 50 ids, each a slug of 64 characters or fewer, no repeats; `null` resets). Ids the server doesn't know are kept. App tokens (OAuth) can read with `nests:read` and write with `nests:write`. MCP: `context_my_apps` and `context_my_apps_set` on the server-level `/mcp`. Each person reads and writes only their own bar. Migration 132 adds one column, `user_onboarding.apps_bar`.
