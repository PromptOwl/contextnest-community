---
"@promptowl/contextnest-community": minor
---

New **Distill** page (`/distill`): turn a GitHub repository or a site into draft documents in any nest that you can edit. It shows the progress, links to the drafts, and lists your last 10 runs. When you may create nests, the nest picker starts on **Create a new nest**: the distill creates a nest with the name of the source. The Getting started screen links to it.

Connect GitHub to distill a private repository. A server admin registers one GitHub App (Server settings → Features → GitHub App for Distill) and a person connects an account on the page. The server stores the list of repositories that the person can read and no token. A private read needs a check that is younger than 24 hours; Refresh makes a new check. New routes: `/distill/jobs` and `/connections`. New settings: `GITHUB_APP_ID`, `GITHUB_APP_SLUG`, `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET` and `GITHUB_APP_PRIVATE_KEY`.

A GitHub distill now reads more: a scan of the repository and at most 30 ranked files, all at one commit, in at most 10 model chunks (it was 6). Secrets and email addresses are removed from repository text before a model call, and from every distilled draft, so a draft of a site shows `[email-redacted]` in place of an address.

The distill no longer uses PromptOwl credits. It uses the nest's own model key, then the server's model gateway (Server settings → Hootie → Model gateway), on every plan. Without either, it gives a prompt for your own agent. The Model gateway card now shows on every plan; without `byok`, only the distill uses it. New setting `DISTILL_SERVER_KEY_ONLY` for the PromptOwl-hosted server: the distill uses only the server's model gateway. Set it to `true` on nest.promptowl.ai before this version goes there. Without it, the hosted server takes a nest's own key first.

A third source on the Distill page, **MCP**: describe content outside ContextNest (a Notion page, a Slack channel, a folder), and the page gives a prompt for your own agent. The agent reads the content with its own MCP servers and writes the drafts into the nest. The server never connects to those servers. MCP `context_create` has a new `publish` field: `publish: false` always writes a draft, and every agent prompt of the distill asks for it.

`POST /onboarding/distill` and `context_distill` take the same input as before. Jobs have two new fields, `source_kind` and `error_code`. Migrations 102 and 103 on SQLite and Postgres.
