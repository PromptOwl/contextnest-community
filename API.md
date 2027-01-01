# ContextNest Community — API Reference

Base URL: `http://localhost:3838` Default port: `3838` (override via `PORT` env)

## Authentication

Two methods, evaluated in order:

1. **Cookie session** — `cnst_session=<id>` (set by `/auth/login` and `/auth/register`). Browser default.
2. **Bearer API key** — `Authorization: Bearer cnst_<token>` (issued by `/auth/keys`). Use for Postman / external tools.

Anonymous open mode (`AUTH_MODE=open`) bypasses auth on most read endpoints.

### Nest-scoped API keys

A key minted with `nest_id` reaches **that one nest and nothing else**. It is deny-by-default: a request outside the list below answers **403** `{ "error": "This API key is scoped to one nest and can't …", "code": "nest_scoped_key" }`, before the route's own checks run, so a route added later is closed to nest keys until it is allowed on purpose.

| A nest-scoped key **can** reach | Notes |
|---|---|
| `/nests/<its nest>` and everything under it, including `/nests/<its nest>/mcp` | The owner's permission on that nest still applies. |
| `GET /nests`, `GET /search`, `GET /stats` | Narrowed to its nest — other nests never appear. |
| `/mcp`, `GET /index` | Already filtered to its nest. |
| `/runs/<id>/*` | Only runs in its nest (403 otherwise). |
| `GET /health`, `GET /license/status`, `GET /llms.txt`, `GET /auth/admin-status` | Public / self-describing. |

Everything else is **403 `nest_scoped_key`** — notably `/auth/keys*` (a nest key can't mint, rotate, list or revoke keys, so it can't trade itself for a whole-account key), `POST /nests`, every other nest (`/nests/<other>/…` answers 403 "API key not authorized for this nest"; its MCP transport answers with a JSON-RPC error envelope), `/admin/*`, `/auth/teammates`, `/auth/invite`, `/auth/users/*`, `/auth/admin/*`, `/auth/profile`, `/auth/password`, `/teams*`, `/people*` and `/me/*` — even when the key's owner is a server admin. A session cookie sent alongside the key wins, as everywhere else. User-level keys (no `nest_id`) and sessions are unaffected.

### Headless access keys (API-only nests)

A nest **published headless** is handed out as read-only **access keys** — one per buyer or integration, labeled and revocable (see [`/nests/:nestId/headless`](#headless-publishing-api-only-nests-owner--admin) below). An access key is not a person's key: it belongs to its own service identity, which has no password, can never open a browser session, and never appears in people search, the teammates list or user counts. It reads **approved content only** (like an `org`/`public` reader) and only while the nest is published.

| An access key **can** | |
|---|---|
| MCP (`/nests/<its nest>/mcp` or `/mcp`): `context_list`, `context_get`, `context_query`, `context_search`, `context_resolve`, `context_overview`, `context_table_query`, `context_verify` (+ `nest_index` on `/mcp`) | What `ctx` issues against a remote nest. `tools/list` offers only these. |
| `GET /nests/<its nest>`, `…/nodes`, `…/nodes/<id>`, `…/search`, `…/context` | Approved content only. `GET /nests/<its nest>` returns the nest's public face only (id, name, slug, description, created) — not its owner, team shares or settings. |
| `POST /nests/<its nest>/context`, `…/query`, `…/table-query` | Retrieval queries. |
| `GET /nests`, `GET /index`, public routes | Show only its nest. |

Everything else is **403** `{ "code": "headless_reader" }` — the folder tree and the glossary (neither is approval-gated), every write, comments and annotations, version history, activity, reviews, stewards and collaborators, `GET …/export`, `context_export` and bundle export, hosted-artifact and PDF downloads, chat, workflow runs, pins, `/stats`, `/search`, and every account/admin route. MCP tools outside the list answer with a tool error. The allowlist is deny-by-default: a route or tool added later is closed to access keys until it is added on purpose.

**Rate limit.** Each access key may make `HEADLESS_KEY_RATE_LIMIT_PER_MIN` requests a minute (default 120). Past it: `429` `{ "code": "rate_limited" }` with a `Retry-After` header (seconds). In-memory, per server instance, like the auth limiter.

> Headless is a **commercial boundary, not a cryptographic seal**: `ctx` needs document bodies, so a key holder can read every *approved* document one call at a time. It cannot browse, export, see drafts or history, or write.

All bodies are JSON unless noted. All errors return `{ "error": "msg" }` with appropriate HTTP status.

## Response timing (`Server-Timing`)

A successful response carries a `Server-Timing` header with where the server spent its time, in milliseconds. Browsers show it in the Timing tab of a network request.

| Name | Time |
|---|---|
| `auth` | Reading the session or API key. Absent for OAuth tokens and PromptOwl tickets. |
| `access` | Working out what the caller may do in the nest. |
| `db` | Waiting for the database, including for a free connection. Queries that run together count once. |
| `total` | The whole request on the server, until the response starts. |

The parts overlap: `auth` and `access` include their own database time, so they do not add up to `total`. A part that did not run is left out. Responses of 400 and above, and static files, have no header.

## OpenAI domain verification

| Method | Path | Notes |
|---|---|---|
| GET | `/.well-known/openai-apps-challenge` | No auth. `200 text/plain` with the `OPENAI_APPS_CHALLENGE` token, which OpenAI reads to verify the domain before a ChatGPT app can be published. `404` JSON when it is unset or malformed. Not gated on `MCP_OAUTH_ENABLED`. Set it in the deploy env or with `PATCH /admin/settings` `{ "openai_apps_challenge": "<token>" }` (server admin; `""` clears it; anything other than 1–512 URL-safe characters is a `400` field error). |

## OAuth (MCP client sign-in)

Present only when `MCP_OAUTH_ENABLED` is on; every endpoint below returns `404` while it is off. See `CONFIGURATION.md` for the flag and why it requires `PUBLIC_BASE_URL`.

Discovery:

| Method | Path | Notes |
|---|---|---|
| GET | `/.well-known/oauth-protected-resource/mcp` | RFC 9728. `resource` equals the MCP URL exactly; `authorization_servers[0]` is this server. |
| GET | `/.well-known/oauth-protected-resource/mcp/nests/:nestId` | The same document for a nest's deep link: `resource` is `<PUBLIC_BASE_URL>/mcp/nests/<nestId>`. Never checks that the nest exists (the same answer for any UUID); a `nestId` that is not a UUID is `404`. `503` without `PUBLIC_BASE_URL`. |
| GET | `/.well-known/oauth-authorization-server` | RFC 8414. Advertises `S256` PKCE, `none` token-endpoint auth, and `client_id_metadata_document_supported: false` (clients register through `/oauth/register`). |

Flow:

| Method | Path | Notes |
|---|---|---|
| POST | `/oauth/register` | RFC 7591 dynamic client registration. Public client — no secret is issued. Up to 10 redirect URIs of at most 2048 characters, each `https` or `http(s)` loopback. Control and bidi characters are removed from `client_name`. Rate-limited per IP and redirect hostname, port ignored (so a team behind one NAT connecting from a shared email doesn't share one bucket), under one ceiling per IP across all hosts (600 per 10 minutes). Clients with no codes or tokens are purged 30 days after registering. |
| GET | `/oauth/authorize` | `response_type=code`, `code_challenge_method=S256` and a 43-character `code_challenge` required. `resource`, when sent, must be `<PUBLIC_BASE_URL>/mcp` or a nest deep link `<PUBLIC_BASE_URL>/mcp/nests/<uuid>` (else `invalid_target`). Either way the grant is the person's, not the nest's: a deep-link token also works on `/mcp`. A signed-out browser gets the app's login page at the same URL; after sign-in, the consent page. An unregistered `redirect_uri` is shown to the user, never redirected to. Sent with `frame-ancestors 'none'`. |
| POST | `/oauth/authorize/decision` | The consent form target. Re-validates the client and redirect, and requires a CSRF token that binds the client, redirect, scope, state, challenge and resource the page showed — a changed field is refused with `403`. |
| POST | `/oauth/token` | `application/x-www-form-urlencoded`. Grants: `authorization_code`, `refresh_token`. Client, redirect and PKCE verifier (43–128 characters) are checked before a code is spent. A code redeemed twice by a presenter with the right verifier revokes the whole grant. Refresh tokens rotate; presenting a replaced one revokes the grant. Responses carry `Cache-Control: no-store`. Rate-limited per IP. |
| POST | `/oauth/revoke` | RFC 7009. Always `200`, including for an unknown token, so it is not an oracle. |
| GET | `/oauth/connected` | Your connected apps: one entry per client with a usable token — `clientId`, `clientName`, `scopes`, `redirectOrigin`, `connectedAt`, `lastUsedAt`. Session or user-level key; a nest-scoped key gets `403`. |
| DELETE | `/oauth/connected/:clientId` | Disconnect one app: revokes every token it holds for you, at once. `404` when you have no live grant for that client. Same auth as above. |

An unauthenticated request to `/mcp` is answered with `401` and `WWW-Authenticate: Bearer resource_metadata="..." scope="nests:read nests:write offline_access"`, which is what starts the flow. Clients request those scopes, so one consent covers reading, writing and staying signed in. An expired or revoked OAuth access token on `/mcp` or `/index` gets `401` with `WWW-Authenticate: Bearer error="invalid_token" resource_metadata="..."`, so the client refreshes or re-authorizes. A rotated or revoked `cnst_` key on `/mcp` or `/nests/:id/mcp` gets `403` with `code: "invalid_key"` (`401` on REST routes), because some MCP clients answer any `401` with a sign-in that can't replace a configured key. Other bad credentials get the ordinary rejection.

Scopes: `nests:read`, `nests:write`, `offline_access` (ask for the last to receive a refresh token).

Access tokens are accepted on `/mcp` and `/index` alongside `cnst_` keys and MCP tickets. A grant reads across every nest that person can see, unless it was authorized for the REST API with `resource=<PUBLIC_BASE_URL>/nests/<nestId>`: then it is bound to that one nest (PO-1969). An MCP deep link (`/mcp/nests/<nestId>`) stays person-wide. `/index` and the read tools need `nests:read` (or `nests:write`, which implies it); a grant without either gets `403 insufficient_scope`. `GET /index?format=json` and the server-level MCP `nest_index` (in `structuredContent`) also tell a signed-in caller who they are: `me: { id, email, name }` (nothing else) for a session, a `cnst_` key's owner, an access token (nest-bound and read-only included) or an MCP ticket's user; `name` may be `null`. The MCP reply's text also ends with a `Signed in as` line. An anonymous caller (open mode's shared user) gets no `me` and no such line. A password change, an admin password reset or removing the user revokes every grant they hold.

**REST apps (PO-1969).** A token minted for the REST resource may make 1,000 requests a minute per app and person; past it, `429` `{ "code": "rate_limited" }` with `Retry-After`. In-memory, per server instance, like the key limiter: behind a load balancer, cap globally at the proxy. History and the trace name the app as `via <name> (<client_id>)`, or `via "<name>" (unverified, <client_id>)` when its self-chosen name claims ContextNest or PromptOwl (the same check as the consent page's warning).

## Caller attribution (`client`)

`edited_by` names a person and a read names nobody, so neither answers *which agent, in which session*. Every write body below, and every MCP tool call, takes an optional `client` object that does ([spec §9.4](https://github.com/PromptOwl/ContextNest/blob/main/CONTEXT_NEST_SPEC.md)):

```json
{ "title": "API Design", "content": "…",
  "client": { "agent": "claude-code", "session_id": "s-9f2", "run": 7 } }
```

- `agent` and `session_id` are reserved; any other key is custom and is recorded verbatim. Values are scalars (string / number / boolean).
- A write that creates a version records it **on that version** — it comes back on `GET .../versions` and on MCP `context_versions` (in the prose and the structured payload). Every path that seals a version takes it: create, edit, approve, revert, and import (`POST /nests/import`, `POST /nests/unsynced/sync`, which stamp every row they seed), plus `POST /review-queue/bulk`, whose one block rides every approval in the batch. `POST .../submit-review` seals it into the engine's own version chain (`history.yaml`), which is the entry that submission appends. Every MCP tool call, and every REST call that accepts `client`, records it on the activity trace (`GET /admin/trace`, `GET /nests/:nestId/trace`, where it comes back as a parsed `client` object) — which is where a call that seals no version is attributed: a **read**, and a **rejection**, which commits no content.
- **Entirely optional.** No endpoint requires it and an unattributed call is a valid call. A call that carries none stores nothing rather than an empty object — "not attributed" and "attributed to nobody" are different claims.
- **A label, not an identity.** It is never authenticated, never used to authorize, and never an input to a hash chain, so histories written before the field existed keep verifying byte for byte. `editedBy` remains the authoritative authoring record.
- **Bounded**, because an untrusted caller writes it into an append-only audit trail: values ≤512 chars, ≤16 custom keys, scalars only → `400` otherwise. A near-miss on a reserved key (`sessionId`, `Agent`) is refused rather than filed as a custom key, which would look attributed and not be.
- The server fills what the transport already knows, **per key, under** anything the caller sent. Precedence is caller > env > connection: on MCP the connection means the `initialize` handshake's `clientInfo.name` and the transport's session id; behind that sits the label the operator gave the API key. `CONTEXTNEST_AGENT` / `CONTEXTNEST_SESSION_ID` are the env layer; `CONTEXTNEST_NO_ATTRIBUTION=1` derives nothing (a `client` the caller sent explicitly is still honoured). See `CONFIGURATION.md`.
- Note the `/mcp` endpoints are **stateless** — one server per request, no session issued — so a handshake's `clientInfo` is not in scope by the time a tool call arrives, and `agent` comes from the key label in practice. An agent that wants to name itself exactly should send `client` rather than rely on what the connection happens to report.

- **Treat a recorded `client` as untrusted text when you read it back.** The values are whatever the caller sent, stored verbatim and unescaped by design — an audit record that rewrites what the caller said is worth less than none — and `context_versions` prints `agent` into the prose an LLM client reads (`[via claude-code]`). That is the same standing as every other caller-written string this server serves back: document titles, bodies, change notes and review notes all reach an agent's context the same way. Bounds (≤512 chars, scalars) cap the size, not the content. Render it as data, never as instructions, and the usual rule applies to anything downstream: escape at the point of use. This server's own UI does — React escapes it as a text node, and nothing interpolates it into SQL (`client_json` is always a bound parameter).

Distinct from `metadata`, which is frontmatter: `metadata` describes the document, `client` describes the call that touched it.

---

## 1. Auth

### POST `/auth/register`
Public **self sign-up** — creates a brand-new account only. Gated by `MANUAL_SIGN_IN`: allowed only in `open`; `invite-only` and `disabled` return `403`. It never sets the password on an already-provisioned (invited) account — that returns `409` (no email verification exists, so self-claiming would be account takeover). Invited users get a password from their admin (`/auth/invite` or admin reset), then log in and change it.

Body:
```json
{ "email": "user@x.com", "password": "secret123", "name": "Optional Name" }
```

Behavior:
- Email not in DB → create user → 201 + session cookie.
- Email in DB with `is_invited = 1` → **claim flow**: overwrite `password_hash`, set `name` if provided, flip `is_invited → 0`. Same `user.id` retained, so existing `api_keys` / `nest_collaborators` / `stewards` rows stay linked.
- Email in DB with `is_invited = 0` → 400 `Email already registered`.

Response (201):
```json
{ "user": { "id": "uuid", "email": "...", "name": null, "is_admin": false } }
```

Rate limit: per-IP.

### POST `/auth/login`
Body:
```json
{ "email": "user@x.com", "password": "secret123" }
```
200 + session cookie. 401 `Invalid credentials`. Rate-limited per IP and per email. Gated by `MANUAL_SIGN_IN` — returns `403` when set to `disabled` (`invite-only` still allows login).

### POST `/auth/logout`
Clears session cookie. 200.

### POST `/auth/keys` (auth required)
Mints an API key for the caller. A user may hold **several** keys — one per place they connect from — so rotating the key for one client doesn't disconnect the rest.

`label` is **required** and must be unique among the caller's keys (compared case-insensitively, after trimming): once the plaintext is gone the name is the only thing that tells two keys apart, so a list of identical entries makes revoking a guess. **400** if it's missing, blank, not a string, or longer than 60 characters; **409** on a duplicate name or at the per-user ceiling (20). Keys created before this rule keep their existing (possibly absent) label.
```json
{ "label": "cli", "nest_id": "optional — scope the key to one nest" }
```
Response (201):
```json
{ "api_key": "cnst_...", "id": "uuid", "key_prefix": "cnst_abc123...", "label": "cli", "nest_id": null }
```
**Plaintext shown once.** Omit `nest_id` for a **user-level key** (works on every nest the user can access — what the whole-brain Connect flow mints). With `nest_id` the key is **nest-scoped** — see [Nest-scoped API keys](#nest-scoped-api-keys) for exactly what it can reach. The caller must be able to reach that nest: an unknown nest, or one the caller has no access to, is **404** (the same answer for both, so this is no existence oracle). A nest-scoped key calling this endpoint gets **403 `nest_scoped_key`**.

**Capability (read-only keys).** Optional `capability`: `"write"` (default — full access, the historic behaviour) or `"read"`. A read key may only read: GETs, the read-tier query POSTs (`/context`, `/query`, `/search`, `/export`) and the MCP transport, where `tools/list` advertises only the read tools and any write/governance tool is refused. Every other write is **403**, and the effective nest permission is capped at `read`.
```json
{ "label": "agent-ro", "nest_id": "<nest id>", "capability": "read" }
```
Response (201) also reports `"nest_id"` and `"capability"`. **400** if `capability` is anything other than `"read"`/`"write"`, or if a read key has no `nest_id` (read keys are always nest-scoped). **403** if the caller is itself authenticated with a read-only key — a read key can't mint or rotate any key.

### POST `/auth/keys/exchange` (PromptOwl MCP ticket)
Trades a PromptOwl MCP service ticket for a durable, nest-scoped key — how PromptOwl hands a signed-in user a "predefined nest endpoint". Auth is the ticket itself, as `Authorization: Bearer <jwt>`: the same short-lived HS256 ticket the per-nest MCP transport accepts (signed with `OFFICIAL_COMMUNITY_SSO_SECRET`, `scope: "mcp"`, no `jti`, `aud` = `PUBLIC_BASE_URL` when set, `sub` = the email of an **existing** user — never auto-provisions).
```json
{ "nest_id": "<nest id>", "label": "optional", "capability": "read" }
```
`capability` defaults to `"read"`. The key is minted only if the ticket's user already holds at least that permission on the nest (the exchange narrows access, it never grants it). Response (201):
```json
{
  "key": "cnst_...",
  "id": "uuid",
  "key_prefix": "cnst_abc123...",
  "label": "PromptOwl read key 1a2b3c4d",
  "nest_id": "<nest id>",
  "capability": "read",
  "mcp_url": "https://<PUBLIC_BASE_URL>/nests/<nest id>/mcp"
}
```
**Plaintext shown once.** Without `label` a unique default is generated. **401** missing/invalid ticket (bad signature, expired, wrong scope/audience, login-style `jti`, or a `cnst_` key); **404** no account for the ticket email; **400** missing `nest_id` or bad `capability`; **403** insufficient permission on the nest (an unknown nest id answers the same 403); **409** duplicate `label`; **429** the user already holds 20 live exchange-issued keys for that nest (revoke some, or reuse one); **503** ticket exchange not configured (`OFFICIAL_COMMUNITY_SSO_SECRET` unset). Exchange-issued keys appear in `GET /auth/keys` with `"origin": "exchange"` and don't count toward the per-user ceiling of 20 manual keys.

### POST `/auth/keys/rotate` (auth required)
Replaces **one** key and returns its new plaintext; the caller's other keys are untouched.

`key_id` names the target. Omitting it is only accepted when the account holds exactly one key (pre-multi-key clients) — with several keys and no `key_id` the server answers **400** rather than guessing which to replace. **404** if the id isn't the caller's.

Scope resolution on the optional `nest_id` field: **absent** → keep the prior scope; **`null` (or `""`)** → clear to a user-level key; **a nest id** → scope to that nest (**404** unless the caller can reach it, and the old key is left alone). The response reports the new key's `nest_id`. Un-scoping has to come from a session or a user-level key — a nest-scoped key calling any `/auth/keys*` route gets **403 `nest_scoped_key`**. Same for `label` (absent keeps the prior label). Supplying a `label` that matches a *different* key of the caller's is **409**; renaming a key to what it is already called is fine.
```json
{ "key_id": "uuid", "label": "optional", "nest_id": "optional" }
```
A rotate keeps the key's `capability` (a read key stays read; clearing a read key's `nest_id` is **400**). The response also reports `nest_id` and `capability`. A caller on a read-only key gets **403**.

### GET `/auth/keys` (auth required)
Lists the caller's keys — id, prefix, label, `nest_id`, `capability` (`read`/`write`), `origin` (`manual`/`exchange`), `created_at`, `last_used_at` — oldest first. Never returns plaintext.

### DELETE `/auth/keys/:keyId` (auth required)
Revoke one key. 404 if the id isn't the caller's. Anything still using it stops working immediately.

### POST `/auth/password` (auth required)
```json
{ "current_password": "...", "new_password": "..." }
```

### PATCH `/auth/profile` (auth required)
Set the caller's display name (≤ 80 chars, trimmed). An empty string clears it, so the UI shows the email. Needs a session or API key even under `AUTH_MODE=open` — the anonymous caller gets `401`.
```json
{ "name": "Alan" }
```
Response: `{ "ok": true, "name": "Alan" }`

### POST `/auth/invite` (admin only)
Creates an invited user and returns a **temporary password** (once) for the admin to hand off. No API key is minted — teammates sign in with the temp password, then mint their own key from the Connect modal.
```json
{ "email": "teammate@x.com" }
```
- New email → user row with `is_invited = 1` and a temporary password.
- Any existing email → `409`, credentials untouched. The error says "already a member" once they've signed in (`is_invited = 0`), or "already invited but hasn't signed in yet" (`is_invited = 1`, including people a nest was shared with). Use Reset password to issue a new temporary password.

`is_invited` clears to `0` on the teammate's first successful login (or when they set their own password).

Response (201):
```json
{
  "temporary_password": "...",
  "user": { "id": "...", "email": "..." },
  "promptowl_sign_in": true,
  "emailed": true,
  "message": "Share this temporary password securely — it won't be shown again."
}
```
`emailed` — email is configured, so the invite email (password + sign-in link) was sent. `promptowl_sign_in` — PromptOwl sign-in is open to everyone, so the teammate may use it instead (the email says so too).

### GET `/auth/teammates` (admin only)
Returns all users + key counts. **Sorted: admins first, then `created_at DESC`.**
```json
{
  "teammates": [
    {
      "id": "uuid",
      "email": "...",
      "name": null,
      "is_admin": true,
      "is_invited": 0,
      "key_count": 1,
      "last_active": "2026-05-15T10:00:00Z"
    }
  ],
  "pending_stewards": ["unregistered@x.com"]
}
```
`is_invited = 1` → user was placeholder-created, has not yet claimed the account.

### POST `/auth/admin/reset-password/:userId` (admin only)
In-platform password reset — **no email server**. Provide a password, or omit it to have one generated and returned **once** for the admin to share.
```json
{ "password": "optional, min 8 chars" }
```
Response: `{ "ok": true, "email": "...", "keys_revoked": false, "temporary_password": "<only when generated>" }`. Invalidates the user's sessions but **keeps their API keys** (a reset shouldn't break a teammate's CLI/MCP). Revoke a key separately (`DELETE /auth/keys/:keyId`) if it may be compromised. The hash is never returned.

### DELETE `/auth/users/:userId` (admin only)
Removes a user — revokes api_keys, sessions, steward rows, and collaborator grants, then deletes the account. `400` if you target yourself; `409` if the user still owns nests (transfer/delete them first). Authored docs on disk are unaffected.

### POST `/auth/promptowl`
SSO via PromptOwl. Used by web UI; not typically called from Postman. Subject to `PROMPTOWL_SIGN_IN_GATE` — when `admin-only`/`disabled`, non-admins (or everyone) get `403` here.

### GET `/auth/admin-status`
Returns whether the caller is the license admin + license metadata.

### POST `/auth/device` / POST `/auth/device/poll`
Device-flow login. Also gated by `PROMPTOWL_SIGN_IN_GATE`. `POST /auth/device` returns `deviceCode` and `clientSecret`. Poll with `POST /auth/device/poll` and body `{ "code": "<deviceCode>", "client_secret": "<clientSecret>" }`; the response is `{ "status": "pending" | "approved" | ..., "token"? }`. Missing or non-string fields → `400`. **Deprecated:** `GET /auth/device/poll?code=...&client_secret=...` still works for older CLIs, but it puts the secret in the URL where access logs can record it.

### GET `/auth/sso`
One-click SSO auto-login from an **official community site** (**not for self-hosted deployments** — see below). A trusted site redirects a signed-in user here with a short-lived, single-use, audience-bound HS256 JWT ticket (`?ticket=...`). The server tries the ticket's signature against every configured official community site's secret (`GET/POST/PATCH/DELETE /admin/community-sites`, plus the legacy `OFFICIAL_COMMUNITY_SSO_SECRET`/`PUBLIC_BASE_URL` env-var pair for backward compatibility), checks `aud` against this deployment's own `PUBLIC_BASE_URL` (not the matched site's `url`, which is a display/uniqueness field only), enforces one-time-use via the ticket's `jti`, then provisions the user and starts a session (same provisioning + `PROMPTOWL_SIGN_IN_GATE` as `/auth/promptowl`). On success → `302` to `/`; on failure → `302` to `/?sso_error=<code>` (the SPA shows a toast). **When no official community site is configured** (i.e. every self-hosted server, by default) the feature is disabled and the endpoint bounces to `/?sso_error=not_supported`. That is the domain lock: without a matching secret no ticket can be verified, so the feature stays exclusive to configured official sites regardless of this redirect. Error codes: `not_supported`, `missing_ticket`, `invalid_ticket`, `bad_audience`, `ticket_used`, `rate_limited`, `sign_in_restricted`, `service_error` (DB/internal fault while redeeming the ticket).

### GET `/auth/oidc/login`
Starts generic **OIDC single sign-on** (Microsoft Entra ID, Google, or any spec-compliant IdP). Superadmin-configurable via `/admin/settings` (`oidc_*` fields) or the `OIDC_*` env vars — see `CONFIGURATION.md → Single sign-on (OIDC)`. Entirely separate from the PromptOwl flows above.

When enabled and fully configured: fetches the issuer's discovery document (cached in-process ~5 min), mints `state` + `nonce` + a PKCE S256 verifier into three short-lived (10 min) httpOnly `SameSite=Lax` cookies scoped to `Path=/auth/oidc`, and `302`s to the IdP's authorization endpoint with `response_type=code&scope=openid email profile`. When disabled/unconfigured → `302` to `/?sso_error=disabled` / `not_configured`. Rate-limited per IP.

### GET `/auth/oidc/callback`
The redirect URI (`<base url>/auth/oidc/callback` — register this exact URI at your IdP). Verifies the `state` param against the flow cookie, exchanges the code at the token endpoint (client secret + PKCE verifier), validates the ID token with the issuer's JWKS (signature, `iss`, `aud` = client id, `exp`, and the `nonce` claim against the flow cookie), extracts the email (`email`, falling back to `preferred_username` for Entra; normalized trim+lowercase), and enforces `oidc_allowed_domains`. Existing users are signed in; unknown users are JIT-provisioned when `oidc_auto_provision` is on (name from the `name` claim), else refused. Every successful login also upserts `users.department` from the optional string `department` claim (trimmed, whitespace collapsed, capped at 120 chars; absent claim clears the stored value) — read by the `oidc_department_tagging` feature (see `CONFIGURATION.md → Department auto-tagging`). On success → session cookie (identical to a password login) + `302` to `/`. On any failure → `302` to `/?sso_error=<code>`; codes: `disabled`, `not_configured`, `discovery_failed`, `provider_error`, `state_mismatch`, `exchange_failed`, `invalid_token`, `email_not_verified` (ID token carries `email_verified: false` — an absent claim is trusted; see the trust assumption in `CONFIGURATION.md → Single sign-on (OIDC)`), `domain_not_allowed`, `not_invited`, `rate_limited`, `service_error` (cause and fix for each: `CONFIGURATION.md → Troubleshooting SSO sign-in`). Flow cookies are cleared on every outcome. Rate-limited per IP.

### GET `/auth/oidc/logout`
RP-initiated logout for an SSO session. Deletes the current session server-side and clears the session cookie plus the `cnst_sso_session` marker. If the issuer advertises an `end_session_endpoint` (Entra/Okta/Keycloak; Google does not), `302`s the browser through it with `post_logout_redirect_uri=<base url>/` so the IdP session ends too; otherwise `302`s straight to `/`. Always clears cookies and always lands on `/`, even if discovery is unreachable. The SPA navigates here (instead of `POST /auth/logout`) only when the non-httpOnly `cnst_sso_session` marker cookie — set on OIDC callback success — is present, so password sessions keep the plain logout.

Related `/admin/settings` fields (GET/PATCH, server admin only — the license admin or a superadmin): `oidc_enabled`, `oidc_issuer` (https URL), `oidc_client_id`, `oidc_client_secret` (**write-only** — PATCH sets/replaces, `null` clears; GET returns only `oidc_client_secret_set: boolean`), `oidc_allowed_domains` (comma-separated), `oidc_auto_provision`, `oidc_department_tagging` (append `dept:<slugified-department>` to a new document's tags on create — create-only, no-op for users without a stored department). Enabling is refused unless issuer + client id + secret are all present. GET also returns `sso_available` (licence feature `sso`, Enterprise). Without it, a PATCH that sets a non-Google `oidc_issuer` different from the saved one, or turns `oidc_enabled` on with one, is refused as a whole — `403 { code: "sso_required" }`, nothing written. Google (`https://accounts.google.com`) works on every plan, and an already-saved enterprise issuer keeps working.

### POST `/auth/token-exchange`
Exchange an IdP ID token for a short-lived, scoped **MCP bearer** (RFC 8693-shaped) — for an external agent acting on behalf of a user your IdP already authenticated. No session, no API key. **Off by default; security-critical** — see `CONFIGURATION.md → Agent SSO (token exchange)`.

Body: `{ "provider": "microsoft" | "google", "subject_token": "<IdP ID token>" }`. Response `200`: `{ "access_token", "token_type": "Bearer", "expires_in" }` — send it as `Authorization: Bearer <access_token>` to `/index`, `/mcp`, and the ticket-eligible `/nests/:nestId/*` routes.

The `subject_token` is verified for signature (provider JWKS, `RS256` pinned), issuer (exact per provider — the tenant-scoped Entra issuer or Google's), audience (your configured client id, so a token minted for another app can't be replayed), and expiry (30s tolerance); then the same `email_verified` + `oidc_allowed_domains` policy as browser login, then resolve/JIT the user (`oidc_auto_provision`) and mint. JIT **fails closed**: auto-provision with an empty domain allowlist refuses with `no_account`.

`404 disabled` unless `sso_token_exchange_enabled` **and** `mcp_signing_secret` **and** that provider's toggle are all set (a disabled server doesn't advertise the endpoint). Rate-limited per IP (`429 rate_limited`). Other codes: `400` `bad_request` / `provider_disabled` / `provider_misconfigured`, `401` `invalid_subject_token`, `403` `email_not_verified` / `domain_not_allowed` / `no_account`, `500` `server_error`.

Related `/admin/settings` fields (GET/PATCH, superadmin only): `sso_token_exchange_enabled`, `mcp_signing_secret` (**write-only** — GET returns only `mcp_signing_secret_set: boolean`), `mcp_token_ttl_seconds` (30–3600), `ms_token_exchange_enabled`, `ms_client_id`, `ms_tenant_id` (directory GUID), `google_token_exchange_enabled`, `google_client_id`. Enabling a provider is refused while `oidc_auto_provision` is on and `oidc_allowed_domains` is empty.

---

## 1a. First-run onboarding (PO-1185)

The Getting started screen. Every route acts on the caller; nest routes check access to the nest. A nest-scoped key gets `403` on every route; a read-only key gets `403` on every POST and on `/onboarding/slack/start`. MCP twins on the server-level `/mcp`: `context_onboarding` (`GET /onboarding`, `/onboarding/connection` and, with `job_id`, `/onboarding/distill/:jobId`), `context_onboarding_update` (dismiss, reopen, nest, apply_recipe) and `context_distill`.

### GET `/onboarding`
The welcome screen's state: `show`, `first_run` (owns no nest and was let into nobody else's), `shared_nests` (how many live nests someone else owns that the caller was let into: collaborator, steward, team share, or a share on one document or folder; a public or org-visible nest they can merely read is not counted), `dismissed`, `nest` (`id`, `name`, `mcp_url`, `server_mcp_url`, `created_at`, `onboarding`: true when this is the nest `POST /onboarding/nest` made for the caller, the only nest `POST /onboarding/recipe` accepts; a nest made another way, or the newest owned nest after that one is archived, gives false), `can_create_nest`, `suggested_nest_name`, `distill.mode` (`server` | `agent`), `connectors.slack` (`configured`, `can_connect`, `connected`, `admin_settings_path`, `reason`, `contacts`). `contacts` lists up to 5 server admins (`name`, `email`) when only an admin can unblock a caller who is not one; otherwise it is empty. On a shared deployment `email` is always `null`. `sources` (`github`, `gdrive`) says which extra buttons the "Add more sources" step shows (`ONBOARDING_SOURCE_BUTTONS` in CONFIGURATION.md); Upload files always shows. `recipe_set` is true once the nest has a recipe, so the recipe step has nothing to apply. While the caller's own Create my nest or recipe apply runs on the same server process, the read waits for it to finish, so it does not answer with a half-made onboarding nest; `context_onboarding` does the same. With several replicas (Helm `replicaCount > 1`), a read served by another replica can still see the moment between the new nest and its record as the onboarding nest.

### POST `/onboarding/dismiss` · POST `/onboarding/reopen`
Skip / Done, and Getting started on Home. Return the new state.

### POST `/onboarding/nest`
Body `{ name? }`. Creates the caller's nest ("<Name>'s nest" by default) through the normal nest-create path. Idempotent: `201` the first time, `200` with the same nest after that.

### POST `/onboarding/recipe`
Body `{ recipe }`, a recipe id from `GET /recipes`. The welcome screen's "Pick what this nest is for": applies the recipe to the nest `POST /onboarding/nest` made for the caller, after it exists (it may already hold the website's drafts). `200 { nest, recipe, state }`; `recipe` is what the apply made, or `null` for `blank`. `400` before the caller has that nest (`state.nest.onboarding` is false for any other nest), `404` for an unknown recipe, `409` when the nest already has a recipe (or any seed): a recipe goes on once. Needs the person's own full credential, like `POST /onboarding/nest`. MCP twin: `context_onboarding_update` with `action: "apply_recipe"`.

### GET `/onboarding/connection?nest_id=&since=`
The connect proof: `{ connected, at, via: "mcp" | "api" | "hootie", client, tool }`. True only when the activity trace holds a read of that nest by the caller at or after `since`: an MCP read tool, a REST read of the nest's content (documents, search, context, export…) with an agent's key, or a Hootie answer. A write does not count, and neither does calling the onboarding routes or `context_onboarding` itself. `client` is what the agent calls itself (self-reported).

### POST `/onboarding/distill`
Body `{ nest_id, url }`. `https` only, port 443, public hosts only (checked again at connect time and on every redirect). A GitHub repository URL is distilled as `{ kind: "github" }`, a Google Drive folder or file link (`drive.google.com/drive/folders/<id>`, `drive.google.com/file/d/<id>`, `drive.google.com/open?id=<id>` or `docs.google.com/document/d/<id>`) as `{ kind: "gdrive" }` with the caller's Google Drive connection, and any other URL as `{ kind: "site" }`. The MCP tool `context_distill` takes the same `url`. A server admin who was not added to the nest gets `404`, and one who was added has the rank they were added with. `202 { mode: "server", job }` starts a job; `200 { mode: "agent", reason, prompt }` when server distill is off or there is no model key for the distill. The distill never uses PromptOwl credits: it uses the nest's own `ANTHROPIC_API_KEY` (nest env), then the server's model gateway (Server settings → Hootie → Model gateway), on every plan. With `DISTILL_SERVER_KEY_ONLY=true` it uses only the server's model gateway. `429` past 3 runs an hour, or while one of yours runs. Needs edit access to the nest. Every distilled document is written as a **draft** (never auto-published, whatever the nest's posture), because its text is model output from an untrusted page; a person reviews and publishes it. The distill follows the approved version of the nest's ontology document (`distill/default-ontology`), or the server's bundled text when there is none, it is archived or its file cannot be read; a draft of it is never read. A server job puts the bundled text into the nest the first time; agent mode writes nothing. Images, raw HTML and links whose target is not http(s), mailto or relative (`javascript:`, `data:`…, inline or reference-style) are removed from the model's markdown (outside code) before the drafts are written. Any editor of the nest may start a distill: it spends the nest's model key, or the server's model gateway (see `DISTILL_ENABLED` in CONFIGURATION.md). One job runs per person at a time, across server processes; a job left running by a restart is closed when the server starts. Needs the person's own full credential (a session, OAuth grant or read-write personal key), like `POST /onboarding/nest`. A GitHub `tree/<ref>` must be a safe branch or tag name (no `.`, `..`, leading dot or `.lock`); a branch with slashes is resolved to the longest matching branch or tag.

### GET `/onboarding/distill/:jobId`
`{ job: { status, phase, done_steps, total_steps, nodes, error, error_code, source_kind } }`. Your own jobs only.

### GET `/onboarding/slack/start?nest_id=`
Browser only. Redirects to `/surfaces/slack/hosted/oauth/self-serve`, which starts the hosted Slack OAuth for a nest you own (needs `SURFACES_SLACK_SELF_SERVE`, or a server admin) and returns to `/?onboarding=slack&slack=connected`.

## 1b. Distill jobs

The API of the Distill page (`/distill`). `POST /onboarding/distill` starts the same jobs with a URL. The MCP tools are under Distill over MCP. The bare path `/distill` is the app page and has no API handler. A nest-scoped key gets `403` on every route.

### POST `/distill/jobs`
Body `{ nest_id, source }`. `source` is `{ kind: "github", repo, ref? }`, `{ kind: "site", url }`, `{ kind: "gdrive", id, name? }`, or `{ kind: "mcp", what }`. `repo` is `owner/repo`, `github.com/owner/repo`, a full GitHub URL or `git@github.com:owner/repo.git`; `ref` is a branch, a tag or a commit. The answers and the limits are those of `POST /onboarding/distill`.

The Distill page no longer sends `{ kind: "mcp" }`: its MCP tab shows the server-level MCP endpoint (`/mcp`) instead, where the caller's own agent calls `context_distill` and the server runs the same job as the page. `{ kind: "mcp", what }` is content outside ContextNest that the caller's own agent reads with its MCP servers, for example `the Notion page "Roadmap"` (`what`: 1 to 500 characters, one line). The server never connects to those servers and never runs this distill: the answer is always `200 { mode: "agent", reason, prompt, ontology_id }`, with or without a model key, and no job is made. The agent reads the content, follows the nest's ontology and writes the documents with `context_create` and `publish: false`, so each one is a draft for review. Every agent prompt asks for `publish: false`.

MCP `context_create` takes `publish` (boolean). `false` writes a draft, whatever the review rules of the nest; omitted or `true`, the review rules decide.

A GitHub read takes the description, the README, the file tree (400 paths), a scan of the repository and at most 30 source code and document files (`.md`, `.mdx`, `.txt`, `.rst`, `.adoc`), all at one commit, in at most 10 model chunks. Secrets and email addresses are removed from the source text before a model call, and from titles, tags and bodies before the write.

A refusal can carry a `code`:

| `code` | Meaning | Next step |
|---|---|---|
| `github_repo_not_found` | GitHub cannot find the repository, or it is private and the caller has no connection | Check the name, or connect GitHub |
| `connection_stale` | The last check of the caller's GitHub access is older than 24 hours, or the app lost access to the repository | Refresh the connection in a browser |
| `connection_error` | The app was removed on GitHub | Reconnect in a browser |
| `private_needs_server_model` | The repository is private and the server has no model; the agent prompt cannot read it | Ask a server admin |

A problem that GitHub reports during the job (for example a `404`) is in `error` and `error_code` of the job.

### GET `/distill/jobs`
`{ jobs }`: the last 10 jobs of the caller, newest first.

### GET `/distill/jobs/:id`
`{ job }`. Your own jobs only.

`{ kind: "gdrive", id, name? }` is a Google Drive folder or file of the caller, read with the caller's Google Drive connection (see Source connections). `id` is the Drive id (10 to 200 of `A-Z a-z 0-9 _ -`); `name` is only the text of the job row. A folder gives its 20 last-changed Google Docs, plain text and Markdown files (not its subfolders); a file over 2 MB is left out. Only the server reads Drive, so without a model key the answer is `409 { code: "private_needs_server_model" }`. No Google Drive connection is `409 { code: "connection_missing" }`. The files are read inside the job: a connection that Google refuses then fails the job with `error_code: "connection_error"`, and a file of a folder that Drive refuses is left out of the run.


### Distill schedules

A saved distill: a source, a nest, a name and a time, for one person. The server runs it with nobody present, in server mode only, as its owner. Each run:

1. reads the source and keeps only the sections (pages, files, Drive files, the MCP answer) that no earlier run of this schedule sent to the model, up to the size of one run; the rest waits for the next run;
2. with nothing new, ends as a `done` job with 0 drafts and makes no model call;
3. writes its drafts into its own folder, `distilled/<name>/<YYYY-MM-DD-HHMM>`, in the time zone of the schedule (UTC for an interval).

The runs are normal jobs: they show in `GET /distill/jobs`, count against the 3 runs an hour, and wait while another distill of the owner runs. A busy refusal is tried again on the next check (every 60 seconds). Any other failure waits for the next time; the third failure in a row pauses the schedule. Each run checks again that the owner can still edit the nest and that the account exists; if not, the schedule pauses at once, with the reason in `last_error`. Removing a person removes their schedules and their source connections. The check skips a nest that is archived, and does nothing while `DISTILL_ENABLED` is off or the server is read-only. A nest-scoped key gets `403` on every route; a read-only key gets `403` on every write. Writes need the person's own full credential.

### GET `/distill/schedules`
`{ schedules: [{ id, name, nest_id, source, locator, every_minutes, at_time, weekday, time_zone, enabled, status, deleted_at, next_due_at, last_run_at, last_success_at, last_job_id, last_drafts, last_error, failures, created_at }] }`: all the caller's own schedules, deleted ones included. `status` is `active` (it runs on time), `inactive` (paused by its owner, or after 3 failed runs in a row) or `deleted` (kept, paused, until its owner restores it or deletes it for good; `deleted_at` is when). `next_due_at` is set for an active schedule only. `last_drafts` is the number of drafts of the last good run (`0`: nothing new).

### POST `/distill/schedules`
Body `{ name, nest_id, source, every_minutes }` or `{ name, nest_id, source, at_time, time_zone, weekday? }`, and `enabled?`. `name`: 1 to 80 characters; it also names the folder of the drafts. `every_minutes`: 60 to 10,080; a new interval schedule runs at the next check. `at_time` is `"HH:MM"` (24-hour) in the IANA `time_zone`; `weekday` is 0 (Sunday) to 6, or `null` for each day; a new time-of-day schedule waits for its time. `source` is a `source` of `POST /distill/jobs`. `201 { schedule }`. Refusals: `400 { code: "needs_server_read" }` for a source that only the caller's agent reads (`mcp`); `409 { code: "needs_server_model" }` when the nest has no model key for the distill or the distill is off; `400 { code: "private_not_schedulable" }` for a private GitHub repository when the caller's GitHub connection keeps no token (a connection made before tokens were kept): connect GitHub again once; `403` without edit access to the nest; `404` for a server admin who was not added to it; `409 { code: "schedule_limit" }` past 20 schedules for each person (deleted ones do not count) and `409 { code: "schedule_rows_limit" }` at 40 with the deleted ones. The caps are checked before the source is read.

### PATCH `/distill/schedules/:id`
Body `{ name?, enabled?, every_minutes? | at_time?, time_zone?, weekday? }`. Switching a paused schedule on checks it again like a create and clears its failures. `{ schedule }`. A deleted schedule is `409 { code: "schedule_deleted" }`: restore it first.

### DELETE `/distill/schedules/:id`
The first delete pauses the schedule and marks it deleted: `{ deleted: true, permanent: false }`. A delete of a deleted schedule removes it for good, with its record of the content already read: `{ deleted: true, permanent: true }`. The drafts of earlier runs stay in the nest either way.

### GET `/distill/schedules/:id/runs`
`{ jobs }`: the last 20 runs that this schedule started, newest first, in the shape of `GET /distill/jobs`. Your own schedules only (deleted ones too); another person's gets `404`. A run that "Run now" starts counts. Jobs from before migration 114 have no schedule and are not listed.

### POST `/distill/schedules/:id/restore`
Brings a deleted schedule back as `inactive` (paused); resuming it (`PATCH { enabled: true }`) checks it again like a create. `409 { code: "schedule_limit" }` when the person already has 20 schedules that are not deleted. A schedule that is not deleted comes back unchanged. `{ schedule }`.

### GET `/nests/:nestId/distill-schedules`
`{ schedules: [{ id, name, status, every_minutes, at_time, weekday, time_zone, next_due_at, source_kind, mine, owner_name, locator, last_success_at, last_drafts }] }`: the schedules of every person that write drafts into this nest and are not deleted, oldest first. Behind the nest access check. Only a person who can edit the nest gets them; a reader, and a server admin who was not added to the nest, gets `[]`. `mine` is true for the caller's own schedule. `owner_name` is the owner's name for another person's schedule (`"Another member"` when the name is empty). `locator` (the source) is given for the caller's own schedule only, because another person's source can be their private repository or Drive. The nest header shows a badge with this list.

### POST `/distill/schedules/:id/run`
Runs the schedule now, also when it is paused. The time of the next run does not change. The answers are those of `POST /distill/jobs`. A deleted schedule is `409 { code: "schedule_deleted" }`.

### Distill over MCP

Three tools, on a nest's own address (`/nests/:id/mcp`) and on `/mcp`. They call the services of the routes above, with the same caps and refusals.

| Tool | Arguments | Data |
|---|---|---|
| `context_distill` | `url` or `source` (as in `POST /distill/jobs`) | `{ mode, job }` or the agent prompt |
| `context_distill_jobs` | none, `job_id`, or `schedule_id` for the runs of a schedule | `{ job }` or `{ jobs }` |
| `context_distill_schedules` | `action` (`list`, `create`, `update`, `delete`, `restore`, `run`), `id`, and the fields of `POST /distill/schedules` (`url` works too) | `{ schedules, nest_schedules? }`, `{ schedule }`, `{ deleted, permanent }` or the answer of a start |

- **The nest.** On `/nests/:nestId/mcp` the path selects the nest; a `nest` in the arguments is ignored. On the deep link `/mcp/nests/:nestId`, all three tools default to the path's nest and refuse an explicit `nest` pointing elsewhere. Neither address returns another nest's jobs or schedules. On plain `/mcp`, `nest` (id, name or slug) is required for `context_distill` and `create`, and narrows the other calls.
- **Who.** Starts and changes need the person's own credential: a session, an OAuth grant with `nests:write`, or a read-write personal key. Unlike the REST routes, a key for one nest works, in that nest. A read-only key gets the jobs and the schedules list. A hired agent and a headless key get none of the three.
- **`update`** takes `name`, `enabled`, `every_minutes`, or `at_time`. With a new `at_time`, a `weekday` or `time_zone` that is left out stays as saved, and `weekday: null` means each day; a schedule that ran on an interval needs a `time_zone`. (`PATCH /distill/schedules/:id` takes the whole timing instead.) `every_minutes` and `at_time` together are `VALIDATION_FAILED`, here and in `create`. A `url` or `source` is `VALIDATION_FAILED`, because the source of a schedule cannot be changed, and so are an update with nothing to change and a `weekday` or `time_zone` without `at_time`.
- **Hootie** is offered `context_distill_jobs` and `context_distill_schedules` only in the person's own conversation, not in an answer about or in a channel. Its card for a change names the schedule and the nest it writes into, and says whether a delete can be undone. There is no card for an id that is not one of the person's own schedules: the answer is "Schedule not found."
- **Errors** are tool errors: `{ code, message, reason?, retry_after? }`. `code` is `DOCUMENT_NOT_FOUND`, `UNAUTHORIZED_ACTION`, `VALIDATION_FAILED`, `PLAN_LIMIT` (the schedule caps) or `VAULT_BUSY` (`reason` `already_running`, `server_busy` or `hourly_limit`, with `retry_after` in seconds). `reason` is the `code` of the REST refusal, or `read_only` on a read-only server.

## 1c. Source connections

A connection belongs to one person and gives no other person a read. The providers are `github` and `google` (Google Drive). Each server needs its own GitHub App (see `GITHUB_APP_ID` in CONFIGURATION.md) and its own Google OAuth client (see `GOOGLE_DRIVE_CLIENT_ID`). A nest-scoped key gets `403` on every route.

### GET `/connections`
`{ providers: [{ id, enabled, connected, account_label, verified_at, stale, error, manage_url }] }`. `enabled` is true when the server has the credentials and the caller can use them. `stale` is true when the last GitHub check is older than 24 hours and the connection keeps no token. It is always false for `google` (Google checks the access on each read) and for a GitHub connection that keeps a token: the server renews that check itself.

### GET `/connections/:provider/start?return_to=`
Browser only: an API key gets `403`. Redirects to the provider. `return_to` is a path of this app. 10 starts an hour for each person. A refusal redirects to `return_to` with `connect_error` (`not_configured`, `base_url` or `rate_limited`).

### GET `/connections/:provider/callback`
The browser return. The state is bound to the browser session, lives 10 minutes, and is used once, before the code is exchanged. Redirects to `return_to` with `connected=<provider>`, or with `connect_error` (`session`, `state`, `denied`, `oauth` or `no_installation`). `installation_id` in the query is ignored. GitHub: the token of the person reads their own list of installations and repositories (the snapshot); no file is read with it. The server keeps its refresh token (or the token, when the app's user tokens do not expire), encrypted at rest. When a private read finds the snapshot older than 24 hours, the server renews it once with that token, with nobody present: a refused token marks the connection in error, and a repository the person lost is no longer readable. Google: the refresh token is kept the same way.

### GET `/connections/google/files?q=`
`{ files: [{ id, name, kind, modified_at, shared }] }`: the folders, Google Docs, plain text and Markdown files whose name contains `q` (all when `q` is empty), the last changed first. Three Drive searches, up to 50 rows each, merged with each id once: the caller's own files, the files shared with the caller ("Shared with me"), and My Drive with the shared drives that the caller can open. `kind` is `folder` or `file`. `shared` is true for an item that the caller does not own (shared with them, or in a shared drive). Needs the person's own full credential. The Google connection stores the person's refresh token, encrypted at rest; the access token lives for one read. A refresh that Google refuses marks the connection in error: connect again.

### GET `/connections/github/repos?q=`
`{ repos: [{ full_name, private, default_branch }], total, truncated }`: at most 50 repositories of the snapshot that the last connect made. Needs the person's own full credential. `truncated` is true when the snapshot stopped at 20 installations or 1,000 repositories.

### DELETE `/connections/:provider`
Removes the connection and its stored token. The GitHub App stays installed on GitHub, and the Google grant stays in the Google account, until the person removes it there.

## 2. Nests

A nest = a context vault (folder of markdown documents + governance state).

### GET `/nests`
Returns owned + shared nests. Archived nests are **absent** — as they are from every other listing, the work inbox, cross-nest search and the MCP index. Each row carries `pinned` — the calling user's own bookmark (see `POST /nests/:nestId/pin`). Nests reachable through `org`/`public` visibility alone are included too and carry `discovered: true` (owned and shared rows carry `false`) — the dashboard's default *My nests* scope leaves them out.
```json
{ "nests": [{ "id": "...", "user_id": "...", "name": "...", "slug": "...", "visibility": "private", "created_at": "..." }] }
```

`?archived=1` inverts it: **only** archived nests, and only ones the caller owns (archive, restore and delete are the owner's, so nobody else has an action to take on one). Each row carries `archived_at`.

### POST `/nests`
```json
{ "name": "My Nest", "description": "optional", "recipe": "product-factory" }
```
Response (201): `{ "nest": { ... } }`

`recipe` is optional: an id from `GET /recipes` (`blank` or none = an empty nest, as before). The recipe is checked before the nest exists, so an unknown one is `404` "Recipe not found" and nothing is created. It is then applied through the seed engine (the same as `POST /surfaces/seeds/apply`), and the response adds `recipe`: `{ id, status, items: [{ kind, target, action, note? }], drafts, suggested_agents }`. Items are folders, documents, CONTEXT.md, glossary definitions, boards, the nest's task stages and channels. Channels are created only where team chat is on; otherwise they are `skipped` with a note, and a later apply creates them. A failed apply never fails the create: `status: "failed"` with `error`. `POST /onboarding/nest` takes the same `recipe`.

### GET `/recipes`
The recipes a new nest can start from: the bundled ones (Product factory, GTM factory, Operations, Ideation) and any in seed-library nests the caller can read, in order, then Blank.
```json
{ "recipes": [{ "id": "product-factory", "name": "Product factory", "purpose": "...", "description": "...", "version": 1, "source": "bundled",
  "gets": { "folders": ["specs/"], "documents": ["Runbook (start here)"], "instructions": true, "definitions": 4,
            "boards": [{ "name": "Build pipeline", "stages": ["intent", "red-team", "..."] }],
            "channels": [{ "name": "builds", "purpose": "..." }],
            "agents": [{ "kind": "key", "handle": "builder", "why": "...", "channels": [] }], "distill": true } }] }
```
A recipe is a seed manifest with a `recipe` block; its `boards`, `channels`, `hire` and `distill` keys are described in `seeds/product-factory/seed.md`. Suggested agents are never hired automatically: until hired or dismissed they appear in `GET /nests/:id/agents/recommendations` as `recipe:<handle>`. MCP: `context_recipes`; `nest_create` and `context_onboarding_update` (`create_nest`) take `recipe`.

With `NEST_CREATION=admins` (the default) only a server admin may create or import a nest; anyone else gets `403` ("Only a server admin can create nests on this server…"). The same rule covers `POST /nests/import` and the MCP `nest_create` tool. `GET /health` reports it as `nest_creation`.

### POST `/templates/save`
Save a nest as a template (PO-1619). Snapshots one nest, read with the caller's own access, into `seeds/<template_id>/` in a template library nest, as **drafts submitted for review**. Approving them in the library is publishing: `GET /recipes` and the seed engine only read a library's approved text, so nothing is offered until every draft is approved.
```json
{ "nest_id": "...", "library_nest_id": "...", "template_id": "acme-ops", "title": "Acme Ops",
  "description": "optional", "recipe_name": "optional", "recipe_purpose": "optional",
  "include_rows": false, "exclude": ["work/drafts"], "dry_run": false }
```
Response (200): `{ "status": "saved" | "partial" | "dry_run", "template": { "id", "version", "title", "library_nest_id" }, "manifest": "<the manifest document>", "items": [{ "kind": "manifest|context|document|table|view|artifact", "source", "library_id", "title", "action": "create|update|unchanged|draft|failed", "review_id?", "error?" }], "left_out": [{ "id", "title", "reason" }], "counts": { ... } }`

- **Who:** an owner or admin of the nest, or a server admin (never a private, sealed nest: `403`), with write access to the library (`403`), on their own full credential (a nest-scoped, read-only or system key: `403`). The library must be listed in `seed_library_nests` with review on, else `422` "is not a template library". A library can't hold a template of itself (`422`).
- **Carried:** folders, documents, CONTEXT.md (as `seeds/<id>/instructions`, target `context`), glossary definitions, shared stage boards (the one matching the nest's task stages is `task_stages`), public channel names and purposes, the suggested agents and tags of the templates the nest itself came from, tables (header only unless `include_rows`), views (each id naming a carried item becomes `nodes/seeds/<id>/…`, the reverse of the apply rewiring) and HTML artifacts. A governed nest gives its approved text only.
- **Never carried** (each document named in `left_out` with its reason): tasks (`task`), agents (`agent`), the people folder (`people`), channels and conversations (`chat`), documents tagged `#private` (`private`), anything that matches a secret pattern (`secret`), documents never approved in a governed nest (`not_approved`), the nest's own `seeds/` area (`library_area`), other types (`unsupported_type`), a view that shows something left out (`view_needs_left_out`), `exclude` matches (`excluded`). Collaborators, stewards, grants, teams and chat history are never read.
- **Versions:** the manifest's `version` is the library's current one + 1, so a re-save drafts the next version and unchanged items are `unchanged`; nests keep getting the approved version until the new drafts are approved.
- **All-or-nothing validation:** the manifest is parsed and size-checked by the seed engine's own rules before any write (more than 50 items or 50 folders: `422`). `dry_run: true` returns the same result and writes nothing. A write that fails for one item is `action: "failed"` and `status: "partial"`.
- MCP twin: `context_template_save` on the server-level `/mcp`.

### GET `/templates/libraries`
Server admins manage templates (PO-1620). Every template on the server, grouped as the New nest picker groups them:
```json
{ "built_in": [TemplateRow], "libraries": [{ "nest_id": "...", "name": "...", "governed": true, "templates": [TemplateRow] }], "marketplace": { "available": false } }
```
`TemplateRow` is `{ id, recipe_id, title, description, version, source: "bundled"|"library", library_nest_id, scope: "org"|"marketplace", retired, status, pending_reviews, gets }`. `status` is `published` (approved and offered), `draft` (saved, never approved: `version` and `gets` null), `retired`, `marketplace` (reserved, never offered) or `invalid` (the approved manifest doesn't load; `error` says why). `gets` is the same shape as `GET /recipes`. `pending_reviews` counts the open reviews on the template's documents. Server admins only (`403`); not with a nest-scoped key. MCP: `context_template_libraries`.

### POST `/templates/libraries` · DELETE `/templates/libraries/:nestId`
Add a library nest `{ "nest_id": "..." }` (it must exist, `404`, and have review on, `422`), or stop using one. Both answer `{ "seed_library_nests": [...] }`; they edit the same list as `PATCH /surfaces/settings` `seed_library_nests`, without the Surfaces flags. Removing a library takes its templates off the picker; its documents, and every nest made from them, are untouched. Removing a nest that is not a library is `404`. Server admins only, on their own full credential. MCP: `context_template_library_add`, `context_template_library_remove`.

### POST `/templates/retire`
```json
{ "library_nest_id": "...", "template_id": "acme-ops", "retired": true }
```
Retire a library template (`retired: false` brings it back). Writes `retired: true` into the template's manifest (or removes it), keeping the rest of the document as written, as a draft submitted for review: it takes effect when a reviewer approves it in the library. Response: `{ template_id, library_nest_id, retired, status: "draft"|"unchanged", manifest_id, review_id }`. Server admin with write access to the library (`403`); a nest that is not a library is `422` (built-in templates ship with the server and can't be retired here); no such template is `404`. MCP: `context_template_retire`.

**Manifest fields (PO-1620):** `retired: true|false` (default false) and `scope: org|marketplace` (default `org`). A retired or `marketplace` template is left out of `GET /recipes` and `GET /surfaces/seeds`, a create with it as `recipe` is `404` "Recipe not found", and a fresh `POST /surfaces/seeds/apply` is `422`. A nest that already applied it may still re-apply or upgrade it; nothing in a nest made from a template changes when it is retired. `marketplace` is reserved: it is never served yet.

### POST `/nests/import`
Imports a folder the browser read, as `{ path, content }` files. Large folders upload in chunks: `{ name, files, partial: true }` creates the nest and stages the first chunk, `{ nestId, files }` stages each further chunk, `{ nestId, finalize: true }` registers the documents. `{ name, files }` with no flags is a one-shot import.

Response (201 one-shot, 200 finalize):
```json
{
  "nest": { ... },
  "documents": 293,
  "rejected": ["../escape.md"],
  "problems": [
    "../escape.md: path escapes the vault",
    "notes/broken: kept as a draft — its version chain no longer reconstructs",
    "notes/bad: not imported — <reason>"
  ],
  "warnings": ["notes/odd: version \"1.1\" is not a whole number of at least 1; imported as 1"]
}
```
- `documents` — how many were imported. `rejected` — paths refused at upload (kept for compatibility); `problems` gives each with its reason, plus documents kept as a draft or not imported. `warnings` — repairs made on the way in (a derived title, a coerced type, a dropped tag, a whole-number version).
- A chunk response carries `rejected`, `problems` and `warnings` for that chunk.
- A step that fails outright returns `{ "error": "Import stopped while uploading files: …" }` (or `… while publishing documents: …`) instead of a generic error; a vault-lock timeout stays `503` with `Retry-After`, and an engine validation refusal stays `400`.
- `.context/` (the source vault's own settings) and `_suggestions/` are dropped before staging and never reported.

### GET `/nests/:nestId`
```json
{ "nest": { ... }, "permission": "owner" | "admin" | "write" | "read", "org_contributor": false }
```
404 if caller has no permission. `setup` is who gets the nest's Setup page and which sections, by `GET /nests/:nestId/setup`'s own rule: `{ "role": "owner" | "editor", "sections": [...] }`, or `null` for someone that route refuses (a read-only member, whatever steward role they hold; a share-grant-only reader). The app shows its Setup entry by this field alone. `org_contributor: true` means this caller may suggest documents and edits here as drafts for review (see *Org contributors* below); their `permission` stays `read`. `nest.org_domains` is returned to owners and admins only. For the shared nest of a one-on-one conversation, the response also has `one_on_one: { "stopped": boolean, "people": [{ "email", "name" }] }`. `stopped` is `true` after either person stops the shared nest. `people` are the two people in the conversation, who read the nest. They are not collaborators, so `GET /nests/:nestId/collaborators` does not list them. Other nests have no `one_on_one` field.

### PATCH `/nests/:nestId` (owner/admin)
Rename a nest and/or change its description.
```json
{ "name": "New Name", "description": "What this nest holds" }
```
Both fields optional; only the ones present change. `description: null` or `""` clears it. A new `name` re-derives the nest's slug, so it must contain a letter or number and not collide with another nest of the same owner (`400`). Shared collaborators with write access get `403` — renaming changes user-visible URLs. Returns `{ "nest": { ... } }`.

### DELETE `/nests/:nestId`
Owner only. Permanent — documents, versions and governance state all go.

### POST `/nests/:nestId/archive`
Owner only (same gate as delete, license-admin caretaker branch included). Puts the nest away without deleting anything: `{ "archived": true }`.

An archived nest is capped at `read` for **everyone**, the owner included — one guard in `resolveNestAccess`, so every REST route, MCP tool and workflow gate refuses writes. It also disappears from `GET /nests`, `/me/work`, `/me/drafts`, `GET /search`, the MCP nest index, and `GET /nests/:nestId/mcp` (404 — a pinned nest id or a nest-scoped key stops answering). Its published `/p/:slug` links return the standard not-found page. Nothing is unpublished or deleted.

**Open mode is included.** `AUTH_MODE=open` grants every caller `owner` without resolving access at all, so the cap cannot reach it either; the nest middleware checks `archived_at` directly on that path — an archived nest answers `403` to anything but a `GET` (bar the lifecycle routes, which must stay open or the nest could never be restored) and `404` on its MCP transport, exactly as in key mode.

Three surfaces sit outside the `/nests/:nestId` auth chain, so the permission cap cannot reach them and each carries its own `archived_at` check: `/p/:slug` (via `getPublishBySlug`), `POST /hooks/:token` (404 while archived — a trigger hook must not keep creating agent runs in a nest that was put away), and `schedulerTick`, which skips archived nests. All three are suspended, not disabled: restoring the nest brings its links, hooks and schedules back with no re-wiring. `schedulerTick` also skips the schedule of a paused metacognition agent: no run is created and the schedule's clock and count stay put until the agent is resumed. Its inbound hooks answer `409` and make no run.

Archiving also drops any pending `nest_archive` deletion request for the nest — the ask has been granted, and a row left pending could not be actioned afterwards (the honour route needs write tier, which an archived nest denies everyone). A pending `nest` **deletion** request does survive archiving and cannot be honoured from the queue while archived; the owner deletes the nest directly (`DELETE /nests/:nestId` stays open to them) or restores it first.

### POST `/nests/:nestId/restore`
Owner only. `{ "restored": true }`. Puts everything back exactly as it was — same documents, versions, stewards, links.

Editors, who cannot archive directly, ask via `POST /nests/:nestId/request-deletion` with `targetType: "nest_archive"` (see *Deletion requests*). Honouring that request archives instead of deleting.

### POST / DELETE `/nests/:nestId/pin`
The caller's own bookmark on this nest: `{ "pinned": true }` / `{ "pinned": false }`. Idempotent in both directions.

**Read-tier, deliberately.** A pin changes nothing about the nest and is visible to nobody else, so any caller who can see the nest may pin it — a read-only collaborator, and someone who reaches the nest only through a single document or folder share grant, both included. It is not ungated: a caller with no access at all gets `404` (not `403`), so the endpoint can't be used to probe which nest ids exist.

Idempotent under concurrency, not just in sequence: two simultaneous pins of the same nest both answer `200` rather than one tripping the composite primary key.

Pins are per `(user, nest)` in the `nest_pins` table and cascade with the nest. Each row of `GET /nests` carries `pinned` for the calling user, and the dashboard floats pinned nests to the top of the grid under either sort.

Where pins show: the All nests grid floats them to the top under either sort and offers a **Pinned** scope; the left rail lists pinned nests first (by name), then the rest in its usual order (the open nest first, then by name); the nest header carries the same toggle. Archived nests drop out of all three, as from every listing.

**Agents (PO-1441).** `GET /index` (JSON and markdown) and the server-level MCP `nest_index` carry `pinned` per nest for the caller. The server-level MCP tool `nest_pin` — `{ "nest": "<id, name or slug>", "pinned": true | false }`, `pinned` defaulting to `true` — is the twin of this route: `structuredContent` is `{ "nest": { "id", "name" }, "pinned" }`. A key pins for the person who owns it. A nest the caller can't read, an archived nest, or (for a nest-scoped key) any nest but its own answers a `NOT_FOUND` tool error. Read-only keys aren't offered it; read-only OAuth grants and headless keys are refused it; the suspend and license gates apply as to every write.

### Document pins — `/nests/:nestId/pins` (experimental, `EXPERIMENTAL_DOC_PINS`)
**Experimental — may change or disappear.** Every route here answers `404` while `EXPERIMENTAL_DOC_PINS` is off (a superadmin turns it on under Settings → Features, live; `/health` reports `experimental.doc_pins`). License-gated like the governance views, `GET` included (`503` unlicensed past the Free tier).

Two kinds of pin on a document:
- **Editorial** (`scope: "nest"`) — pinned for everyone, in an order the steward chooses. Who may write: the nest owner, a nest admin, the server admin, or a **reviewer steward scoped to the whole nest**; everyone else (write collaborators and editor stewards included) gets `403`. Archived nest → `403`.
- **Personal** (`scope: "user"`) — the caller's own bookmark, visible to nobody else. Needs only read access to the document. Allowed on an archived nest too — a bookmark is the reader's own, not nest content (the same as a dashboard nest pin).

**GET** `/nests/:nestId/pins` (read+, including document/folder grantees) →
```json
{ "editorial": [{ "node_id": "nodes/start-here", "scope": "nest", "title": "Start here", "type": "document",
                  "status": "approved", "position": 0, "pinned_by": "steward@acme.com", "pinned_at": "…" }],
  "personal": [ … same shape, scope "user" … ],
  "can_pin_editorial": true }
```
Both lists are filtered by the same read rules as documents: a pinned document the caller can't read is left out, and a pin whose document no longer exists is never returned. `pinned_by` (an email) is returned only to callers who can pin for everyone; it is `null` for everyone else.

**POST** `/nests/:nestId/pins` `{ "node_id": "nodes/start-here", "scope": "nest" | "user" }` → `201 { "pin": …, "created": true|false }`. Idempotent — pinning what is already pinned answers `201` with `created: false`. A new pin goes to the end of its list. Each list holds at most 50 pins (`400` past that; approximate under concurrent writes on Postgres, where simultaneous pins can overshoot it by the number of racers). Pins in your own list that you can no longer read (a revoked grant or team share), and editorial pins whose document is gone, don't count — they are pruned when you next pin. Unknown or unreadable document → `404`; bad `scope` → `400`.

**DELETE** `/nests/:nestId/pins?node_id=…&scope=nest|user` → `{ "unpinned": true|false }`. Idempotent. A personal unpin only ever removes the caller's own pin.

**PUT** `/nests/:nestId/pins/order` `{ "node_ids": ["nodes/b", "nodes/a"] }` (editorial writers only) → the same body as `GET`. `node_ids` must name every editorial pin the caller can see exactly once (`400` otherwise — reload and retry); pins hidden from the caller keep their slots. On Postgres a pin added concurrently with a reorder can land with a stale position (reads tie-break on pin time, then id).

Read-only API keys may `GET` but not write (`403`); named system keys (`cnst_sys_…`) get `403` on every pins route — pins are a person's curation, not content a sync carries.

The document id travels in the body/query rather than the path because node ids contain slashes: a `/nodes/:nodeId/pin` suffix can't be told apart from a document whose slug is `pin`.

Pins live in `node_pins` (migration 071). A deleted document takes its pins with it and a moved one carries them; a deleted user takes their personal pins (editorial pins they made stay — they belong to the nest); leaving a nest (`POST /me/nests/:id/leave`) or being removed as a collaborator drops that person's personal pins there, unless they still reach the nest another way (a team, a share grant); a deleted nest takes all of them. Not part of `/me/stream` yet.

**App pins (PO-1613).** Every pin carries `"app": true|false`: `true` when the pinned node is a §1.12 view whose layout has an html block (the same test as `view_app.available` on the node read). The web app shows app pins as icon tiles that open the view as the app, full screen (`?doc=<id>&app=1`): pins for everyone (`scope: "nest"`) on the nest's front, and your own pins (`scope: "user"`) on your Home. There is no separate store: pin and unpin with the routes above.

**Pin anything you open (PO-1634).** Every pin also carries `"kind"` — `app`, `view` (a view without an html block), `table`, `artifact` (the product's hosted dashboards and decks), `board` or `document` — and `"tile": true|false`. Everything but a document is a tile; a document is a list row under Pinned. A **saved board** pins with `node_id: "board:<board id>"` on the same routes (`POST /nests/:nestId/pins { "node_id": "board:…", "scope" }`, `DELETE …?node_id=board:…`); it comes back with `"type": "board"` and the board's name as `title`. A board pin is shown only to someone who reaches the nest's boards (a member, a team, the nest's visibility — not a document or folder grantee) and, for a private board, only to its creator; a private board can't be pinned for everyone (`403`), and someone else's private board answers `404`, the same as a missing one. A deleted board takes its pins with it. Board tiles keep their place when a curator reorders the pins (they are not part of `PUT /pins/order`).

**GET** `/me/apps` (experimental, same switch; `404` while it is off) → your Home pins: your own pins across every nest you can still read, oldest pin first. `apps` are the tiles (every kind but `document`); `documents` are the rows under Home's Pinned.
```json
{ "apps": [{ "nest_id": "…", "nest_name": "Fernhill", "node_id": "board:3f2…", "title": "Pipeline board", "kind": "board", "pinned_at": "…" }],
  "documents": [{ "nest_id": "…", "nest_name": "Fernhill", "node_id": "nodes/icp", "title": "ICP", "type": "document", "pinned_at": "…" }] }
```
An item you can no longer read (a revoked grant, a removed share, a board made private by someone else) is left out, with its title and nest. MCP (server-level): `context_app_pins` (no `nest`: your Home pins, tiles in `home` and rows in `documents`; `nest`: the tiles pinned to that nest's front for everyone (`apps`; your own tiles live on Home) and the documents pinned there, yours too (`documents`), that you can see, each with `kind`; offered to read-only keys) and `context_app_pin` `{ nest, node | board, target: "home" | "nest", pinned? }` (any kind; `board` is a saved board's id, or pass `node: "board:<id>"`; `target: "nest"` needs the same curators as `scope: "nest"`).

### GET `/nests/:nestId/setup`

What the nest's Setup page shows (PO-1635), in one read: the five sections in order, Template, Sources, Agents, Who can read it, Where it opens. Nothing new is stored; each part is read under the gate its own store already has. MCP twin: `context_nest_setup` (a read tool; same service, same answer).

- **Owner or nest admin:** `role: "owner"`, all five `sections`, `template` (the recipes applied when the nest was made), Slack conversations bound to the nest with `connected` / `can_connect`, every distill of the nest, the keep-current (metacognition) agents, and `opens_on`.
- **Editor:** `role: "editor"`, `sections: ["sources", "agents", "access"]`; `template`, `sources.slack`, `agents.list` and `opens_on` are `null`; `distills` lists only the distills this person ran; `access.can_change` is `false`.
- **Read-only member:** `403`. **No access:** `404`, nothing about the nest.

```json
{
  "nest_id": "…",
  "role": "owner",
  "sections": ["template", "sources", "agents", "access", "opens-on"],
  "template": { "blank": false, "applied": [{ "id": "operations", "name": "Operations", "purpose": "…", "version": 1 }] },
  "sources": {
    "slack": { "connected": true, "can_connect": false, "conversations": [{ "name": "deals", "kind": "public_channel", "status": "active" }] },
    "distills": [{ "url": "https://fernhill.example/", "status": "done", "at": "…", "drafts": 9, "runs": 1, "mine": true }]
  },
  "agents": { "available": true, "can_manage": true, "list": [{ "node_id": "nodes/curator", "name": "Curator", "enabled": true, "managed_by_slack": false }] },
  "access": { "visibility": "private", "people": 5, "review_on": true, "can_change": true },
  "opens_on": "documents"
}
```

Changes go through the routes that already make them: recipes, `POST /onboarding/distill`, `/nests/:nestId/metacognition`, collaborators and instructions, and `PATCH /nests/:nestId/settings` (`opens_on`).

### GET `/nests/:nestId/settings`
```json
{
  "stewardship_enabled": false,
  "allow_self_approve": false,
  "prime_only_review": false,
  "prime_tags": ["prime-document"],
  "always_include_tags": ["always-include"],
  "done_tags": ["done"],
  "task_rules": {
    "exclusive_namespaces": [],
    "default_stage_tag": null,
    "surfaces": [],
    "default_surface": null,
    "ticket_numbering": true,
    "ticket_prefix": "PO",
    "ticket_start_at": null,
    "stage_order": [],
    "stage_styles": {},
    "priorities": []
  },
  "require_push_confirmation": false,
  "creator_is_reviewer": false,
  "review_sla_hours": null,
  "access_log_enabled": true,
  "org_contributions": "off",
  "org_domains": [],
  "slack_link_access": "ask_owner",
  "opens_on": "documents"
}
```

### PATCH `/nests/:nestId/settings` (admin/owner)
```json
{ "stewardship_enabled": true, "prime_only_review": true, "prime_tags": ["prime-document"] }
```

Every field is optional; only the ones present are changed.

- `allow_self_approve` — owner/admin writes publish immediately instead of drafting.
- `prime_only_review` — in a governed nest, only **prime** documents need approval; everything else self-publishes. Off by default.
- `prime_tags` — tags that mark a document prime. Accepts an array or a comma-separated string; stored and returned normalized (no leading `#`, lowercased, deduped). See `STEWARDSHIP.md → Prime documents`.
- `always_include_tags` — tags that mark a document **always-include** (default `["always-include"]`): its approved text is pushed to every agent and model that enters the nest — see [Always-include documents](#always-include-documents-standing-instructions). Same input and normalization as `prime_tags`; an empty list leaves only the per-document flag. Owner/admin, like every field here. Works with stewardship on or off.
- `done_tags` — tags whose Board columns mean "done" (default `["done"]`). A **task** whose tags change to include one gets `metadata.completed_at`; removing it clears the stamp. Same input and normalization as `prime_tags`. An empty list turns completion off. Applies to future moves only — tasks already carrying the tag are not stamped.
- `task_rules` — how a nest keeps its task board tidy and numbered. PATCH replaces the whole object, so send every key you want kept. An unknown key or a bad value is `400` and nothing in the body is applied. Defaults leave everything off, so a nest that never sets it behaves as before. Nothing in it is specific to any organisation: the prefix and surfaces are yours to define.
  - `exclusive_namespaces` — tag namespaces a task may hold only **one** tag from (`["stage"]`: `#stage:backlog` and `#stage:done` can never both be on a task). Adding a tag from the namespace swaps out the old one on create, update, bulk `add_tags` and board moves, so a board whose columns are that namespace never shows a card twice. A create that names two tags from one namespace is `400`.
  - `default_stage_tag` — the tag a new task gets when it arrives with none from an exclusive namespace (`"stage:backlog"`), so every new card lands in a column.
  - `surfaces` — the product areas a nest sorts its tasks into, in priority order: `[{ "name": "Community Nest", "tags": ["community"] }]`. `name` is unique. A task is in the first surface that has any of its tags. Surfaces drive filters, board lanes and the create dialog (which adds the surface's first tag). They are **not** part of the ticket number, so retagging a task between surfaces never changes it.
  - `default_surface` — the `name` of the surface the create dialog preselects. `null`: none. It has no effect on numbering.
  - `stage_order` — the columns of the stage group in workflow order, as bare values: `["backlog", "in-progress", "in-review", "done"]`. The group is the namespace of `default_stage_tag`, else the first of `exclusive_namespaces`. A board grouped by it opens in this order (until someone reorders it by hand), and so does `GET /boards/:id/items`. Empty means alphabetical.
  - `stage_styles` — display name and colour per stage in `stage_order`: `{ "in-progress": { "label": "Doing", "color": "sky" } }`. `label` is 1–24 characters; `color` is one of `red, rose, orange, amber, green, emerald, teal, cyan, sky, indigo, violet, pink, slate`. Renaming changes only the label — the stage key, which is the tag tasks carry, never changes. `400` for a style on a stage not in `stage_order`.
  - `leave_stage_sections` — body sections a task needs before it may leave a stage (PO-1464): `{ "backlog": ["Examples"] }`. A tag edit that drops `<stage namespace>:backlog` (REST, the UI, a bulk move or MCP `context_update` and `context_bulk_update`) is refused with `400` "Add the Examples section before this task leaves backlog." until the body has a heading with that name (any level, any case). A heading inside a code block also counts: the rule checks heading lines, it does not parse Markdown. It applies to everyone, owners included. Only an owner or admin sets it; a settings save that leaves the field out keeps the stored value, so send `leave_stage_sections: {}` to clear the rule. A task created directly in a later stage is not checked: the rule applies to a move. Up to 10 sections per stage, each 1–60 characters.
  - `priorities` — the nest's priority levels, most urgent first: `[{ "key": "p0", "label": "P0 — Drop everything" }, …]`, 2–8 levels. A level sent as only a label gets a key made from it. Empty or absent means the defaults (`urgent`, `high`, `medium`, `low`). Every write that sets a priority (REST, bulk update, MCP) is checked against this list, and priority boards, sorting and filters follow it. A task keeps the key it was given: removing a level never rewrites tasks, it just stops being offered.
  - `ticket_prefix` — the nest's single ticket prefix: 2–6 capitals or digits starting with a letter (`"PO"`). Required to turn numbering on (`400` otherwise). A nest that has never saved `task_rules` gets one derived from its name (leading acronym, else initials, else the first three letters, else `TASK`), pinned the first time a ticket is issued so a later rename does not change it. Changing it only affects tickets issued afterwards: `PO-9` and `ENG-9` are different tickets, and issued ones keep their numbers.
  - `ticket_start_at` — whole number ≥ 1, the first number issued. Saving it raises the counter to `start_at - 1`, never lowers it, so a team moving from another tracker keeps its sequence.
  - `ticket_numbering` — number tasks as they are created. On by default: a nest with no saved `task_rules` numbers its tasks; opt out by saving `ticket_numbering: false`. One counter per nest, allocated in one atomic statement, so two people (or agents) creating tasks at the same moment always get different consecutive numbers. The number is stamped once as the tag `#ticket:po-12` (shown as `PO-12`) and never changes. The tag is the only place it is stored; searching `PO-12` (REST `/search`, MCP `context_search`) or listing with `tag=ticket:po-12` finds the task. The tag is server-assigned: a client cannot add, edit or remove it. Number the tasks a nest already has with the backfill below. Turning numbering on (and every backfill) first raises the counter to the highest number already on a task under the current prefix, so a nest imported with `#ticket:` tags already on its documents never repeats one. Settings do not travel in a nest export (only documents do), so the importing nest sets its own `task_rules`.
- `slack_link_access` — what a Slack account link from a card in this nest does when the person cannot open the nest yet (PO-1624). `"ask_owner"` (default for new nests): files an access request for view access to the nest; the owner and admins decide it in their inbox (`/access-requests`), and the link page tells the person the owners were asked. `"automatic"`: adds the person as a `read` collaborator at once (the PO-1576 behaviour). `"off"`: grants nothing and files nothing; the link page says to ask an owner. A sealed personal (DM) nest or a channel's own nest never grants or asks, in any mode. Any other value is `400` and nothing in the body is applied. Upgrade (migration `117_nest_slack_link_access`, formerly `109_…` and `114_…`): a nest that already had a Slack binding (not removed) is set to `"automatic"`, so its behaviour stays; every other nest is `"ask_owner"`.
- `require_push_confirmation` — the **Push Confirmation Gate** (see below). **Superadmin-only to SET**: a PATCH carrying this field from anyone who is not a server superadmin is refused with a per-field `403` (`{ "error": ..., "field": "require_push_confirmation" }`) and no other field in the same body is applied. Readable by anyone who can read the nest. Off by default.
- `creator_is_reviewer` — in a governed nest, whoever creates a document becomes its document-scope `reviewer` and v1 publishes immediately; later changes go through review as usual (the creator approves teammates' changes, another reviewer approves the creator's). Prime documents still draft. Future creates only. Off by default. See `STEWARDSHIP.md → Creators review their own documents`.
- `review_sla_hours` — review SLA in whole hours (`1`–`8760`), or `null` (or `0`) for off, the default. When set, a review left pending that long escalates **one rung**: from the document's own reviewers to its **tag**-scope reviewers, then **nest**-scope reviewers, then the **nest owner** — each rung getting the same window before the next. Escalating notifies the new rung (a `review_escalated` inbox row linking the document, a Slack/Teams post — through the server-wide webhooks by default, in the same digest as review requests, and through any per-nest connector subscribed to `review_escalated` or `"*"` — and an email to each escalated reviewer when SMTP is configured); it never changes who may approve, and the submitter is never a recipient. Any other value → `400`, with nothing in the body applied. Inert while off and in ungoverned or archived nests. See `STEWARDSHIP.md → Review SLA escalation`.
- `access_log_enabled` — record reads, retrievals and exports of this nest's documents in the activity log (see `GET /nests/:nestId/activity-log`). **On by default.** Any nest admin may turn it on; turning it **off** is owner / server-admin only — anyone else gets a per-field `403` (`"field": "access_log_enabled"`) and nothing in the same body is applied. Takes effect for the next read; rows already recorded stay until the retention window prunes them.

- `org_contributions` — `"off"` (default) or `"drafts"`: anyone in the organization may suggest documents and edits on this nest without being added, always as drafts that go to review. See *Org contributors* below. Turning it on needs the nest's visibility to be `org` (`400` otherwise); if the nest later leaves `org` the stored value stays but admits nobody. On a shared deployment (`SHARED_DEPLOYMENT=true`) it also needs a non-empty `org_domains` — enabling without one, or emptying the list while it is on, is `400`. Any other value is `400`. Like every field here, a refused body writes nothing.
- `org_domains` — the email domains that count as the organization, e.g. `["acme.com"]`. Required on a shared deployment, optional (a further restriction) on a self-hosted one. Each entry is trimmed, lowercased and stripped of a leading `@`; wildcards, schemes, ports and paths are `400`. Matched **exactly**: `acme.com` does not admit `eng.acme.com` or `evil-acme.com`. Only an email an identity provider vouched for counts (see below).

- `opens_on` — which of the nest's three views it opens on: `"chat"`, `"documents"` (the default) or `"stream"`. Anyone who can read the nest reads it here and as `nest.opens_on` on `GET /nests/:nestId`; owners, nest admins and the server license-admin set it. Any other value is `400` and nothing in the body is applied. Chat applies only to someone who has the nest's chat (`chat: true` on `GET /nests/:nestId`); anyone else lands on Documents. MCP twin: `context_opens_on` (omit `opens_on` to read, give it to set).

Turning stewardship **off** wipes stewards and pending reviews and is owner-only; the other fields are non-destructive and never change the state of anything already published.

### Org contributors

On an `org` nest with `org_contributions: "drafts"`, a person **in the organization** who holds nothing above `read` may:

- create a document — `POST /nests/:nestId/nodes` with `title`, `content`, and optionally `tags`, `folder`, `type: "document"`;
- propose an edit to a document they can read — `PATCH /nests/:nestId/nodes/:nodeId` with `content`, `append`, `title`, `description`, `tags`, `changeNote`;
- revise their own pending draft the same way, and send their own draft to review (`POST …/submit-review`);
- see their own drafts — `GET /nests/:nestId/contributions/mine`.

Both writes land as a **draft submitted for review** and answer with the review (`{ "node": …, "review": { "id": … }, "org_contribution": true }`). They never publish, whatever the nest's postures say: `creator_is_reviewer`, `prime_only_review`, self-approve and task-skip-review don't apply, and the contributor is never made a steward. The published text, and what every other reader sees, stays the same until a reviewer approves. Any other field (`prime`, `status`, `type` other than `document`, schedules, models, task or custom fields) is `403`. A proposal is refused before anything is written when someone else's change is under review on that document (`423`), when the working copy holds someone else's unreviewed draft (`409`), or when the contributor can't read the document (`404`). A contributor may have at most **25 open suggestions per nest** (newest version an unreviewed one they wrote; `429` past that, and a decided suggestion frees its slot), and a suggestion's text is capped at 500,000 characters (`413`). A duplicate title on create is `409` with a message that doesn't name the existing document.

Who counts as in the organization:

| Deployment | Who |
|---|---|
| Self-hosted, no `org_domains` | any signed-in person (the same boundary `org` visibility uses) |
| Any deployment with `org_domains` | a person whose email domain **equals** one entry **and** whose address an identity provider verified (`users.email_verified_at`, set on a PromptOwl sign-in, or an OIDC sign-in / IdP token exchange whose token vouches for the address: `email_verified: true`, or — on a single-organization server only — an absent claim with an `email` claim present; never Entra's `preferred_username` fallback) |
| Shared deployment, no `org_domains` | nobody |

A password sign-up never verifies an address, so on a domain-limited nest it never qualifies — otherwise anyone could register `x@acme.com` and claim the domain. An existing SSO user becomes verified at their next SSO sign-in.

What it is **not**: a permission. The caller's nest permission stays `read`, and the request gate admits exactly the two routes above for them, so everything else that needs `write` or more still refuses them — approve, reject, delete, move, discard, bulk actions, settings, visibility, collaborators, teams, hooks, env, connectors and the rest. Only a person's own full credential contributes: a browser session, an unscoped personal API key, or an MCP OAuth grant. A nest-scoped key, a read-only key, a named system key, a headless key, a PromptOwl service ticket and the anonymous caller get nothing new. A nest that holds agent writes (`require_push_confirmation`) refuses contributions over a key or MCP with `403` (a held write would later replay on the confirmer's authority); people still contribute from the web app. Archived nests take no contributions.

MCP `context_create`, `context_update` and `context_submit_review` behave the same way for an org contributor: a draft sent to review, with `org_contribution: true` and the `review` in the structured result. `context_update` names the document by `id` or `title`, so a contributor's `context_update` carrying an `id` and a different `title` is refused rather than silently dropping the rename.

Someone still has to approve: on a nest with no reviewer steward, that is the owner or a nest admin, exactly as for any other draft.

### GET `/nests/:nestId/contributions/mine`
The caller's own unpublished documents in this nest — every document whose newest version is an unreviewed one they wrote — with the draft text:
```json
{ "contributions": [{ "node_id": "nodes/idea", "title": "Idea", "version": 1, "status": "pending_review", "created_at": "...", "review_id": "...", "content": "..." }] }
```
Read tier. Only the caller's own rows can appear (the author is part of the query). This is how an org contributor, who otherwise reads approved content only, finds their drafts again.

## Structure rules

A nest's structure rules decide which folders may exist, which node types each holds, how folders and files are named, which template a new document starts from, and which sections and files are required (spec §11.1.1; `docs/prds/structure-rules.md`). They live in the nest's own `.context/config.yaml` and are judged by the engine. With `structure.enforce: true`, every write that breaks a rule is refused with a `400` naming the rule; otherwise the rules only report.

### GET `/nests/:nestId/structure?folder=&report=1`
Anyone who can read the nest. Returns the rules (`enforce`, `closed`, `folders`, `templates`), `resolved` (the rule and template governing `folder`, when given), `rules` (the saved blocks as written), `yaml` (the same, for display) and `types` (the node types this server accepts).

`report=1` (or `true`) adds `violations`: every document and folder that breaks a rule, `{ code, path, rule, message }`. The report names documents of every status, drafts included, so it needs read access to the whole nest. A visibility-only reader of a public or org nest, or a reader a governed nest narrows, gets a `403` for it. A direct message or private channel the caller is not in is left out of the report (and of the `violations` count a `PUT` returns), like everywhere else.

### PUT `/nests/:nestId/structure` (owner/admin)
```json
{ "structure": { "enforce": true, "closed": false }, "folders": { "clients/{client}": { "folder_name": "/[a-z]+-[0-9]{3}/" } }, "templates": {} }
```
Replaces the three rule blocks; every other key in the config, its comments and its line endings are kept. `{}` clears the rules. Never a nest-scoped API key.

- `200` → the compiled rules and `violations`: how many existing documents and folders break them. The count is `null` if it could not be computed, but the rules are saved either way.
- `400` → a body that isn't an object, a key other than `structure`/`folders`/`templates`, or a rule that doesn't compile: `{ "error", "fieldErrors": { "<rule key>": "<reason>" } }`. Nothing is written.

### POST `/nests/:nestId/structure/check`
The validation API the Structure page and the create forms use. Read tier; owner/admin when `rules` is sent.
```json
{ "rules": { … }, "tests": [{ "folder": "clients/acme-042/meetings", "title": "2026-10-07 Kickoff", "type": "document", "body": "## Decisions\n" }], "folders": ["clients/globex-117"], "report": true }
```
- `rules` — a draft to judge instead of the saved rules.
- `tests` — at most 50. Each result is `{ ok, slug, generated?, violations }`. Sections are judged only when `body` is sent. A test with `file_name` or `folder_name` instead tries that one name format.
- `folders` — at most 50. Each result is `{ folder, violations, creates: { folders, files } }`: what creating the folder would scaffold.
- `report: true` adds `report.violations` for the draft, under the same whole-nest read rule as `GET`.

A draft that doesn't compile answers `200` with `{ "error", "fieldErrors" }` and empty results: live typing is not a failed request. A malformed body, or more than 50 tests or folders, is a `400`.

## Push Confirmation Gate

When a nest has `require_push_confirmation` on, a document written by an agent or script — through the MCP `context_create` tool, `POST /nests/:id/nodes` with an API key, or a bulk `POST /nests/:id/publish` — is **held** as a pending record instead of applying. It lands only after a reviewer confirms it in the web UI. Superadmin-set; default off (immediate-apply, as before).

**What the gate covers.**

| Surface | Gated? |
|---|---|
| MCP `context_create` | Yes — always; MCP is an agent surface whatever it authenticated with. Returns a `PENDING_CONFIRMATION` tool error, because nothing was created. |
| `POST /nests/:id/nodes` with `Authorization: Bearer cnst_…` | Yes → `202`. |
| `POST /nests/:id/nodes` from a session cookie (a person in the web UI) | **No** — the gate holds writes nobody watched being made; the person creating a document is the one who would confirm it. |
| `POST /nests/:id/publish` (bulk) | Yes — on any credential → `202`. |
| Edits to existing documents (`context_update`, `PATCH /nodes/:id`) | **No** — use stewardship review, which is built for changes to documents that already exist. |
| `context_delete`, `context_move` | **No.** |
| Document uploads — MCP `context_upload` (pdf/pptx/docx/xlsx), `POST /nodes/pdf` and `/nodes/office` with an API key | **Refused** (`403` / `UNAUTHORIZED_ACTION`) unless the key is always-allowed: a held push can't carry a file. Image/video assets are not gated. |
| `context_bulk_update`, `POST /nodes/bulk-update` | **No** — edits only, and anything that would need review is skipped rather than drafted. |

So the gate is a checkpoint on documents an agent *creates*, not a general write lock on the nest. Pair it with stewardship if every change needs review.

### POST `/nests/:nestId/publish`

The bulk write endpoint. Body: `{ documents?: [{ title, content, type?, tags?, scope?, folder?, description?, schedule?, model?, construct? }], context_md? }`. `schedule`, `model` and `construct` are for agents and skills, with the rules of `POST /nests/:nestId/nodes`; a document with a bad value is listed in `failed` and the rest are written. On a gated nest these values are checked when the push is confirmed, not when it is held.

- **Ungated nest, or a whitelisted key** → applies immediately: `201 { published, context_md_updated, node_ids, skipped, failed }` (unchanged — see §8b for the full contract).
- **Gated nest, non-whitelisted credential** → held: `202` (identical body from `POST /nests/:id/nodes` when that is held)
  ```json
  {
    "status": "pending_confirmation",
    "pending_id": "…",
    "confirm_url": "/nests/:id/pending-pushes/:pid/confirm",
    "poll_url": "/nests/:id/pending-pushes/:pid",
    "message": "…",
    "expires_at": "<ISO-8601>"
  }
  ```

Requires `write`. Doc/folder grantees cannot reach it. The held payload is bounded by `MAX_PENDING_PUSH_BYTES` and expires after `PENDING_PUSH_TTL_MS` (see `CONFIGURATION.md`).

### GET `/nests/:nestId/pending-pushes?status=pending|applied|rejected|expired`

Reviewer view (owner/admin/reviewer only) of held pushes → `{ pending_pushes: [...], count }`.

### GET `/nests/:nestId/pending-pushes/:pid`

The poll endpoint. **Readable by the submitter (same key/user that pushed) OR a reviewer** — the CLI polls with the pushing key.
```json
{
  "id": "…", "status": "pending|applied|rejected|expired",
  "nest_name": "…", "doc_count": 3, "manifest": [{ "id", "title", "type", "tags", "content", "construct" }],
  "submitter_label": "…", "submitter_email": "…", "submitter_user_id": "…",
  "created_at": "…", "expires_at": "…",
  "decided_by": "…", "decided_at": "…", "applied_node_count": 3
}
```

`manifest[].id` is the id each title will publish to — `null` when the title carries no ASCII slug, because the id is generated at apply time. It is a preview for the confirm screen's new-vs-update badge, not a promise: an id occupied by then is skipped, not overwritten.

### POST `/nests/:nestId/pending-pushes/:pid/confirm`  `{ always_allow?: boolean }`

Confirm rights: a **reviewer/owner/admin of the nest — never the submitter**. A submitter that could confirm its own push would clear the gate with one extra call using the very key being held (and `always_allow` would whitelist it permanently); `403` otherwise.

Applies the stored payload through the same apply path an immediate push uses, attributed to the **submitter**, and returns the updated record. Confirming a push that is no longer pending (already applied/rejected/expired) → `409`. `always_allow: true` whitelists the credential that pushed for future pushes to this nest: the submitter's exact API key, or for a keyless push (PromptOwl service ticket, signed-in session) all of that user's keyless pushes, but never their API keys. Revoke it from nest settings or `DELETE /push-allowlist`.

If applying throws (a busy vault, an unusable payload), the record goes back to `pending` rather than being stranded as applied-with-nothing-written; retry the confirm.

### POST `/nests/:nestId/pending-pushes/:pid/reject`

A reviewer/owner/admin, **or the submitter withdrawing its own push** — rejecting never writes. Marks the push `rejected`. `409` if not pending.

### GET / DELETE `/nests/:nestId/push-allowlist`

Reviewer-only. `GET` → `{ allowlist: [{ user_id, key_id, user_email, key_label, created_by_user_id, created_at }], count }` (`key_id: null` = all of that user's keys; `key_id: "keyless"` = their keyless pushes, labelled "PromptOwl / signed-in session"; `user_email`/`key_label` are resolved for display and null if the user or key is gone). `DELETE { user_id, key_id? }` removes one entry → `{ removed }`.

`/push-allowlist` is governance-licensed (`503` without a valid license). The `/pending-pushes` routes are **not**: `POST /publish` is unlicensed, so a lapsed license on a gated nest would otherwise hold every push at `202` with nothing able to confirm it, and the nest would stop accepting writes with no way back.

### PATCH `/nests/:nestId/visibility` (admin)
```json
{ "visibility": "public", "acknowledge_public": true }
```
- **`visibility`** is one of:
  | value | who can read without being added |
  |---|---|
  | `private` | nobody — owner, collaborators and stewards only |
  | `org` | any **authenticated** user of this deployment (a self-hosted install is one organization). Anonymous callers get nothing. |
  | `public` | anyone, including anonymous callers |

  `org` and `public` readers see **approved content only** — drafts and pending versions stay with collaborators and stewards. Under `AUTH_MODE=open` every caller resolves to the anonymous user, so there is no "other authenticated user" for `org` to admit: on an open-mode deployment `org` behaves as `private`. Use it on a deployment with real logins.
- **Outside-org publish guardrail.** Setting `visibility: "public"` **requires** `acknowledge_public: true`. `org` does not on a single-organization server — it stays inside the deployment, so it crosses no organizational boundary. On a **shared deployment** (`SHARED_DEPLOYMENT=true` / Settings → Features → *This server hosts several organizations* — the PromptOwl-hosted service) the deployment *is* several organizations, so `org` requires the same `acknowledge_public: true` and the `warning` names that boundary. Without the acknowledgement the request is rejected `409`:
  ```json
  {
    "error": "Publishing this nest requires acknowledgement.",
    "requires_acknowledgement": true,
    "warning": "This makes the nest readable by anyone on the internet, outside your organization."
  }
  ```
  On a shared deployment, `org` without the acknowledgement is rejected the same way, with its own warning:
  ```json
  {
    "error": "Opening this nest to the organization requires acknowledgement.",
    "requires_acknowledgement": true,
    "warning": "This server is shared: 'Organization' makes the nest readable by every account on this server, including other organizations — not just yours."
  }
  ```
  Going back to `private` needs no acknowledgement. `GET /health` reports `shared_deployment` so a client can word its own confirmation the same way.
- **Server cap on widening.** A server admin can restrict who may widen a nest to each tier: `NEST_PUBLIC_VISIBILITY` and `NEST_ORG_VISIBILITY` (or the `/admin/settings` fields `nest_public_visibility` / `nest_org_visibility`), each `owners` (default — anyone with the nest's admin tier) or `admins` (server admins only: the license admin or a superadmin). With `admins`, a caller who isn't a server admin gets `403` when the change would **widen** the nest to that tier — checked before the acknowledgement, so they are never asked to confirm a change they can't make:
  ```json
  {
    "error": "Only a server admin can make nests public on this server (Server settings → \"Who can make nests public\"). Ask a server admin to publish it.",
    "code": "visibility_restricted"
  }
  ```
  Narrowing is never capped (`public` → `org`, anything → `private`), though on a shared deployment `public` → `org` still needs the org acknowledgement. Re-sending the current tier changes nothing but needs the same acknowledgement as widening to it. A `409` without `requires_acknowledgement` means the nest changed while saving (or is headless): re-read it and retry. Nests already at a restricted tier stay there. `GET /health` reports both as `nest_public_visibility` / `nest_org_visibility` so a client can disable the blocked tiers. Open mode (`AUTH_MODE=open`) is unaffected: every caller is the anonymous user and administers everything, so the cap has no one to restrict. Per-document public links (`/p/<slug>`) are a separate surface and are not covered. The MCP twin `context_set_visibility` (§9) applies the same rules; its `acknowledge` must be the boolean `true`, as in REST.

### Headless publishing (API-only nests) (owner / admin)
Publish a **private** nest API-only and mint read-only access keys for it (what a key can reach is [above](#headless-access-keys-api-only-nests)).

| Route | Body | Result |
|---|---|---|
| `GET /nests/:nestId/headless` | — | `{ "enabled": false, "keys": [{ "id", "label", "key_prefix", "created_at", "last_used_at" }] }` — never the token |
| `PUT /nests/:nestId/headless` | `{ "enabled": true }` | `{ "enabled": true }`. `409` unless the nest is `private`. Turning it off **pauses** every key (they answer 404 until it is turned back on). |
| `POST /nests/:nestId/headless/keys` | `{ "label": "Acme Corp" }` | `201 { "key": {…}, "api_key": "cnst_…" }` — the token is returned **once**. `400` without a label (max 80 chars), `409` while headless is off. |
| `DELETE /nests/:nestId/headless/keys/:keyId` | — | `{ "revoked": true }` — the key and its identity are gone for good. `404` for an unknown key. |

Headless governs **people without a seat**: the owner, collaborators, team shares, stewards and document/folder grantees keep the access they already have (someone has to maintain the nest). The same goes for per-document publications (`/p/<slug>` links), which the owner creates deliberately one document at a time. Reader mode is display-only and grants no access, so a headless (private) nest is never readable in the public reader. `GET /nests/:nestId/headless` returns `shared_with` (collaborator + team-share + grant counts) so a client can say so before publishing. While a nest is headless, `PATCH /nests/:nestId/visibility` to `org` or `public` answers `409`. Deleting the nest deletes its access keys. Every route here has an MCP twin, `context_headless` (§9). Connect a key with ctx:
```bash
export NEST_KEY=cnst_…
ctx vault add my-nest --url https://<server>/nests/<nestId>/mcp --bearer-env NEST_KEY
ctx search "your question" --vault my-nest
```

### PATCH `/nests/:nestId/reader-mode` (server-admin / superadmin only)
Configure **Public Docs Reader Mode** — a clean, read-only public docs view of the nest. Superadmin-gated via `isServerAdminUserId` (license admin OR `access.yaml` super_admins ∪ the DB-granted set; the same gate as `/nests/unsynced` and `/admin/*`). A plain nest-owner/admin who is not a superadmin gets `403`.
```json
{ "enabled": true, "home_node": "welcome" }
```
- `enabled` (optional boolean) — toggle reader mode. When on, read-only callers (public/anonymous readers) get a stripped three-pane docs reader instead of the tabbed authoring UI; owners/editors/reviewers/admins keep the full UI.
- `home_node` (optional string | null) — the designated landing/hub node id. `null` (or a blank string) clears it, so the landing node resolves by convention (first node whose id/title is `welcome | index | readme | home | overview`, case-insensitive; else the synthesized Contents table). A non-string, non-null value is rejected `400`.
- `public_comments` (optional, `"off"` | `"moderated"`, default `"off"`) — whether signed-in people who reach the nest only through its visibility may comment. See **Public reader comments** below.
- At least one of `enabled` / `home_node` / `public_comments` must be present (`400` otherwise).
- **`home_node` is a soft pointer, not validated at write time.** An id matching no node in the nest is stored as sent, and the reader falls back to the convention as if it were unset — so an API caller gets no signal that the designation missed. The reader and the public docs site (`/d/:key/`) match it the same way: on the full node id (`nodes/welcome`) or its bare slug — the last id segment, so `welcome` also finds `nodes/docs/welcome` — case-insensitively. A full-id match wins; a full id that matches no node (say the page was deleted) still falls back to any node with the same last segment; when several nodes share the slug, the lowest node id wins; the UI picks the id from the nest's document list rather than accepting typed input, so it never sends one that resolves to nothing.

Rejections are the standard error shape:
```json
{ "error": "home_node must be a string or null" }
```

**Reader mode enforces nothing.** It is presentation only: it hides authoring surfaces from callers who are already read-only. It grants no access, gates no route, and changes no permission — who can read the nest is still decided by visibility, collaborators and stewardship.

Response (200) echoes the persisted row:
```json
{ "reader_mode": 1, "reader_home_node": "welcome", "public_comments": "off" }
```
The two additive columns (`nests.reader_mode`, `nests.reader_home_node`) also surface on `GET /nests/:nestId` via the `SELECT *` nest payload.

### Public reader comments
A **public reader** here is someone whose only access is the nest's visibility (`public` or `org`). A member, a steward or a person the document is shared with is not one, and comments as before.

- With `public_comments: "off"` a public reader's comment is `403`. With `"moderated"` it is stored as `moderationStatus: "pending"`, `origin: "public_reader"`: only its author and the people who may decide it see it. It mentions nobody and wakes no agent. Editing it makes it `pending` again; editing a rejected one is `409`. Promote, remember and correct read approved comments only, and answer `404` for a thread with none.
- It takes a browser session: API keys, OAuth apps and MCP `context_comment` / `context_resolve_comment` are refused. Limits: 4,000 characters, 10 pending and 20 posts or edits a day per nest (`429`).
- Editing a reader comment sends it back to `pending`. A public reader cannot resolve or reopen a thread (`403`).
- `GET …/annotations` and MCP `context_comments` give a public reader only the approved threads that readers opened, with their replies, plus their own. Names are display names or `Reader`, never an email. The REST list also returns `public_comments`.
- `GET /me/reader-comments` → `{ comments: [{ id, threadId, nestId, nestName, nodeId, title, author, body, createdAt }] }`: the pending comments the caller may decide, across nests.
- `POST /nests/:nestId/nodes/:nodeId/annotations/:threadId/comments/:commentId/moderate` `{ "decision": "approved" | "rejected", "body" }` → `{ thread }`. For the nest's owner, an admin, or a steward who can approve the document. Approving needs `body`, the text that was read; when the comment has changed since, or is a member's, the answer is `409`.

### Public docs site — `GET /d/:key/*` (no auth)
A nest that is **public with Reader Mode on** is also served as a static, crawlable docs site: every **approved** document pre-rendered to complete HTML (no JavaScript needed to read it), at a clean path URL. Drafts and unapproved edits never render — the same rule as the public reader. HTML artifacts are not docs pages; a [view node](#view-nodes) renders as its intro plus a members-only note, never its blocks or data. Any other nest answers `404` (indistinguishable from "no such site").

`:key` is fixed the first time the site is built: the nest's slug, or its id when another site already holds that slug. It never moves — not on rename, and not to another nest when this one goes private. The nest id always works too and `301`s to the key.

| URL | What |
|---|---|
| `/d/:key/` | Home: `reader_home_node` (full id or bare slug, matched as the reader does), else a root `welcome`/`index`/`readme`/`home`/`overview` page, else a generated table of contents |
| `/d/:key/<path>` | A page. `<path>` is the node id without `nodes/` (and without a top folder every page shares, e.g. `docs/`), lower-cased — or the custom URL set for it (below) |
| `/d/:key/<path>.md` | The page's Markdown (also served for `Accept: text/markdown`, with `Vary: Accept`). Sent with `X-Robots-Tag: noindex` and a `Link: <page>; rel="canonical"` so the HTML is what ranks |
| `/d/:key/tags/<tag>` | Topic hub for every tag at least two pages share (`CollectionPage`), with the glossary definition linked to that tag |
| `/d/:key/glossary` | The nest's definitions (`DefinedTermSet`); each page links a term's first mention here. Definitions are **not** approval-gated: an editor's definition is public here, in `llms-full.txt` and in term links as soon as it is saved, as it already is in the public reader |
| `/d/:key/sitemap.xml` | Sitemap with `lastmod` from each page's own update time |
| `/d/:key/robots.txt` | Allows AI search and user agents (OAI-SearchBot, ChatGPT-User, Claude-SearchBot, Claude-User, PerplexityBot…) always; training crawlers (GPTBot, ClaudeBot, Google-Extended, CCBot…) per `ai_training`; `Content-Signal` line |
| `/d/:key/llms.txt`, `/d/:key/llms-full.txt` | Agent index (with the nest's MCP endpoint) / every page inline |
| `/d/:key/<indexnow-key>.txt` | IndexNow key file |
| `/robots.txt` | Server-level robots (allows crawling, disallows the API paths), points at `/sitemap.xml` |
| `/sitemap.xml` | Sitemap index of every docs site hosted under `/d/` |
| `/site-domain-check?domain=` | `200` only for a verified domain of a live site, else `404` — the `ask` endpoint for an edge that issues TLS certificates on demand. With `SITE_DOMAIN_CHECK_TOKEN` set, it also needs `&token=<value>` (`403` otherwise) |

**Pages.** Each page carries a unique `<title>`, a meta description (frontmatter `description`, else the first prose paragraph), absolute canonical, Open Graph/Twitter tags (share image from site settings, else the branding banner/logo), JSON-LD `@graph` with `TechArticle` (dateModified, keywords, `about` topics, `mentions` of linked pages, `isBasedOn` from `derived_from`, `relatedLink`, publisher/author `Organization`, Markdown `encoding`) and `BreadcrumbList` (`WebSite` + `Organization` on the home page), prev/next, breadcrumb, an "On this page" outline, and — from the links between pages — **Builds on**, **Related pages** (ranked by shared tags weighted by rarity, links either way and co-citation) and **Referenced by**. Every way a body names another document — `[[path|label]]`, `[label](contextnest://…)`, `[label](nodes/x)`, `[label](x.md)` — becomes a plain link to that page's URL; a link to a page that isn't on the site renders as text. Raw HTML in a body is escaped; the page's own inline style and script are pinned by CSP hashes (no `'unsafe-inline'`). Optional "Copy page" / "Open in ChatGPT" / "Open in Claude" actions. Branding (logo, favicon, colors, footer, hide powered-by) applies.

**HTTP.** `ETag` and `Last-Modified` (`304` on `If-None-Match` / `If-Modified-Since`), `Cache-Control: public, max-age=300, stale-while-revalidate=86400`, `Link` headers for the Markdown alternate and `llms.txt` (`rel="describedby"`). The site is rebuilt only when the nest's approved content, site settings, custom URLs or glossary change. Unknown paths get a real `404` marked `noindex`; a path a page used to have `301`s to where it is now (every served path is remembered); a path whose page was deleted answers `410 Gone`. A trailing slash, `.html` suffix or upper-case path `301`s to the one canonical URL. Redirects that depend on owner-changeable state carry a bounded `Cache-Control`.

**Custom domain.** A verified custom domain (site settings below) or a `DOCS_SITES` entry serves the site at that domain's root; `/d/:key/*` on this host `301`s there. On a docs domain the whole URL space is the read-only site: `OPTIONS` → `204`, other non-GET methods → `405`. Behind your own reverse proxy (`settings.public_url`, e.g. `https://example.com/docs`), requests arriving with that `X-Forwarded-Host` are served with links under the proxy's path; direct hits `301` to the public URL.

**Redirects from the app.** In key mode, any anonymous `GET` or `HEAD` of `/nest/<id>` or `/?nest=<id>[&doc=<nodeId>]` for a docs-site nest gets a `301` (cached ≤ 1 hour, `Vary: Cookie, Authorization, Accept`, plus `User-Agent` when a crawler asked only for JSON) to the page, whatever its `Accept` or `User-Agent` — a browser, a crawler, a link checker and plain `curl` all see the same live link. A `doc` that isn't on the site lands on the home page. Signed-in users (session cookie or `Authorization`), API clients whose `Accept` names JSON but not `text/html` (e.g. `application/json`, or axios' `application/json, text/plain, */*`) from a non-crawler User-Agent, and `?app=1` still get the app's answer.

**IndexNow.** When a site is rebuilt, the URLs that were added, changed or removed are sent to `api.indexnow.org` (Bing, Yandex, Seznam, Naver, Yep) — https sites only, unless `indexnow: false` or `noindex`.

**Static export.** `npm run site:export -- <nestId> <server-origin> <out-dir>` writes the same site as files (`<path>.html` per page for clean URLs on Pages/Netlify/Vercel/GitHub Pages, `.md` twins, `sitemap.xml`, `robots.txt`, `llms.txt`, `404.html`, and a `_redirects` file with every old URL).

### `/nests/:nestId/site` — public docs site settings (nest owner / nest admin / server admin)
```
GET    /nests/:nestId/site                     → the site's state
PATCH  /nests/:nestId/site  { domain?, settings? }
POST   /nests/:nestId/site/verify-domain       → checks the DNS TXT record
POST   /nests/:nestId/site/verify-public-url   → checks the DNS TXT record for public_url's host
PUT    /nests/:nestId/site/pages { node_id, path | null }   → a page's custom URL
```
Response:
```json
{
  "live": true, "reason": null, "url": "https://docs.acme.dev/",
  "domain": "docs.acme.dev", "domain_verified": true, "domain_verified_at": "…", "serving_domain": "docs.acme.dev",
  "dns": { "txt": { "name": "_contextnest.docs.acme.dev", "value": "contextnest-site=<token>" }, "cname": "<SITE_DNS_TARGET or null>" },
  "public_url_verified": false,
  "public_url_dns": { "name": "_contextnest.example.com", "value": "contextnest-site=<token>" },
  "settings": { "title": "Acme Docs", "ai_training": false },
  "pages": [{ "node_id": "nodes/docs/guides/setup", "title": "Setup", "path": "getting-started", "custom": true }]
}
```
- `domain` — a host name (`https://`, paths and case are stripped; IPs and this server's own host are refused). Changing it un-verifies; `null` removes it. The domain is served only after `verify-domain` finds the TXT record (`400` with the record to add otherwise) and no other nest's site serves it (`409`). Point the domain at the server (`SITE_DNS_TARGET`) and give it TLS at your edge.
- `settings` — replaces the stored settings: `title`, `description`, `public_url`, `og_image_url`, `organization_name`, `organization_url`, `organization_logo_url`, `same_as[]`, `twitter_site`, `google_site_verification`, `bing_site_verification`, `language`, `noindex`, `ai_training` (default true), `ai_actions` (default true), `indexnow` (default true), `redirects[{from, to}]` (`from` a path; `to` a path or an `https://` URL on the site's verified domain or verified `public_url` host). Unknown keys, an `https://` target on any other host, and redirects that loop → `400`.
- `public_url` — used for canonicals, and `/d/<key>` 301s to it, only after `verify-public-url` finds `_contextnest.<host>` with the same TXT value as a custom domain (`400` with the record to add otherwise). Changing it to another host un-verifies it. Until then the site stays at `/d/<key>`. Your proxy must overwrite `X-Forwarded-Host` with the `public_url` host; see CONFIGURATION.md → Public docs site behind the owner's proxy.
- `pages` — `path` is lower-cased, `a-z 0-9 - _ . ~` segments; reserved names (`sitemap`, `robots`, `llms`, `tags/…`, `glossary`, `*.md|txt|xml`) → `400`; another page's custom URL → `409`; a `node_id` that is not a published page of the nest → `404`. `null` returns the page to its folder-derived URL. The previous URL keeps working as a `301`.

### PATCH `/nests/:nestId/branding` (nest owner / nest admin / server admin)
Per-nest branding for the public reader (reader mode) and the nest's `/p` published pages. The body **replaces** the nest's branding; `null`, an empty body, or `{}` resets it to unbranded.
```json
{
  "site_title": "Acme Docs",
  "logo_url": "/nests/<nestId>/assets/<uuid>.png",
  "banner_url": "https://cdn.example.com/banner.jpg",
  "banner_headline": "Acme Handbook",
  "banner_subtext": "Everything we know, versioned.",
  "accent_color": "#e11d48",
  "header_bg_color": "#0f172a",
  "page_tint_color": "#fef2f2",
  "footer_text": "© Acme Corp",
  "footer_link_url": "https://acme.example.com/",
  "footer_link_label": "acme.example.com",
  "favicon_url": "/nests/<nestId>/assets/<uuid>.png",
  "hide_powered_by": false
}
```
Every field is optional. Rules (any violation → `400`, nothing saved):
- **Colors** (`accent_color`, `header_bg_color`, `page_tint_color`): `#rgb` or `#rrggbb` only; stored as lowercase `#rrggbb`. Anything else — named colors, `red; background:url(…)`, `var()` — is refused.
- **Images** (`logo_url`, `banner_url`, `favicon_url`): an image asset uploaded to **this** nest (`POST /nests/:nestId/assets` → `/nests/<nestId>/assets/<uuid>.<png|jpg|gif|webp>`, must exist), or an `https://` URL (no credentials) whose path ends in `.png`, `.jpg`, `.jpeg`, `.gif` or `.webp`. `javascript:`, `data:`, `http:`, protocol-relative, SVG, video assets and other nests' assets are refused.
- **`footer_link_url`**: an `https://` URL.
- **Text** (`site_title` ≤ 120, `banner_headline` ≤ 120, `banner_subtext` ≤ 280, `footer_text` ≤ 280, `footer_link_label` ≤ 80): plain text, no control characters; always rendered escaped.
- **Unknown keys** are refused — there is no free-form CSS or JS.
- **`hide_powered_by`** (boolean): hides "Powered by ContextNest" in the reader and "Secured by PromptOwl · ContextNest" on `/p`. Turning it on is **server-admin only** (`403` for a nest owner/admin). A non-admin edit that omits the field keeps the stored value — a non-admin full clear (`null` / `{}`) included, which then stores `{ "hide_powered_by": true }`; a non-admin may turn it off explicitly.

Gate: the access middleware requires the `admin` tier for this resource (owner, admin collaborator, or server admin); the handler re-checks it. Editors and viewers get `403`, anonymous callers `401`.

Response (200): `{ "branding": { …normalised… } }` or `{ "branding": null }`.

**Reading it.** There is no separate GET: `GET /nests/:nestId` returns `nest.branding` (parsed and re-validated against the write rules — a stored URL that no longer passes is dropped; `null` when unbranded) in place of the raw `branding_json` column. It is therefore readable exactly by whoever can read the nest — an anonymous reader of a public nest sees it; a private nest still `404`s.

**Where it applies.** The SPA reader (read-only callers in reader mode, and an owner's "Preview as reader") uses it for the header logo + title (falling back to the server `LOGO_URL` and the nest name), the banner on the home page, accent/header/page-tint colors, footer, favicon and tab title. On `/p`, the markdown document view, the gate page and the comment shell pick up the colors, title, logo, banner and footer; **the CSP is unchanged** — uploaded images are inlined as `data:` URIs (already allowed by `img-src data:`), and external https images are not rendered there. HTML/artifact publishes are served untouched.

### GET `/nests/unsynced` (server-admin only outside open mode)
Lists folders under `DATA_ROOT` that aren't nests yet — typically dropped in by the starter CLI or copied in manually. Each entry is a sync candidate. Reflects server-side filesystem state, so in non-open mode only a server admin — the license admin or any superadmin (`access.yaml` ∪ granted; same resolution as `/admin/*`) — sees it (everyone else gets `403`).

Response (200):
```json
{
  "folders": [
    {
      "name": "nodes/architecture",
      "label": "architecture",
      "mdCount": 12,
      "sizeBytes": 48230
    }
  ]
}
```
- `name` — path relative to `DATA_ROOT` (slash-separated; pass back verbatim to `/sync`).
- `label` — leaf folder name (display only).
- `mdCount` / `sizeBytes` — totals across all `.md` files under the folder, recursive.

When a top-level dir has no markdown directly but holds subfolders that do (e.g. `nodes/architecture/`, `nodes/standards/`), each subfolder surfaces as its own card so users can sync them as separate nests.

### POST `/nests/unsynced/sync` (server-admin only outside open mode)
Converts a sibling folder under `DATA_ROOT` into a real nest. The folder's markdown is imported (same flat-layout import as `POST /nests`), governance rows are seeded, and the source folder is removed afterwards so the same content can't be synced twice.

Body:
```json
{ "name": "nodes/architecture" }
```
- `name` — required, as returned by `GET /nests/unsynced`. Travels in the body because leaf paths contain slashes that would split a path-param across route segments.

Response (201):
```json
{
  "nest": { "id": "...", "name": "architecture", "slug": "architecture", "...": "..." },
  "documents": 12
}
```
- Nest is named after the leaf segment (`nodes/architecture` → `architecture`). If that name (or its slug) collides for the user, a `" (n)"` suffix is appended so repeat syncs Just Work.
- `documents` — count of governance-registered docs.

Errors:
- `400 Invalid folder name` — empty, contains `\`, traversal segment, dot-prefixed segment, or `node_modules`.
- `400 Folder is not eligible for sync` — reserved top-level (e.g. `nests/`).
- `400 Folder has no markdown to sync` — empty folder.
- `404 Folder not found` — path doesn't exist under `DATA_ROOT`.
- `403 Only the server admin can sync folders` — non-admin in non-open mode.

Source-folder cleanup is best-effort. If `rmSync` fails (locked file etc.) the nest is still fully built; the orphan source dir just keeps showing up in `GET /nests/unsynced` until removed manually. Same admin gate exposed as MCP tools `context_unsynced_list` + `context_sync_folder` on any nest's `/mcp` endpoint.

### DELETE `/nests/unsynced/sync` (server-admin only outside open mode)
Deletes an unsynced folder outright — for leftover files the user does **not** want as a nest. No nest is created. Same guards as sync (`assertSafeFolderName` + live-nest-storage-root check, so it can never delete a real nest or escape `DATA_ROOT` via traversal) and the same admin gate.

Body:
```json
{ "name": "nodes/architecture" }
```
- `name` — required, as returned by `GET /nests/unsynced`. In the body (not a path-param) because leaf paths contain slashes.

Response (200):
```json
{ "ok": true }
```

Errors:
- `400 name is required` — missing/blank name.
- `400` — unsafe/reserved/hidden name (traversal, `nests`, dot-prefixed, `node_modules`).
- `404 Folder not found` — path doesn't exist under `DATA_ROOT`.
- `403 Only the server admin can delete folders` — non-admin in non-open mode.

### Saved boards — `/nests/:nestId/boards`
Named Board views of a nest (columns, filters, card order). A board is a view, not a copy: it stores no documents, and reordering cards never creates a document version. **Shared** boards are visible to everyone who can read the nest; **private** boards only to their creator (anyone else gets `404`). Any write+ caller can edit a shared board's name, config and position.

**GET** `/nests/:nestId/boards` (read+) — the caller's visible boards, by `position`:
```json
{ "boards": [{
  "id": "…", "nest_id": "…", "name": "Sprint", "private": false, "position": 0,
  "created_by": "<userId>", "created_by_email": "a@x.com",
  "config": {
    "dimension": "tag", "tagNamespace": "", "tasksOnly": true, "filterTags": ["launch"],
    "layouts": { "tag:": { "columnOrder": ["todo", "doing", "done"], "hiddenColumns": [] } },
    "ranks": { "tag:::todo": ["nodes/b", "nodes/a"] }
  },
  "created_at": "…", "updated_at": "…"
}] }
```
`created_by_email` is `null` for callers below write — the read tier also serves public/org visitors, and member emails stay write-tier (as with `GET /collaborators`).

**POST** `/nests/:nestId/boards` (write+) — `{ "name": "Sprint", "private": false, "config": { … } }` → `201 { "board": … }`. `config` defaults to `{ "dimension": "tag" }`. Names are unique (case-insensitive) among the boards the caller can see; a taken name is saved with the next free number ("Sprint 2"). Someone else's private board doesn't count.

**PATCH** `/nests/:nestId/boards/:boardId` (write+) — any of `name`, `private`, `config`, `position` → `{ "board": … }`. A `name` taken by another visible board, or making a private board shared when a shared one has its name, → `409`.
- Only the creator may change `private` (`403` otherwise).
- A `config` without `ranks` keeps the stored ranks.
- `position`: integer `0`–`10000`.

**POST** `/nests/:nestId/boards/:boardId/rank` (write+) — `{ "key": "tag:::todo", "order": ["nodes/b", "nodes/a"] }` → `{ "board": … }`. Sets one column's card order, merged into the stored ranks under a row lock, so people reordering different columns don't overwrite each other. The order is merged with what is stored: cards you leave out keep their places while they are still in the column (one that moved away, or was deleted or archived, is dropped), the places of the cards you name are refilled in your order, new cards go last, and a card you can't read is dropped from what you sent. Past the size limits, the least recently ranked columns are dropped. Sent through a live view (`X-CN-Via-View`), the body also names `task` (which must be in `order`, else 400) and `base_version`, and the move is refused (409 `Version conflict`, `current_version`) if that task changed. MCP: `context_board_rank`.

**GET** `/nests/:nestId/boards/:boardId/items` (read+) — the board as a list (its List view). Rows are the board's own slice — `tasksOnly`, `filterTags`, `hideDoneAfterDays` — grouped by its columns in board order (a node in several tag columns is a row in each section), drawn from the caller-gated node listing.

Query: `sort` = `rank` (board card order, default) · `title` · `status` · `assignee` · `priority` · `due` · `parent` · `updated` · `created`; `dir` = `asc` | `desc` (empty values sort last either way); `assignee` = comma list of emails, `unassigned` for nobody; `q` = title substring; `limit` (default 100, max 500); `offset`. An unknown `sort` → `400`.
```json
{
  "board": { "id": "…", "name": "Sprint", "dimension": "tag" },
  "sort": "rank", "dir": "asc", "total": 42, "offset": 0, "limit": 100,
  "groups": [{ "key": "todo", "label": "todo", "count": 12 }, …],
  "items": [{
    "id": "nodes/ship-pricing", "title": "Ship pricing", "type": "task", "status": "published",
    "tags": ["#todo", "#launch"], "group": "todo", "columns": ["todo"], "ticket": "PO-12",
    "assignee": "ann@acme.com", "priority": "high", "due": "2026-10-31",
    "parent": "nodes/launch", "parent_title": "Launch",
    "completed_at": null, "created_at": "…", "updated_at": "…"
  }]
}
```

**DELETE** `/nests/:nestId/boards/:boardId` (write+) — the creator, or a nest owner/admin → `{ "deleted": true }`.

Limits (`400` when exceeded): 100 boards per nest; `name` ≤ 80 characters; config ≤ 256 KB; ≤ 500 layout/rank keys; ≤ 2000 ids per list, each ≤ 600 characters; `config.dimension` ∈ `folder` / `status` / `tag` / `assignee` / `priority` / `field` / `creator`. A body that isn't a JSON object → `400`. Boards are deleted with their nest.

Custom-field boards: `"dimension": "field"` with `"fieldKey": "severity"` makes the field's values the columns (layout key `field:severity`); `"swimlane": "field"` with `"swimlaneField"` makes them lanes; `"filterFields": { "severity": "high", "blocked": "true" }` keeps only matching cards (same matching as the node list's `field.<key>` filter). Keys must look like field keys; a board naming a field that was later deleted still loads.

### Bulk move and delete — `POST /nests/:nestId/nodes/bulk-move`, `/bulk-delete`
Body `{ "ids": [...], "folder": "archive" }` (move; `""` = nest root) or `{ "ids": [...] }` (delete), max 100 ids. Write tier at the nest; then **per document**, through `moveNode` / `deleteNode`: unreadable or missing is `skipped` (`not_found`), one the caller can't edit is `skipped` (`forbidden`; for delete the reason points at requesting deletion), one under open review is `skipped` (`locked`), a structure-rule refusal is `failed`/`skipped` with its reason. Not a transaction — the rest still go. Response `{ requested, done, unchanged, skipped, failed, results: [{ id, title, outcome, code?, reason?, new_id? }] }`. Tags over a selection: `bulk-update` below (`add_tags` works on any document). MCP: `context_move` and `context_delete` take `ids` instead of `title`/`id`; the result is in `structuredContent`.

### Ticket backfill — `POST /nests/:nestId/tickets/backfill` (admin/owner)
Numbers the tasks a nest already has, oldest first (`created_at`, then id), once `task_rules.ticket_numbering` is on (which needs a `ticket_prefix`). Body `{ "limit"?: 1–100, "dry_run"?: boolean }` (default 100). Tasks that already have a ticket are skipped; every other task is numbered whatever surface it is in. A dry run writes nothing. Each numbered task is published as its own version (change note `Assigned ticket PO-1`) and never drafts. Call again until `remaining` is `0`.
```json
{ "numbered": 100, "failed": 0, "remaining": 263, "results": [ { "id": "projects/tasks/a", "ticket": "PO-1", "outcome": "numbered" } ] }
```
`400` when `ticket_numbering` is off. `403` for non-admins.

### Bulk update — `POST /nests/:nestId/nodes/bulk-update`
One change applied to many nodes (the board List view's bulk actions; MCP `context_bulk_update`). Write tier at the nest; then **per node**: a node the caller can't read reports `not_found` (a `selector` only ever targets — and counts toward the cap — nodes the caller can read), one they can't edit is `skipped` (`forbidden`), and the write runs through the normal governed update — its own version, its own `moved_at` / `completed_at` stamps. It is **publish or nothing**: a node whose change would land as a draft for a reviewer (a prime document, a governed document without a self-approve/prime-only/task bypass, or the caller's own open review) is `skipped` with `needs_review` and left untouched — a bulk edit never creates drafts. A node under someone else's open review is `skipped` (`locked`). A node the patch wouldn't change is `unchanged` and not written. The change is computed from the head the call read; if someone saves the node in between, that row is `skipped` with `conflict` rather than overwriting their edit. Nodes are written in groups of 25: an edit to a node in the group being written waits for that group and then applies, and other writes in the nest run between groups. An unexpected error on one node is that node's `failed` row; the rest still go. The same id sent twice (plain and URL-encoded) is one row. Tags the patch doesn't touch are passed back as stored. Like `PATCH /nodes/:id`, the board fields (priority, assignee, due) can be set on any node type, not only tasks — narrow `ids`/`selector` if you mean tasks only.

```json
{
  "ids": ["nodes/a", "nodes/b"],            // or "selector": "#sprint-12"
  "patch": {
    "board_id": "…", "column": "done",      // move into a board column
    "add_tags": ["q4"], "remove_tags": ["sprint"],
    "priority": "high",                     // a nest priority key (default urgent|high|medium|low) or null
    "assignee": "ann@acme.com",             // on the nest's roster, or null
    "due": "2026-10-31",                    // or null
    "fields": { "kind": "bug" },            // custom fields by key; null clears one
    "change_note": "Sprint close-out"       // recorded on each version
  }
}
```
`column` needs `board_id`. On a tag board it swaps the column tag — under a namespace every `ns:*` tag is replaced; on a curated board the other listed column tags are dropped; on an auto board (every tag a column) it only adds — so moving a task into a done column (nest `done_tags`) stamps `completed_at`, and out of one clears it. On an assignee/priority board it sets that field. Status and folder boards → `400`.

→ `200`
```json
{ "requested": 2, "updated": 1, "unchanged": 0, "skipped": 1, "failed": 0,
  "results": [
    { "id": "nodes/a", "title": "A", "outcome": "updated", "version": 4, "status": "published", "completed_at": "…" },
    { "id": "nodes/b", "title": "B", "outcome": "skipped", "code": "needs_review", "reason": "This document goes through review — …" }
  ] }
```
`fields` sets custom field values by key (the map `PATCH /nodes/:id` takes, `null` clears one, at most 20 keys), checked per node against the nest's field definitions, so a bad value fails that row only. `400`: no ids/selector, both, more than **100** nodes (split the batch or narrow the selector), an empty patch, an unknown patch field, a bad priority/date, an assignee not on the nest. `403`: read-only callers (nest middleware), or a caller who can edit none of the targets. The batch is not a transaction — rows written before a failure stay written, and the response names every row.

### Custom fields — `/nests/:nestId/fields`
Structured properties the nest defines once and every applicable node carries. **Definitions** live here; **values** live on each node in frontmatter `metadata.fields`, so a value change is an ordinary governed edit — a new version, a new link in the hash chain, the usual draft/review rules. Estimates and time-in-status are presets of this model, not separate features.

Types: `text` (≤ 2000 chars), `number` (with an optional scale `unit`, e.g. `points` / `hours`), `select` (one of `options`), `multi_select` (any of `options`, stored in option order), `date` (`YYYY-MM-DD`), `user` (an email on the nest's roster, stored lower-cased), `url` (`http(s)`), `checkbox` (`true`/`false`) — and the computed `time_in_status`.

**GET** `/nests/:nestId/fields` (read+, including document/folder grantees):
```json
{ "fields": [{
  "id": "…", "nest_id": "…", "key": "severity", "label": "Severity", "type": "select",
  "options": ["low", "high"], "required": false, "default_value": null,
  "applies_to": ["task"], "unit": null, "preset": null, "position": 0,
  "created_by": "<userId>", "created_at": "…", "updated_at": "…"
}], "can_manage": true, "types": […], "presets": ["estimate", "time_in_status"], "estimate_units": ["points", "hours"] }
```

**POST** `/nests/:nestId/fields` → `201 { "field": … }`. Body: `key` (`^[a-z][a-z0-9_]{0,39}$`, unique per nest), `label` (≤ 60), `type`, `options` (select / multi_select only, 1–100, each ≤ 60, no duplicates), `required`, `default_value` (validated against the type), `applies_to` (node types; default `["task"]`, `["*"]` = every type), `unit` (number only). Or a **preset**: `{ "preset": "estimate", "unit": "hours" }` (a number field keyed `estimate`, unit default `points`) or `{ "preset": "time_in_status" }` (computed, read-only; one per nest). At most 50 fields per nest.

**PATCH** `/nests/:nestId/fields/:key` (key or id) — `label`, `options`, `required`, `default_value`, `applies_to`, `unit`, `position` → `{ "field": … }`. `key` and `type` are fixed (`400`): values on documents are stored under the key and were validated as that type.

**DELETE** `/nests/:nestId/fields/:key` → `{ "deleted": true, "field": … }`. Values already on documents stay in their frontmatter and history; they stop being interpreted, and defining the same key again brings them back.

**Who may write:** the nest owner, a nest admin, the server license-admin, or a **reviewer steward scoped to the whole nest** (`403` for everyone else, including write collaborators and editor stewards). Writes are admitted at read tier by the nest middleware so a read-collaborator reviewer reaches the handler; the handler is the gate. Archived nest → `403`. MCP: `context_fields`, `context_create_field`, `context_update_field`, `context_delete_field` (same rules — see [§9 MCP](#9-mcp)).

**GET** `/nests/:nestId/fields/history?limit=100` (read+) — the audit trail of definition changes, newest first: `{ "events": [{ "field_key", "action": "create"|"update"|"delete", "actor_id", "actor_email", "before", "after", "at" }] }`. Definitions are config rows, not documents, so this is their history. MCP: `context_fields` with `history: true`.

A PATCH answers `invalid_values` (and up to 50 `invalid_nodes`) when narrowing `options` or `applies_to` left documents holding a value that no longer fits; the values stay in their history, and the next edit of that field must fix them. Re-creating a deleted key as a type its leftover values don't fit → `409`.

**Values on nodes** — see [§4](#4-nodes-documents): `fields` on create/update, `fields` + `status_since` on responses, `field.<key>` list filters.

**Time in status** is whole seconds since the node entered its current board column: `moved_at` (stamped when a task's tag set changes — and, once a time-in-status field covers another node type, that type's moves too), else `created_at`. It is returned inside `fields` under the definition's key on list/get/create/update responses, alongside `status_since` so a client can tick it live. Writing it → `400`.

---

## 3. Collaborators (direct nest sharing)

Separate from stewardship — this grants raw nest access. Stewardship layers governance on top.

### GET `/nests/:nestId/collaborators` (write+)
```json
{ "collaborators": [{ "id": "...", "user_id": "...", "email": "...", "permission": "read" }] }
```
Write-tier (not read) so a public nest's read tier can't enumerate member emails.

### POST `/nests/:nestId/collaborators` (write+)
```json
{ "email": "c@x.com", "permission": "read", "welcome_email": true, "note": "Start with the pricing doc." }
```
→ `201 { "collaborator": { … }, "email": "welcome" }`
- `permission` ∈ `read` / `write` / `admin`.
- **Share email** (Email a nest). `welcome_email` (default `true`) asks for the welcome email for someone **new to ContextNest** (an account created by this add, or an invited account never signed in): the nest's name, their role, the note, a short summary of what they can read (written by Hootie when a model is configured, else a fixed line; only documents they can open), up to five START HERE links, how to connect an agent (the nest deep link `/mcp/nests/<id>` with OAuth on), and an unsubscribe link. Sent in the background, from "ContextNest", To that person only. Someone who already uses ContextNest gets no email at the add, whatever the box says: the add is an inbox row that goes out as "Added to the nest" in their next email digest (prd-s4 EX-211), without the note. `note`: optional, at most 500 characters (`400 "The note can be at most 500 characters."`, nobody added); plain text, escaped, addresses and links broken. `email` in the response says what happened: `welcome`, `digest` (an existing user: the add goes into their next email digest; rollup 1 called this `short`), `not_requested` (box unchecked for a new person: no share email), `not_sent_daily_limit` (the sharer's `WELCOME_EMAILS_PER_SHARER_DAY`, default 20 a day, is used up: added, no email), `off` (no mail transport, or — for a welcome email — no `PUBLIC_BASE_URL`: every link in it comes from that setting, never the request's Host) or `none` (nothing to send: the owner, a service or agent identity, a sealed personal nest, or the person turned emails about this nest off). The invite email for a new account and the `nest_invite` inbox row are unchanged.
- **Inviting no longer requires admin** — any **write+** collaborator can add people, but only **up to their own level** (escalation cap). A `write` collaborator can grant `read`/`write`; only an `admin`/owner can grant `admin`. Exceeding your level → `403`. Read-only collaborators can't invite.
- Auto-creates placeholder user (`is_invited = 1`) if email unknown.
- `{ "user_id": "…" }` (in place of `email`, or with it: the add uses the id): on a shared deployment (`SHARED_DEPLOYMENT=true`) an id is taken only for someone the caller already works with (the people `GET /people/suggest` offers them), a service identity, or from a server or license admin. Any other id answers `400 "User not found"`, the same as an id nobody has, so an id can't be turned into an email. The same rule applies to `POST /teams/:teamId/members`.

### PATCH `/nests/:nestId/collaborators/:collabId` (admin)
```json
{ "permission": "write" }
```
Changing an existing collaborator's level stays admin-only.

### DELETE `/nests/:nestId/collaborators/:collabId` (admin)
Removing a collaborator stays admin-only. In a private nest, the same transaction removes the person's DM and channel memberships in it (their share rows on `nodes/channels/*` and `nodes/conversations/*`) unless they still reach the nest another way (owner, a nest-wide steward, a shared team). So the nest leaves their list and answers them `404`, as it does a stranger. Migration `120_orphan_chat_memberships` clears rows earlier removals left on conversations and private channels. It leaves public-channel shares alone, since one may be an owner's deliberate share to a guest.

### Emails about a nest — `GET`/`PUT /nests/:nestId/email/me` (read+)

`{ "mode": "inherit", "subscribed": true }`. Your own setting for emails about this nest: `inherit` (your account's mode, below) or one of `digest`, `digest_twice`, `now`, `off` for this nest only. `PUT { "mode": "now" }` sets it (`400` "mode must be one of digest, digest_twice, now, off, inherit" otherwise); rollup 1's `PUT { "subscribed": false }` still works (`false` → `off`, `true` → `inherit`). Read tier: every member may set their own. Members only: a public or org-visible reader who was never added, and a server admin who isn't a member, get `403` "Nest not found or not accessible. Only people added to a nest manage its emails." and nothing is written (prd.md §11, §21 A4; prd-s4 §11). MCP twin: `context_nest_email` (the same refusal, `UNAUTHORIZED_ACTION`).

**Unsubscribe link** — `GET`/`POST /email/unsubscribe/:token` (no auth; the signed token in the email is the credential). `GET` shows a page with one button and writes nothing (link scanners open every URL). `POST` (the button, or a mail client's `List-Unsubscribe=One-Click`) sets that person's emails about that nest to `off` and answers "You won't get emails about <Nest> any more." A digest's link is an account link: its page asks "Stop emails from ContextNest?" with "Stop all ContextNest emails" (account mode `off`) and "Only stop emails about <Nest>"; one-click `POST` turns the account off. Either answers "Done. You'll only see these in the app. Change it any time on Your Account." A bad or forged token is `404` "This link isn't valid. Change nest emails from the Connect panel in the nest." Rate limited per IP (60 per 10 minutes; past it `429`). Every nest email but an answer carries `List-Unsubscribe` and `List-Unsubscribe-Post: List-Unsubscribe=One-Click` with this URL.

### How often email comes — `GET`/`PATCH /me/email-settings`, `POST /me/seen` (Email a nest, rollup 2)

Email about what is for you (reviews, mentions, assignments, access decisions, what was shared with you…) no longer goes out one message per event. Each event is an inbox row (My Work); the email gate sends it later as a **morning digest** or, for what needs you, a short **"needs you"** email, following the policy file (`src/notify/email-policy.default.json`, see CONFIGURATION.md): weekdays only, no email in quiet hours (19:00–07:00 local), at most 3 such emails a day, nothing about rows you have read or can no longer open, nothing while you are in the app. Answers to questions you email are never held or counted.

- `GET /me/email-settings` → `{ mode, time_zone, time_zone_source, effective_zone, times, twice_times, quiet_hours, per_person_per_day, group_minutes, nests: [{ nest, name, mode, effective }] }`. `mode` is `digest` (default: one email each weekday at 8:00, plus a short email when something needs you and you're not in the app), `digest_twice` (8:00 and 14:00), `now` (grouped every 15 minutes during the day) or `off` (in-app only).
- `PATCH /me/email-settings { mode?, time_zone?, source? }` (a read-only key gets `403`; a nest-scoped key can't reach account routes — it sets its own nest's mode with `PUT /nests/:id/email/me`). `time_zone` is an IANA name (stored canonical, `Asia/Calcutta` → `Asia/Kolkata`; `400` "time_zone must be an IANA zone such as America/New_York"). `source: "browser"` is the app reporting the browser's zone on load (it doesn't when you picked one; never `UTC`/`Etc/*` over a real zone); otherwise the zone is your choice (`manual`). Account-level: a nest-scoped key may not change it.
- `POST /me/seen` — the app, while visible and focused (on focus, and every 60 s): you are in the app, so "needs you" emails wait for the digest. Browser session only: a request with an `Authorization` header is `403`.
- MCP twin: `context_email_settings` (server level and per nest) — `{}` reads; `{ mode?, time_zone?, nest?, nest_mode? }` writes (write tier). An agent identity gets "Agents don't receive email."

### Email to a nest — `POST /email/inbound/sns` (Email a nest, rollup 2)

With `EMAIL_NEST_REPLIES` and its settings (CONFIGURATION.md), every nest email to a person carries a **reply address** in `Reply-To` (`n<30 characters>@EMAIL_REPLY_DOMAIN`: one per person per nest, signed, revoked when they lose the nest, expiring 180 days after its last use). Replying asks the nest: Hootie answers by email, from the documents that person can read, read-only (no write tools; "Hootie can't change anything by email"), threaded on the email they replied to, with SOURCES links to the documents it used. Each nest can turn this off: `PATCH /nests/:id/settings { "email_replies": false }` (owner, nest admin or license-admin; `GET` returns `email_replies`, `email_replies_available` and `email_limits`); MCP: `context_nest_email { email_replies }`.

`POST /email/inbound/sns` is the Amazon SNS endpoint SES publishes received mail to (no auth: the SNS signature is the credential). `404` unless `EMAIL_NEST_REPLIES`; `403` (nothing stored) unless the message's signature verifies, its signing certificate is on `sns.<region>.amazonaws.com`, its `TopicArn` is `EMAIL_INBOUND_TOPIC_ARN` and it is under an hour old; `413` over 300 KB. A `SubscriptionConfirmation` for the topic is confirmed. A mail is acknowledged `200` and handled in the background; one `nest_email_log` row (kind `in`, keyed by the SES message id, so a redelivery does nothing) records its verdict: `answered`, `failed`, `access_lost`, `spam`, `loop` (auto-replies, bulk mail, bounces, our own mail, more than 10 an hour in one thread), `no_address`, `unauthenticated` (DMARC not passing, several From, a different Sender: nothing is sent), `not_yours` (the sender isn't the address's owner: a neutral "Your email wasn't answered" that never names the nest), `expired`, `no_access`, `unavailable`, `off`, `no_model`, `capped` (`EMAIL_ASK_PER_*`, and the burst limit shared with MCP), `empty` (no question above the quoted text), or with reason `refusal_suppressed` when a refusal limit held the reply back. The question is the text above the quote (cut at the reply marker, "On … wrote:", Outlook and Apple Mail header blocks, `>` lines, `-- `), at most 4,000 characters; attachments are not read. The log keeps the question, answer and cited ids (never the body or the token); the message log keeps recipients only. Retention: the question and answer text are cleared after 90 days and rows deleted after a year; a mail that never reached an address owner (spam, loops, `no_address`) is deleted after 7 days; deleting a nest or a person deletes their rows and reply addresses. A mail is answered only when its raw message has exactly one `From` (matching the one SES reports) and at most one `Sender`.

### Service desk — `/nests/:nestId/service-desk` (SERVICE_DESK_ENABLED)

Email to a nest's **help address**, `help@<slug>.<SERVICE_DESK_DOMAIN>`, becomes a **service request**: a task node `nodes/requests/sr-<n>` (`SR-<n>`) tagged `#service-request` and `#sr:<status>` on the nest's "Service requests" board (made when the desk is turned on). It arrives on the same `POST /email/inbound/sns` path as email replies (the route exists while either feature is on). Status, assignee and priority live on the node, so the board, My Work and the task tools see them; the requester, the thread and the response clock are the desk's own (migration 131). Every message is also appended to the node as a new version, never notifying `@mentions`. Customer text goes in as one fenced block (longer than any backtick run inside it) and the requester's name and the subject are markdown-escaped, so nothing a customer writes renders as an image, a link, a `[[wikilink]]` or a heading.

- **Private only.** Requests hold customers' email, so the desk runs only in a **private** nest that isn't published API-only: `PATCH /service-desk/settings` with `enabled: true` is `409` otherwise, and while the desk is on, `PATCH /nests/:id/visibility` to `org` or `public` and turning on API-only publishing are `409` ("This nest runs a service desk, so it stays private…"). A request's document is read only by people added to the nest, never a visibility-only reader or a server admin who wasn't added, even after the desk is off and the nest opened; it can't be published to the web (`400`) and is never a page of the public docs site, and the images kept from its email (`/nests/:id/assets/<file>`) are served only to those same people. A `[[wikilink]]` inside fenced code makes no graph link. Deleting a request's document deletes its thread.

- **Intake.** A mail whose envelope recipients include a help address: spam, virus and loops are dropped as for replies (mail from the desk's own domain is a loop; more than 20 mails an hour from one sender to one nest, taken or held, are a loop, reason `sender_rate`; past 500 open held mails a nest holds no more, reason `held_full`). A mail that fails authentication (DMARC not `PASS`, more than one From, a differing Sender) is **held**, never a request. With `senders: "domains"`, a sender whose domain (or a subdomain of it) isn't listed is held too, unless it replies on its own request. Otherwise a reply **from the requester** threads onto their request by `In-Reply-To`/`References` (ids over 250 characters are ignored), or by `[SR-n]` in the subject; anyone else's mail is a new request, held when their domain isn't listed; a Resolved or Waiting request reopens and its clock restarts, while a reply already owed keeps its due time. Anything else is a new request (status `new`, first-reply clock started), acknowledged by email when `auto_ack` is on. Mail that can't be saved (its request is archived or under review) is held with reason `failed`, even past 500: fix the request, then accept the mail. A Message-ID already taken or held is a duplicate. HTML is sanitized to text, quoted history and signatures are cut, text is kept to 20,000 characters (and says so), and the subject to 200. Attachments: images up to 10 MB are kept in the nest's assets when email text is stored; other files are listed by name and size; 25 MB or more is refused with a note. **In practice mail is much smaller:** SES passes a whole email over SNS only up to about 150 KB (and the route reads at most 300 KB), so a larger one, such as most screenshots, never reaches the desk. With `store_text: false` only the sender, subject and dates are stored. The inbound `nest_email_log` row's verdict is `desk_request`, `desk_threaded`, `desk_held` (reason `not_allowed`, `unauthenticated` or `failed`), `desk_unavailable`, `duplicate` or `loop`.
- **Response targets.** One target for every priority, in business minutes (Monday–Friday 9:00–18:00 US Eastern): first reply `first_reply_minutes` (default 240), next reply `next_reply_minutes` (default 540, one business day). Waiting on customer pauses the clock and keeps the minutes left; leaving Waiting resumes it; a reply stops it until the customer writes again; Resolved clears it, and reopening starts a new one. `sla.state` is `over`, `at_risk` (under an hour left), `on_time`, `paused` or `none`.
- **Access.** Reads need a person added to the nest (a visibility-only reader gets `404`). Reply, set, note, accept and drop need write access (`403` "Replying, adding notes and changing requests needs write access to this nest."). Settings changes need the owner, a nest admin or the license-admin (`403`). A read-only credential reads.

#### GET / PATCH `/service-desk/settings`
`{ enabled, available, address, senders: "any"|"domains", domains: [], store_text, auto_ack, first_reply_minutes, next_reply_minutes, board_id }`. New nests start at `senders: "any"`, `store_text: true`, `auto_ack: true`. `PATCH` takes any of `enabled`, `senders`, `domains` (bare domains, at most 50; replaces the list), `store_text`, `auto_ack`, `first_reply_minutes`, `next_reply_minutes` (15–5400); `400` names a bad value. `available` is whether the server can receive it (switch, domain and inbound topic).

#### GET `/service-desk/requests?status=&scope=&q=&company=&limit=&cursor=`
`{ requests: [{ id: "SR-12", number, node_id, subject, requester: { email, name, company }, status, status_label, assignee, priority, created_at, updated_at, sla: { kind, due_at, state, paused_minutes } }], total, next_cursor }`. `limit` defaults to 100, at most 500. `total` is always the whole count for the filter; `next_cursor` (or `null` on the last page) goes back as `cursor` for the rows after this page (keyset paging on the sort order, so a page never repeats or skips a row that stayed in place). A `cursor` the list didn't give out is `400`. `status`: `open` (default, not resolved), `any`, `new`, `in_progress`, `waiting`, `resolved`. `scope`: `mine`, `unassigned`, `all` (default). Sorted over → at risk → on time → paused, then by due time, then newest number. Only requests whose node the caller can open.

#### GET `/service-desk/requests/:ref`
`:ref` is `SR-12` or `12`. The summary plus `text_stored`, `suggest_note` (when no email text is stored: "This nest doesn't store email text, so there's no text to read. Hootie can't suggest an answer.") and `thread: [{ id, kind: "in"|"ack"|"reply"|"note"|"event", author, body, at, meta }]` (`body` is `null` for text not stored; `meta` carries attachments, sources, `drafted_by_hootie`).

#### PATCH `/service-desk/requests/:ref`
`{ status?, assignee?, priority? }`. `assignee` is an email on the nest's roster, `"me"`, or `null`. Moving to `in_progress` with nobody assigned assigns the caller.

#### POST `/service-desk/requests/:ref/reply`
`{ text, then_status?, sources?, drafted_by_hootie? }`. Emails the requester from the help address (`Reply-To` the same), subject `[SR-n] Re: <subject>`, threaded on the customer's mail. Citation numbers (`[1]`) are taken out of the email; `sources` (node ids) stay on the request. Meets the first-reply target. A New request becomes In progress (assigned to the replier if nobody is) unless `then_status` says otherwise. If the email isn't sent, `502` and nothing is recorded; an archived request is `409` and nothing is sent. Once the email is sent the call succeeds: if the request's document can't be written then (it is under review), the reply is still in the thread, with an event that says so. Logged in `nest_email_log` as kind `sd_reply` (the acknowledgement is `sd_ack`).

#### POST `/service-desk/requests/:ref/notes`
`{ text }` → `201`. An internal note on the request: never emailed.

#### GET `/service-desk/held` · POST `/service-desk/held/:id/accept` · POST `/service-desk/held/:id/drop`
`{ held: [{ id, from, name, subject, text, reason, reason_text, received_at }] }`. Accept (`201`) makes the request (or threads it) and acknowledges it when that is on; drop marks it dropped and deletes its text. A second accept or drop is `404`. Held mail from something that isn't a plain address becomes a request with no acknowledgement, and replying to it is `400`.

**MCP** (while `SERVICE_DESK_ENABLED`, on the nest's `/nests/:id/mcp` and on the server-level `/mcp` with a required `nest` argument, with the same access checks): `context_service_desk_list` (`{ status?, scope?, q?, company?, limit?, cursor? }`), `context_service_desk_get` (`{ request }`), `context_service_desk_set` (`{ request, status?, assignee?, priority? }`), `context_service_desk_reply` (`{ request, text, then_status?, sources?, drafted_by_hootie? }`), `context_service_desk_note` (`{ request, text }`), `context_service_desk_held_list`, `context_service_desk_held_accept` (`{ id }`), `context_service_desk_held_drop` (`{ id }`) and `context_service_desk_settings` (omit everything to read). Each calls the same code as the route it names; refusals are tool errors (`DOCUMENT_NOT_FOUND`, `UNAUTHORIZED_ACTION`, `VALIDATION_FAILED`). list, get, held_list and settings are offered to a read-only key; settings refuses it a change. Over OAuth, list, get, held_list and reading settings need `nests:read`; the rest, and changing settings, `nests:write`.

The roster rows carry `principal_kind` (`human` | `system`). A named system can't be added through `POST …/collaborators` (use `POST /systems/:id/nests`) and can't be promoted to `admin` (400).

### GET `/nests/:nestId/mentionable` (read+, members only)
```json
{ "people": [{ "email": "owner@x.com", "name": "Olive Owner", "member": true }] }
```
Nest people only — never the server directory, whatever `PEOPLE_SUGGEST_ALL_USERS` says. `member` is always `true` (kept for older clients). Only members can be a card's `assignee`; an owner/admin assigns someone new by typing their full email in the Board's picker, behind a share-the-nest step.

Everyone who can reach the nest (owner, collaborators, shared-team members, stewards, grant holders) — the roster the `@mention` pickers offer and validate against. With `PEOPLE_SUGGEST_ALL_USERS` on, a typed `@` naming a registered account off the nest (exact email, unique local part or name) adds nobody, and reaches them only if they can already open the document (PO-1597); the write reports them under `needs_access` so the writer can add them on purpose (PO-1625, PO-1788). They are not listed here.

Read-tier, because commenting is read-tier and a read-only reviewer is the person most likely to tag someone. The property `GET /collaborators` protects with its write tier is kept by a narrower rule: **you may see the roster if you are on it.** A caller who reaches the nest only through its visibility (`public`, or `org`) is not on the roster → `403`, and neither is someone on it only through a share or a stewardship on one document, folder or tag (`403`, or `404` where the nest route is closed to them). Write+ callers pass regardless (they can read the fuller roster anyway).

### GET `/people/suggest?q=&limit=` (auth required)
```json
{ "people": [{ "email": "c@x.com", "name": "Carl Colleague", "source": "nest" }] }
```
Server-wide, not nest-scoped: the people the caller **already works with** — anyone on a nest they own or collaborate on (its owner, collaborators, active stewards) and anyone on a team they own or belong to. `source` ∈ `nest` / `team` / `directory`. For a server admin the directory is every user; `GET /auth/teammates` remains the admin-only full roster.

Scope is deliberately narrow by default, because a single server may hold several unrelated organisations: `PEOPLE_SUGGEST_ALL_USERS` (off by default, Settings → Features → People directory) widens it to every registered account, which is right for a single-company deployment and wrong for a shared one. A server admin always sees every account.

`q` filters on name or address (substring, case-insensitive); `limit` caps the list (default and max 20). Suggestions are a convenience for the add-a-person pickers — an address that appears nowhere here is still valid to submit (that is how you invite someone with no account yet), and the add itself re-checks permission and the escalation cap.

`for=mention` is what the chat `@` picker sends. It returns only `directory` people, and only while `PEOPLE_SUGGEST_ALL_USERS` is on. A server admin gets the same answer. These are the people outside the nest that a sent `@name` reaches, so the picker never offers someone the message would not reach. While the setting is off, the answer is `{ "people": [] }`.

---

## 3c. Named systems (machine identities) — `cnst_sys_…`

A named machine identity ("GitHub sync", "Nightly indexer") with `capability` `read` (viewer) or `write` (editor) on one or more nests. It is built on the same **service identity** a headless access key gets (no password, never a browser session, no OIDC / SSO / PromptOwl-ticket sign-in, `/auth/login` refuses it like a wrong password, `/auth/admin/reset-password` answers 400, not a seat, not in `/auth/teammates`, people search, `/stats` or telemetry) — but it is **not** a headless reader: instead of the reader allowlist it gets an ordinary collaborator row on each granted nest, so **governance is unchanged**: stewardship, submit-review and approval apply exactly as for a human editor, and a system can't approve its own submission. **Writes are attributed to the system.** Its identity (`email`, e.g. `github-sync-1a2b3c4d@system.contextnest.invalid`, an unroutable reserved domain) is the author in version history and provenance, never the person who created it. It belongs to its nests, not its creator: removing the creator from the nest or the server revokes nothing.

A system key works only inside its granted nests (others 403/404). It can list them (`GET /nests`) and use the server-level `/mcp` (but not `nest_create`). Anything else is **403** `{ "code": "system_key" }`: every `/auth/*` route (it can't mint, list or rotate keys or change a password), `/systems`, `/admin/*`, `/me/*`, `/search`, `/index`, `POST /nests` and edits/deletes of a nest itself. Inside a nest it never reaches `collaborators`, `teams`, `visibility`, `settings`, `reader-mode`, `site`, `grants`, `systems`, `headless`, `publications`, `branding`, `metacognition`, `schedules`, `hooks`, `env`, `connectors`, `trace`, `stewards`, `archive`, `restore`, `push-allowlist` or `pending-pushes`.

Who may manage a system (always a person on a full credential — a read-only key, a headless access key or a system key gets 403):
- **see / list**: an admin of at least one nest it works in. A listing names only the nests you administer, and counts the rest (`other_nest_count`).
- **add a nest**: you manage the system (admin of one of its nests) **and** you administer the nest you're adding.
- **remove a nest**: admin of that nest. Removing its last nest retires the system and revokes its key (`system_deleted: true`).
- **rotate / revoke**: admin of **every** nest it works in, since both cut off all of them. Otherwise, remove your own nest from it.

Every endpoint has an MCP twin, `context_systems` (§9). The plaintext key is returned **once**, on create and rotate.

#### POST `/systems` (owner/admin of every listed nest)
```json
{ "name": "GitHub sync", "capability": "write", "nest_ids": ["<nestA>", "<nestB>"] }
```
→ `201 { "id", "name", "email", "capability", "key_prefix", "nests": [{ "id", "name", "permission" }], "other_nest_count", "created_by", "created_by_email", "created_at", "last_used_at", "api_key": "cnst_sys_…" }`. `capability` defaults to `read`. 400 for a missing name (max 60 chars), a capability other than read/write, or empty `nest_ids`. 403 if you don't administer one of the nests.

#### GET `/systems` / GET `/nests/:nestId/systems`
`{ "systems": [ … same shape, without api_key … ] }`. The first lists every system you can see. The second lists those working in that nest (owner/admin of it).

#### POST `/systems/:systemId/rotate` · DELETE `/systems/:systemId`
New `api_key` / `{ "deleted": true }`. The old key fails immediately.

#### POST `/systems/:systemId/nests` · DELETE `/systems/:systemId/nests/:nestId`
Body `{ "nest_id": "…" }` to add. Returns the system / `{ "removed": true, "system_deleted": false }`.

---

## 3a. Share grants (one document / one folder)

A **grant** gives one person access to a **single document** or **everything under one folder**, without making them a nest-wide collaborator. Access only — a grant is not stewardship and confers no approval rights.

Resolution: a grant covers a node when the node id equals `target` or sits under `target + "/"`. `write` outranks `read` when several grants overlap. A grantee with no nest-wide permission sees **only** the nodes their grants cover — `GET /nests/:id/nodes` is filtered to them.

**Discovery.** A grantee finds the nest by logging in: it is listed in `GET /nests`, and `GET /nests/:id` returns it, both with `permission: "read"`, `roles: ["viewer"]`, and `grant_only: true`. The list card is scoped to their slice, not the nest — `document_count` counts only the documents their grants cover, and `collaborator_*` / `steward_*` come back empty, so being shared one document never reveals how large the nest is or who else works in it. Grant-only nests deliberately do **not** enter the work inbox or `/stats`: those are governance surfaces over documents the grantee can't read.

The nest routes report a grantee as a `read` caller so the nest resolves instead of 404ing, but this buys no authority: rename, delete, import, and settings-write still require `owner`/`admin`, and the remaining nest paths (`/settings`, `/stewards`, `/collaborators`, `/review-queue`, `/feed`, …) are not on the grantee's middleware allow-list at all — they answer `404`. A grantee's reachable surface is exactly: `GET /nests/:id`, `GET /nests/:id/nodes` (filtered), the granted nodes themselves, and the read-query routes (`/query`, `/search`, `/context`, `/export`), each scoped to their grants. Note `resolveNestPermission` still returns `none` for them — that is what routes them into the per-node grant checks.

Managing grants is **owner / nest admin / server admin** (`canManageStewards` — same authority as the steward roster). Everyone else gets `403`.

### GET `/nests/:nestId/grants`
```json
{ "count": 1, "grants": [{ "id": "...", "target_type": "document", "target": "nodes/win-loss-log", "user_id": "...", "email": "guest@x.com", "role": "read", "granted_by": "owner@x.com", "created_at": "..." }] }
```
The whole nest's sharing roster, annotated with the grantee's email.

### POST `/nests/:nestId/grants`
```json
{ "target_type": "document", "target": "nodes/win-loss-log", "email": "guest@x.com", "role": "read" }
```
- `target_type` ∈ `document` / `folder`; `role` ∈ `read` / `write` (default `read`).
- `target` is a node id (`nodes/win-loss-log`) or a folder prefix (`nodes/gtm/deals`).
- A folder target must name a **subfolder**: a bare `nodes` root would match every node and silently share the whole nest → `400`.
- Re-granting the same `(target_type, target, user)` updates the role rather than duplicating.
- Auto-creates a placeholder user (`is_invited = 1`) if the email is unknown, same as collaborator invites.
- `201 { grant }`.

### DELETE `/nests/:nestId/grants/:id`
`{ "deleted": true }`, or `404` if the grant isn't in this nest.

Moving a document carries its **document** grants to the new id; deleting it drops them. **Folder** grants pin to a path, so a moved document leaves one share and joins another. Grants do not travel in a nest export bundle.

Agent equivalent: the `context_grant` MCP tool takes the same four fields in one call (see §MCP and `/llms.txt`). A document grant on a conversation or a private channel is refused (`409`) on every path, approved access requests included: chat membership changes only through the chat routes (PO-1555). In the UI: **Share this document** on a document's ⋯ menu, and the share icon on a folder row in the nest view.

### Access requests (when a write is refused)

Someone who can **see** a document, folder or nest but not change it can ask for write access instead of stopping at the refusal. The nest owner, a nest admin or the server admin decides; approving grants through the paths above — a `write` **share grant** on the document or folder, or nest **collaborator** `write` (an existing collaborator row is only ever upgraded). A viewer holding a `write` grant on a document can edit that document's routes (the share counts on top of their nest `read`).

**The refusal.** A write the caller could ask about answers `403` with:
```json
{
  "error": "You don't have edit access here. …",
  "code": "forbidden",
  "can_request_access": true,
  "target": { "type": "node", "id": "nodes/pricing" },
  "level": "write",
  "required_permission": "write",
  "your_permission": "read",
  "access_request": { "id": "…", "status": "pending", "created_at": "…" }
}
```
- `target.type` is `node` for a document's own write routes (`PATCH`/`DELETE /nodes/:id`, `…/revert`, `…/move`, `…/discard`, `…/watchers`), and `nest` for creating, uploading and every other nest-level write — creating needs nest write, which a folder share doesn't give.
- `access_request` is the caller's latest request for that target when it is `pending` (say "Request pending", don't offer a second ask) or `denied` (carries `resolved_by`, `resolution_note`, and `can_ask_again_at` — ISO, while the hour a denial holds is still running, else `null`). Absent otherwise.
- Not sent to signed-out readers or headless access keys, and not on admin-tier refusals (visibility, roles). A nest the caller can't see is still `404` with no hint.

The UI turns that body into a "Request edit access?" prompt over whatever the person was doing, so an unsaved edit stays put; viewers also get a **Request edit access** button on documents and on the nest page.

### POST `/nests/:nestId/access-requests`
```json
{ "target_type": "node", "target_id": "nodes/pricing", "level": "write", "note": "fixing the Q3 numbers" }
```
- `target_type` ∈ `node` / `folder` / `nest`; `target_id` is the node id, a folder path (`gtm/deals`, normalized like `nodes/gtm/deals/`), or ignored for `nest`. `level` defaults to `write`.
- `201 { request, created: true }`; asking again while one is pending → `200 { request, created: false }` with that request.
- `404` when the caller can't see the target, `400` when they already hold that access, the nest is archived, or they aren't signed in, `429` within an hour of a denial for the same target (so a denied person can't re-file on every refused save), or when the caller already has 10 requests pending in the nest.
- Read tier: a viewer, and someone reaching the nest only through a share grant, may call it.
- Notifies the owner and nest admins: inbox row (`access_requested`), email, nest channels.

**Ask an owner to invite someone (PO-1625).** `{ "invite_email": "sal@fernhill.test", "note"?: "…" }` files a request FOR that person: nest-level `read`, `requester_id`/`requested_by` = the invitee, `invited_by` = the caller. Used after a write reported the person under `needs_access` with an empty `can_add` (the caller cannot share). Rules about the caller: on the nest's roster (`404` otherwise, also for someone who cannot see the nest); `PEOPLE_SUGGEST_ALL_USERS` on (`400` otherwise); a well-formed address that is not their own (`400`); `429` when they already have 10 invite asks pending in the nest; `409` for a chat container nest (PO-1555). Naming someone already on the nest's roster is `400` (the caller can see the roster), unless the body also carries `node_id` (PO-1788): then it asks that this roster member may **edit** that document, and the receipt is `target_type: "node"`, `target_id` = the document, `level: "write"`; approval makes a document grant. The caller must be able to open the document (`404` otherwise). A `node_id` sent for someone outside the nest is ignored (they are asked into the nest). Everything else answers the same `201 { "request": { nest_id, target_type: "nest", target_id, level: "read", status: "pending", requested_by, invited_by, note, title } }`, with no request id and no user id, whether or not the address has an account: a server can host several organizations, and the response body must not tell one about another's people. The caller's cap counts only filed asks and response time differs, so these can still hint; the route needs `PEOPLE_SUGGEST_ALL_USERS` on, which lists every account anyway. Behind it, a request is filed only for a person with an account and no access yet, once per invitee (asking again keeps the pending one); for an address with no account, a system or agent, someone who can already open the nest through its visibility, or within an hour of a denial, nothing is filed and nobody is told. The caller finds a filed ask in their own `GET /access-requests`. The admins' inbox row reads "<asker> asked to invite <invitee>". The invitee is told nothing until an owner approves: approval adds them through the ordinary share path (`nest_invite` notification, billing check), and the decision (`access_approved` / `access_denied`) goes to the asker. MCP: `context_request_access` with `invite`.

### GET `/nests/:nestId/access-requests?status=pending|approved|denied|all`
`{ requests: [...], can_decide }`. Deciders see the nest's queue; anyone else sees only their own requests. Each row: `id, nest_id, requester_id, requested_by, target_type, target_id, level, note, status, created_at, resolved_by, resolved_at, resolution_note, run_id, invited_by, title` (`run_id`: the agent run that filed it, else `null`; `invited_by`: who asked an owner to invite the requester, else `null`). "Their own requests" includes the invites they asked for.

### GET `/nests/:nestId/access-requests/mine?target_type=&target_id=`
`{ request }` — the caller's latest request for one target, any status (with `can_ask_again_at`), or `null`.

### POST `/nests/:nestId/access-requests/:id/approve` · `/deny`
Body `{ "note"?: "…" }`. Owner / nest admin / server admin only (`403` otherwise). The decision is claimed atomically first, so an approve and a deny racing can't both act; an approval then grants, and a grant the plan refuses (`402`) or that gives the requester a billed role without `X-Confirm-Billing: true` (`409 billing_confirm`) puts the request back to pending. Approving on an archived nest is `400` (deny still works). `404` when the request isn't pending in this nest. The requester gets an inbox row (`access_approved` / `access_denied`) and an email.

Requests also appear in `GET /me/work` as `type: "access"` items (`request_id`, `target_type`, `level`, `reason` = the note): in `items` for whoever can decide them, in `waiting` for the requester. Agent equivalents: `context_request_access`, `context_access_requests`, `context_resolve_access_request`; a refused `context_create` / `context_update` / `context_delete` / `context_move` names `context_request_access` and carries the same `can_request_access` / `target` / `level` fields in its structured result.

---

## 3b. Teams (group sharing)

A **team** is a reusable, owner-managed group of users. Each member carries a **role** (`admin` / `editor` / `viewer`) set on the membership and applied uniformly on every nest the team is shared to. Sharing a team onto a nest records a `{teamId, teamName}` ref on `nests.shared_teams` (no join table); every member then resolves to their own role there, combined highest-wins with any direct collaborator / steward grant.

Member role → access mapping:

| role | nest permission | governance role |
|------|-----------------|-----------------|
| `viewer` | `read` | viewer |
| `editor` | `write` | editor |
| `admin` | `admin` | admin |

Sharing a team whose members carry a governance role (`viewer`/`editor`) turns `stewardship_enabled` on for the nest (parity with assigning an individual steward). An `admin`-only team is collaborator-style and does not.

### Team management (global)

Auth is the shared session/key auth. Management is gated by the caller's role on the team (the server/license admin may manage any team): **add people** = editor/admin members + owner (escalation-capped — can't grant above your own role); **rename / change-role / remove** = admin members + owner; **delete** = owner only. Unregistered member emails mint a placeholder user (`is_invited = 1`), same as collaborator/steward invites.

- **POST `/teams`** — `{ "name": "Platform" }` → `201 { team }`. Any user may create a team (they become its owner). A name that another team has (any case) → `409`; on a shared deployment only the owner's own teams count. `PATCH /teams/:teamId` applies the same rule. An import keeps its upstream name.
- **GET `/teams`** — the teams the caller can see → `{ teams: [...] }`. On a shared deployment (`SHARED_DEPLOYMENT` on) that is the teams the caller owns **or is a member of**; on a single-organization server it is **every team on the server**, and any signed-in user may also read `GET /teams/:teamId`. Seeing a team never grants managing it. The team is enriched with `owner_email`. For a server admin only, each member also carries `registered` (real account vs invited placeholder); nobody else gets it, on any team route, so adding an address answers the same whether or not it has an account (PO-1638).
- **GET `/teams/:teamId`** — owner, a member, or the server admin may view → `{ team: { id, name, owner_id, owner_email, members: [{ userId, email, role, registered? }], ... } }`.
- **PATCH `/teams/:teamId`** — `{ "name": "..." }` rename (admin/owner). Also refreshes the cached `teamName` in every nest that shares this team.
- **DELETE `/teams/:teamId`** — delete (owner/server-admin); strips the team's ref from every nest's `shared_teams`.
- **POST `/teams/:teamId/members`** — `{ "email"|"user_id", "role" }` add a member (`role` ∈ `admin`/`editor`/`viewer`) → `201 { team }`. Editor/admin members + owner, capped to the caller's own role. Duplicate member → `409`; invalid role → `400`; above your level → `403`. A `user_id` follows the shared-deployment rule of `POST /nests/:nestId/collaborators` (`400 "User not found"` for an id the caller doesn't already work with).
- **PATCH `/teams/:teamId/members/:userId`** — `{ "role": "..." }` change role (admin/owner, capped).
- **DELETE `/teams/:teamId/members/:userId`** — remove a member (admin/owner); their access to every shared nest is revoked immediately (no per-user rows).

A team-shared nest also appears on each member's dashboard (`GET /nests`) with their role, so they can open it and act per their role.

### Hosted subscription (`/hosted-subscription`)

On a shared deployment (`SHARED_DEPLOYMENT=true`) PromptOwl holds the hosted Free and Team seats. These routes 404 on a self-hosted server.

- **GET `/hosted-subscription`** — the caller's hosted plan → `{ plan, ownerEmail, seatsAllowed, seatsUsed, members, canManage }`. Free is 10 seats. Team uses the paid seat count. A Team owner or member can read it. After Team checkout, PromptOwl SSO can land the buyer on `/subscription` with `next=/subscription`.
- **POST `/hosted-subscription/members`** — `{ "email" }` add a person. Team owner only. Uses one paid seat. Then the local Hosted Team roster is synced.
- **DELETE `/hosted-subscription/members`** — `{ "email" }` remove a person. Team owner only. The owner cannot be removed.

A billed grant on a Team owner's nest is refused unless that person is on the subscription. On Free, a new billed person is refused once that owner's nests already have 10 billed users.

### PromptOwl team import (`/teams/promptowl/*`)

Copy the teams the caller owns in PromptOwl into this server. Both routes are capped at 10 requests per IP per 15 minutes.

**Only a PromptOwl sign-in can import.** Signing in with PromptOwl parks the device token in an httpOnly cookie (`cnst_po_token`, `Path=/teams`, lifetime of the session), and these routes read it **from there and nowhere else** — a token in the request body is ignored, so a user who signed in another way (SSO, OIDC, password) cannot import by supplying one. Hiding the UI is the other half of this rule, not the enforcement.

The token is **never written to the database**: PromptOwl hands it over exactly once, and a self-hosted server holding live credentials for someone else's SaaS is a far worse liability than a cookie that dies with the session. `Path=/teams` means the browser only attaches it to these routes. It is scoped upstream to `user:read` + `teams:read`, so it cannot act as the user in PromptOwl (no agent chat, no credit spend) even if it leaks.

Sign-in also sets `cnst_po_session=1` — a readable, secret-free marker so the SPA knows whether to offer the PromptOwl Teams tab. Both cookies are cleared on logout.

**`428 Precondition Required`** with `{ code: "promptowl_connect_required" }` means "no PromptOwl session — sign in with PromptOwl". It is deliberately **not** `401`: the caller is authenticated here, and a `401` would read to the SPA as an expired session and bounce them to the login screen. The same 428 is returned when PromptOwl rejects the token (revoked upstream), and the cookie is cleared so a dead token isn't replayed forever.

An imported team carries `source: "promptowl"` and `external_id` (its PromptOwl id); a team created here has `null` for both. `(owner_id, source, external_id)` is the import key — a re-import updates that same team rather than duplicating it, and survives a rename on either side. Two users importing the same PromptOwl team each get their own local team.

- **GET `/teams/promptowl`** — `{ teams: [{ id, name, owned, your_role, source, enterprise, updated_at, members: [{ email, role }] }] }`. Read-only. Returns every team the caller owns **or belongs to** in PromptOwl; `your_role` is their role on it there. No PromptOwl session → `428`; unreachable PromptOwl → `400`.
- **POST `/teams/promptowl/sync`** — `{ "team_ids": [...] }` → `{ results: [{ team_id, external_id, name, created, added, updated, removed }] }`, where `added`/`updated`/`removed` are member emails. A `team_id` the caller has nothing to do with upstream → `400` (unrelated and nonexistent teams are refused identically, so the error can't be used to probe which ids exist).

  **Importing requires `Owner` or `Editor` upstream** → otherwise `403`, and the whole batch is refused before any writes. The local copy is owned by the importer — free rein to rename it, rewrite its roster, and share it onto a nest. A view-only member of the upstream team holds none of that and must not gain it by copying the team here; that's the same escalation `shareTeamWithNest` already refuses. PromptOwl's `Viewer`, its default `User`, and any unrecognized role all count as no authority.

  **PromptOwl wins.** The local roster is reconciled to match: roles are reset and members no longer in the PromptOwl team are **removed**, including ones added here by hand. Roles map `Owner→admin`, `Editor→editor`, `Viewer→viewer`, and `User`→`viewer` (as does any unrecognized role — an unknown role must never widen access). The importer is the local team's owner and is not written into the roster. Unregistered member emails mint placeholders exactly as `POST /teams/:teamId/members` does.

### Nest team-share (`/nests/:nestId/teams`)

- **GET** `(write+)` — teams shared onto the nest, enriched with members: `{ teams: [{ teamId, teamName, members: [{ userId, email, role }] }] }`. Write-tier (like the collaborator roster) so a read tier can't enumerate emails.
- **POST** `(admin)` — `{ "team_id": "...", "welcome_email"?: true, "note"?: "…" }` share a team → `201 { teams, email }`. One share email per member, To that member only (never Bcc): a member new to ContextNest gets the welcome email "through your team <Team>" (with `welcome_email: false`, none), everyone else no email at the share (it goes into their next email digest, `email: "digest"`); the sharer gets nothing. `email` maps each member's user id to the outcome `POST …/collaborators` reports. Members added to a team later get theirs the same way. Already shared → `409`. The caller must also be **editor+ on the team** (editor/admin/owner, or server admin); a view-only member sharing → `403`, so a viewer can't project a whole team onto a nest they own.
- **DELETE `/nests/:nestId/teams/:teamId`** `(admin)` — unshare → `{ teams }`.

---

## 4. Nodes (documents)

`nodeId` = relative path without `.md`, e.g. `nodes/api-design`.

### GET `/nests/:nestId/nodes`
Lists all readable docs.
- When `stewardship_enabled = true`, list is filtered by `filterAccessible` — non-steward users only see what they're assigned to.

Optional query params, applied before the per-node enrichment:

| Param | Notes |
|---|---|
| `type` | Node type. A doc with no `type:` counts as `document`. |
| `tag` | Leading `#` optional, case-insensitive. |
| `status` | `draft` \| `pending_review` \| `approved` \| `published` \| `rejected`; aliases normalized. Retired docs stay in this listing regardless — here they are unpublished docs their stewards may still act on. |
| `approved_only` | `1`/`true` — only docs with an approved version, each served at that version rather than the live file. The view a public nest gives a stranger, so an owner can preview what going public would expose. |
| `limit` | Max nodes to return. A non-numeric value is ignored, not an error. |
| `folder` | Present (even as `""`) → that one folder level only, for a lazily-expanded document tree. Absent → the whole nest. |
| `content` | `1`/`true` — include document bodies. **Off by default:** the listing is served from the nest's document index, which holds metadata only, so bodies cost a vault crawl and are opt-in. |
| `summary` | `1`/`true` — the short list: each row has only `id`, `title`, `type`, `tags`, `status` and, on a completed task, `completed_at`. The same documents and statuses as the full list, for every caller, with every other filter; `content` is ignored. For a screen that names documents and shows no more. |
| `assignee` | Board field filter: only nodes assigned to this email (case-insensitive). `none` = unassigned. |
| `priority` | One of the nest's priority keys (default `urgent` \| `high` \| `medium` \| `low`) or `none`. Anything else → `400`. |
| `due_before` | `YYYY-MM-DD`, inclusive. Nodes with no `due` are left out. A malformed date → `400`. |
| `field.<key>` | Custom-field filter, repeatable (every one must match). select / user / date / url / number match exactly (case-insensitive), `multi_select` matches when the option is one of its values, `text` matches a substring, `checkbox` takes `true`/`false` (unset counts as `false`), and `none` matches an unset field. A node whose type the field doesn't apply to never matches. An unknown key → `400`. |
```json
{
  "count": 1,
  "nodes": [{
    "id": "nodes/foo",
    "title": "Foo",
    "type": "document",
    "tags": ["#api"],
    "status": "draft" | "pending_review" | "approved" | "rejected",
    "version": 3,
    "approvedVersion": 2,
    "author": "creator@x.com",
    "collaborators": ["editor@x.com", "grantee@x.com"],
    "created_at": "...",
    "updated_at": "...",
    "content": "# md body — only with ?content=1",
    "schedule": "0 6 * * *"
  }]
}
```
- `approvedVersion` — the published version agents are served, or `null` when none is. It can sit below `version` while a newer version is in review or sent back: the row above has v3 pending and v2 live. Not sent on the `approved_only` view, where `version` already is the approved one.
- `schedule` and `model` are present only on runnable nodes (`type` `agent`/`skill`) that set them; omitted otherwise.
- `fields` — custom field values, key → value (see [Custom fields](#custom-fields--nestsnestidfields)): the stored values plus computed ones (time in status, in seconds). Omitted when the node has none. `status_since` (tasks) — when the node entered its current board column.
- `author` = the doc's creator (frontmatter author, else the first version's author); `null` for old imports with neither. `collaborators` = distinct version authors ∪ document-scope grant holders, minus the author, sorted. Both also appear on the single-node GET below.
- `last_edit` — who sealed the latest version: `{ version, edited_by, edited_by_system?, edited_at, client? }`, on every list row and on the single-node GET below. `edited_by` is the human; `client` is the write's caller attribution (§9.4), so `client.agent` is the agent that made the call. `client` is omitted when the write carried none. One query serves the whole list. Over MCP, `context_get` reports the same two names as a `**Last edited by:** <human> via <agent> (vN)` prose line, for the version it serves (the approved one under stewardship); `context_list` ends each prose row with ` · edited by <human> via <agent>, YYYY-MM-DD` (UTC). MCP carries it in prose only until the engine catalog has a provenance field. That prose is for reading, not a stable wire format: a client that needs the fields should use REST `last_edit` (or `structuredContent` once the catalog carries it). On REST, `last_edit` names the latest edit, draft included, because a member reads the live document there. A caller served approved content (`context_get`, `context_list` under stewardship, `?approved_only=1`) gets the approved version's writers instead, never a hidden draft's. Auto-publish bump versions are not edits and are skipped. `last_edit` is the latest *sealed* version, so it can be older than `updated_at`: a move rewrites `updated_at` without sealing one. The Documents page shows `updated_at` as the time (the key the list and feed sort on) and names `last_edit`'s editor only when `edited_at` is within a minute of it, so a newer time is never paired with an older write's editor. Not sent to public readers or headless keys.
- Public readers (callers who reach a `visibility: public` or `visibility: org` nest without being its owner or a collaborator) do **not** receive `collaborators` or `last_edit` — the fields are omitted, and `author` falls back to the frontmatter value only, never to a version author. The roster is treated as private to the nest's members, like draft content.

### POST `/nests/:nestId/nodes`
```json
{
  "title": "Foo",
  "content": "# Foo\n\nbody...",
  "tags": ["api", "v2"],
  "type": "document",
  "scope": "team",
  "status": "draft",
  "folder": "gtm/deals",
  "schedule": "0 6 * * *",
  "client": { "agent": "claude-code", "session_id": "s-9f2" }
}
```
- Slug derived from title → `nodes/<slug>`.
- Optional `folder` (string) nests the doc → `nodes/<folder>/<slug>`. Each `/`-separated segment is slugified independently (so `../` or absolute paths can't escape the vault); empty segments drop. A leading `nodes/` segment is stripped, so `nodes/gtm/deals` and `gtm/deals` mean the same folder. Max 8 levels deep; each segment (and the title slug) max 100 chars — otherwise `400`.
- `409` when the derived id is already taken (same folder + same title). The existing document is left untouched — update it, or pick another folder or title. The same title in a *different* folder is still allowed here; MCP `context_create` is stricter and refuses it (see [§9 MCP](#9-mcp)).
- Optional `schedule` (free-form cron/interval string, opaque to the server) — **only valid when `type` is `agent` or `skill`**; sent on any other type → `400`. Stored in frontmatter metadata and echoed back on every node response. See [§9 `GET /runnables`](#get-nestsnestidrunnables-read).
- Optional `model` (model id, opaque to the server; 1–128 characters of letters, digits and `. _ : / @ -`, `400` otherwise): the model a runner should use for this agent. Same rules as `schedule`: runnable types only (`400` otherwise), stored in frontmatter `metadata.model`, echoed on node responses, and returned as `agent.model` in the run bundle (`null` when unset, meaning the runner's default).
- Optional `construct` (object) — an agent or skill's Claude Code frontmatter keys: `name`, `tools`, `allowed-tools`, `reads`, `writes`, `mode`, `drive`, `source`, `runs`. Each value is a string or a list of strings; `drive` is one of `communication`, `organization`, `delegation`, `observation`, `setup`; `runs` is `local` or `cloud`; at most 4 KB as JSON. `400` for anything else, or on any other node type. Stored as `metadata.construct` and echoed on node responses; a read that serves the approved version carries that version's block. MCP `context_create` / `context_update` take the same object, and `context_get` returns it, with `schedule` and `model`, in `frontmatter.metadata` of the structured result.
- Optional `description` — the frontmatter one-line summary: one line, at most 500 characters (`400` otherwise), as on `PATCH`. `null` is the same as leaving it out. MCP `context_create` takes it too.
- Optional `prime` (boolean) flags the document as **prime** — it then always requires steward approval, whoever writes it. Owner/admin only; any other caller sending the field gets `403`. Omit to inherit from the nest's `prime_tags`; `false` exempts this document from an otherwise-prime tag. Echoed back on every node response as `prime` (absent when inherited). See `STEWARDSHIP.md → Prime documents`.
- Optional `always_include` (boolean) — the document-scope **always-include** flag (stored as `metadata.always_include`): `true` pushes this document's approved text to every agent entering the nest, `false` exempts it from an always-include tag. Owner/admin only (`403` otherwise); not a boolean → `400`. An always-include document is also prime. Echoed on node responses as `always_include` (absent when inherited from `always_include_tags`).
- If stewardship enabled → status defaults `draft`. Else `approved`.
- Optional `client` — caller attribution, recorded on the version this create seals. See [Caller attribution](#caller-attribution-client).
- Optional `fields` — custom field values, `{ "severity": "high", "estimate": 3 }`. Validated against the nest's definitions: an unknown key, a field that doesn't apply to this node type, a value of the wrong shape, or a computed field → `400` naming the field. Defaults fill fields left out; a required field still empty after that → `400`.
- Optional `view` — the layout of a `type: "view"` node (§1.12), e.g. `{ "blocks": [{ "md": { "ref": "nodes/intro" } }, { "id": "m", "list": { "select": "#metric" } }] }`. Validated with the engine's view schema (§13 rules 30–36: one kind per block, vault refs only — never URLs or `../`, `data_from`/`from` name an earlier block, `render: "pinned"` needs pinned md blocks); a bad block → `400` naming the rule. Only valid on `type: "view"` (`400` otherwise), and a view without one is `400` too. Stored as the `view:` frontmatter key. See [View nodes](#view-nodes).
- Auto-syncs tag index for steward resolution.

Response (201): `{ "node": { ... }, "stewards": [...] }`. A `table` node with a `:ref` column also gets `table_refs: { "total": 3, "unresolved": [{ "column": "account", "row": "r3", "target": "Nope" }] }` — the non-empty ref cells and those naming no node the writer can read (see [Table `:ref` columns](#table-ref-columns--rows-linked-into-the-graph)). Absent for every other node, and for a table body that doesn't parse.

**`202` on a gated nest.** If the nest has `require_push_confirmation` on and this call arrived on a **non-whitelisted API key**, nothing is created: the document is held and the response is the `202 pending_confirmation` body documented under [Push Confirmation Gate](#push-confirmation-gate). A session-cookie caller (a person in the web UI) is never held. Poll `poll_url` for the outcome; the document exists only once `status` reads `applied`.

### GET `/nests/:nestId/nodes/:nodeId`
Full node content. 403 if no steward access (when stewardship on). A view-only member of a governed nest (a `read` collaborator, team viewer, nest-scope viewer steward or `read` share grantee) gets the **approved** version, as a public reader does, unless they can edit the document or the draft is their own; a document that was never approved answers `404 {"error":"Node not found"}`, the same body as a missing id (see STEWARDSHIP.md, "What a view-only member reads"). Add `?format=markdown` to receive `text/markdown` (frontmatter + body) instead of JSON — see [§8 export](#get-nestsnestidexportformatmarkdown--llm-pointed-plain-text-view).

`last_edit` (the list row's block, above) names the edit that produced the version served: the latest edit for a member, the approved version's edit when the approved body is served (a public reader's view, `?approved_only=1`). It is omitted for public readers and for headless access keys. For a headless key that is not new: a key reads as a public reader whenever headless reads are on (and cannot read at all when they are off), so the earlier public-reader gate already left it out. When the served version is an auto-publish bump, `last_edit.version` is the edit beneath it, so it can be lower than the node's `version`. `context_get`'s `(vN)` reports that same edit's version.

**Direct raw fetch** — `?format=raw` returns the node **body** as plain text (no JSON envelope, no synthesized frontmatter):

| Param / header | Effect |
|---|---|
| `?format=raw` | Raw node body as text; Content-Type per node type (table below). |
| `Accept: text/markdown` (header) | Same as `?format=raw` when no `format` param is present. An explicit `format` param always wins (`?format=markdown` keeps the frontmatter+body export; any other `format` value keeps JSON). Exact media-type match only — `text/*` / `*/*` do not trigger it. Matching is presence-based and deliberately ignores q-values: `text/markdown;q=0.1` still triggers raw. |
| `?frontmatter=1` | Only meaningful with raw: prepends the node's YAML frontmatter block exactly as stored, above the body. |

Content-Type by node `type`:

| Node type | Content-Type |
|---|---|
| `document`, `agent`, `skill` (and any other/unset type) | `text/markdown; charset=utf-8` |
| `artifact` | `text/html; charset=utf-8` |
| `tool`, `table` | `text/plain; charset=utf-8` |

Access is identical to the JSON GET — same middleware, grants, and public-reader semantics. Public readers get the **approved snapshot** body (and, with `frontmatter=1`, that snapshot's stored frontmatter); callers without read access get the same 403/404 JSON error as the JSON GET, never body bytes. Without `format`/`Accept` the response is unchanged JSON.

### POST `/nests/:nestId/nodes/:nodeId/revert`
Restore an earlier version by writing its content as a **new** version (history is preserved).

Headers (optional): `X-Base-Version: 4` — the current version you read. `409` if the document changed since; `400` if it is not a whole number. Without it, there is no check.
```json
{ "targetVersion": 3 }
```
Response: `{ "ok": true, "version": <new>, "node": { ... } }`. `400` without a valid `targetVersion`; `404` if that version doesn't exist. Only **sealed** versions can be reverted to — a draft revision is not in the version chain (see below).

### POST `/nests/:nestId/nodes/:nodeId/archive`

Body `{ "reason": "…" }` (optional). Takes the document out of lists, counts, search and agent reads, keeping its history (spec §1.13). Stewards only: nest owner, admin, or a reviewer of this document, otherwise `403`. `423` while a review is pending; `400` when already archived or a suggestion is staged. The document stays readable by id for stewards, with an `archived` block, and answers `404` to everyone else. Edits, discards and review submissions answer `400` until it is restored.

### POST `/nests/:nestId/nodes/:nodeId/unarchive`

Brings an archived document back in the status it left, same version and content. Same permission as archive. List what can be restored with `GET /nests/:nestId/nodes?archived=1`.

Returns `{ ok, status }`. While a document is archived, its title is free, so a live document in the same folder can take it. When a live document has the same title, the response also has `title_clash: { title }`. It does not name the other document, because the caller may not be allowed to read it. The restore still happens. Rename one of the two with `PATCH /nests/:nestId/nodes/:nodeId { title }`. A rename to a title that another live document in the same folder uses, with case ignored, answers `409`.

### GET `/nests/:nestId/nodes/:nodeId/embed`

One linked document or task, as the document page opens it in place. Returns `{ embed: { id, title, type, status, version, published_version, body, draft, tags, assignee?, assignee_name?, due?, completed_at?, can_edit, newer_draft? } }`. `body` is the version the caller gets from `context_get`, or the caller's own working draft (`draft: "own"`). `newer_draft: true` is sent only to a caller who may edit: someone else's draft is on top of the version served, so a save based on that version gets `409`. `404` when the caller can't read the node, the same as an id that does not exist.

### POST `/nests/:nestId/nodes/:nodeId/convert`

Makes tasks or a document from part of a document, and replaces that part with links. The new nodes go in the document's folder. If a step fails, the document does not change and the nodes already made are removed.

- `{ "to": "task", "lines": ["- [ ] Book the venue"], "nth": [1] }` makes one task from each checklist line. Bullets, empty lines and lines that are already links are skipped.
- `{ "to": "document", "heading": "Runbook", "nth": [1] }` moves the heading's section into a new document.
- `nth` says which occurrence is meant (1 is the first) when the text is in the document more than once. Without it, repeated text gets `400`. Text in a code block does not count.
- `{ "undo": [ … ] }`, with `made` from the response, puts the text back and removes the new nodes. A node that someone changed since is kept and listed in `kept`.

Response: `{ made: [{ id, title, version, source, link }], version, content, status }`. Undo returns `{ kept: [{ id, title, by }], version, content }`. `403` without edit access, `404` when the caller can't read the document, `409` when the document changed during the call, or when an API key calls it on a nest that holds agent writes for review. The MCP twin is `context_convert`. Undo is REST only.

### POST `/nests/:nestId/nodes/:nodeId/discard`

Throw away the unreviewed work on a document. No body.

Headers (optional): `X-Base-Version: 3` — the version you read. `409` if the document changed since; `400` if it is not a whole number. Without it, there is no check.

Response: `{ "ok": true, "deleted": <bool>, "version": <sealed|null> }`.

Two outcomes, and which one you get depends on the document:
- It was published before → the file goes back to that version and the draft rows above it are dropped. `deleted: false`, `version` names the version restored.
- It was **never** published → there is nothing to fall back to, so the document is deleted, exactly as `DELETE /nodes/:nodeId` would. `deleted: true`.

Seals no version either way. The number of the discarded draft is not used again: after v3 is discarded, the next version is v4. A draft save is never appended to the engine's history chain — that chain is append-only and hash-linked, so anything recorded in it can never be taken back. Unreviewed work lives in the file plus one governance row; a version is sealed when the draft is **submitted for review**, and again when it is published. That is what makes discarding cheap, and why `ctx verify` is unaffected by it.

`423` while a review is pending — discarding would pull the document out from under the reviewer. Reject the review first. `400` if the sealed version can no longer be reconstructed from the chain (delete the document instead).

### PATCH `/nests/:nestId/nodes/:nodeId`
Headers (optional): `X-Base-Version: 3` — server returns 409 on conflict.

Body (optional, Tracker 0): `base_version` — the same check (header or body, one check, made inside the write lock): 409 `{ error: "Version conflict", current_version }` if the head moved (400 `base_version mismatch` when it disagrees with `X-Base-Version`). `stage` — move a task to that stage (its stage tag is replaced where it sits; 400 `this nest has no stage column` when the nest has none). `submit_review: true` — when the write leaves a draft on a reviewed nest, send it to review; the answer then has `state: "draft"` and `review_id` (`state` is `"published"` otherwise). A task's `parent` must be a document the writer can read: anything else is 400 `parent not found`. A prime document stays prime for the edit that un-primes it: that edit is a draft for review.
```json
{
  "title": "...",
  "content": "...",
  "description": "One-line summary.",
  "tags": ["..."],
  "changeNote": "fixed typo",
  "schedule": "0 7 * * *",
  "client": { "agent": "claude-code", "session_id": "s-9f2" }
}
```
Requires nest write permission.
- `client` — caller attribution, recorded on the version this edit seals. See [Caller attribution](#caller-attribution-client).
- `description` — the frontmatter one-line summary, which the public docs site uses as the page's meta description. Trimmed; one line, at most 500 characters (`400` otherwise). `""` removes it. MCP `context_update` takes the same field.
- `schedule` — runnable types (`agent`/`skill`) only; sent for any other type → `400`. Send `""` to clear it.
- `model` — the runner model for this agent; same rules as `schedule` (runnable types only, `""` clears it).
- `construct` — an agent or skill's construct keys, validated like create. Replaces the block whole; `null` or `{}` removes it.
- `type` — re-type the node in place (the editor's "Turn into…"): `document`, `artifact`, `table`, `agent`, `skill`, `tool`, or any other engine type. Same gate as create — the artifact/table feature flags and the accepted set (`400` otherwise). The body is kept as-is. Converting to `skill` defaults the trigger from the title; converting away from a runnable type drops its `schedule`, `model` and `construct`.
- `prime` — owner/admin only (`403` otherwise). `true`/`false` set the document-scope flag, `null` clears it back to tag/nest inheritance. An edit that makes the document prime is itself gated, so it lands as a draft awaiting approval.
- `always_include` — owner/admin only (`403` otherwise). `true`/`false` set the document-scope always-include flag, `null` clears it back to `always_include_tags`. An always-include document is prime, so an edit that makes it always-include is gated the same way — and until that version is approved, nothing new is injected.
- `fields` — custom field values to set, merged into the stored ones (keys left out are untouched; `null` clears one; clearing a required field → `400`). Same validation as create. A value change seals a version like any edit; a `fields`-only PATCH that changes nothing seals none.
- `view` — replace a view node's `view:` block (§1.12), validated like create. Valid only on a node that is, or in the same PATCH becomes, `type: "view"` (`400` otherwise). See [View nodes](#view-nodes).

Response: `{ "node": { ... }, "version": 4 }`, plus `table_refs` for a `table` node with a `:ref` column (same shape as create). MCP `context_create` / `context_update` return the same `table_refs` in their structured result and name unresolved refs in the prose.

### DELETE `/nests/:nestId/nodes/:nodeId`
Write permission. Hidden in UI for reviewer/viewer; server still enforces.

A node with a pending review is frozen — `423` — for callers who can't clear that review. Approvers (nest owner, admin, assigned reviewer) go through: they can reject and then delete, so the lock only cost them a round trip. Same rule on `POST /nodes/:nodeId/move`; editing under review is unchanged (still author-only).

Purges everything keyed to the node id — version history, review requests, the approved-version pin, tag index, annotations and their comments, review comments, watchers, schedules, trigger hooks, workflow edges, document-scoped stewards and document grants — and leaves a deletion tombstone for `GET /changes`. Node ids derive from titles, so a later document can land on the same id; it must inherit none of the old one's readers, reviewers or history. Run traces are kept: they record what happened, not what exists. `POST /nests/:nestId/nodes/:nodeId/move` carries that same set to the new id instead of dropping it (folder grants excepted — they cover a path prefix, so a moved doc leaves one share and joins another).

### POST `/nests/:nestId/nodes/pdf`
Upload a PDF as a governed `pdf` document. Multipart: `file` (required), optional `title` (default: the file name), `folder`, `tags` (repeat the field or comma-separate), `nodeId`, `changeNote`. Or the JSON body from [Uploading files](#uploading-files) with the same fields (`tags` as an array or a comma-separated string). Write permission (nest-scope steward editors too, as for `POST /nodes`).

The engine's `context_import_pdf` extracts the text — the node body, one `<!-- page N -->` marker per page — and stores the PDF beside the node as `<id>.pdf`, bound by sha256 in the node's `pdf:` frontmatter block. Governance is exactly a create's: in a governed nest the upload lands as a draft (or publishes when a create by that person would); without stewards it publishes.

- `nodeId` of an existing `pdf` node → the PDF is replaced as a **new version** of that node (same review lock, draft/publish rule and version rows as `PATCH`). The prior binary stays in history. Identical bytes are a no-op. A replace is two engine writes (stage the new PDF, then the same update/publish a text edit makes); if the second fails, the node's previous file and PDF are put back before the error is returned.
- `400` — no `file`, not a PDF (checked by the `%PDF-` header, not the extension), an encrypted/unreadable PDF, or `nodeId` names a node that is not a pdf. `413` — larger than `PDF_MAX_MB` (default 25 MB). Nothing is written on any refusal.
- A PDF with no text layer (a scan) imports with an empty body and `pdf.text_layer: false`; there is no OCR.
- Returns `201` `{ node, version, stewards? }` on create, `200` `{ node, version }` on replace. `node.pdf` is the `pdf:` block (`file`, `sha256`, `bytes`, `pages`, `text_layer`, `extractor`, `extractor_version`, `extracted_at`).

A pdf node's text is read-only: `PATCH` with a `content`/`append` that changes it → `409` (re-upload instead; echoing the stored body back is accepted). A pdf node can't be converted to another type or another type to `pdf` (`400`), can't be moved to another folder yet (`400`), and `POST /nodes` with `type: "pdf"` → `400`. `POST …/revert` re-imports the target version's PDF; `POST …/discard` restores the sealed version's PDF (the response carries a `warning` if that binary can't be restored); `DELETE` removes the binary with the node.

### GET `/nests/:nestId/nodes/:nodeId/pdf`
The PDF binary, gated exactly like `GET /nodes/:nodeId`. A public reader, a view-only member on a draft they cannot edit (or `?approved_only=1`) always gets the **approved** version's bytes — never a draft's — whatever version is asked for; other readers get the current working copy, or `?version=N`. Every response is verified against the sha256 its version records (a mismatch is refused, not served).

Headers: `Content-Type: application/pdf`, `Content-Disposition: inline; filename="<slug>.pdf"` (`?download=1` → `attachment`), `Content-Security-Policy: sandbox`, `X-Content-Type-Options: nosniff`, `Cache-Control: private, no-cache`, and an `ETag` of the sha256 (`If-None-Match` → `304`). `404` when the node has no such version or no approved version (public). An id that is not a pdf node falls through to the node route, so a document whose own id ends in `/pdf` still reads.

### View nodes

A `type: "view"` node (§1.12) is a governed layout over other nodes: its body is an intro, and its `view:` block lists blocks to show. Authored with `view` on [`POST /nodes`](#post-nestsnestidnodes) / `PATCH /nodes/:nodeId` (replaces the block wholesale; `type` and `view` together convert a node), MCP `context_create` / `context_update` (same `view` argument), or a vault file. The web app edits `md`, `list` and `callout` blocks; any other kind shows as a locked row and is kept in place. `GET /nodes/:nodeId` returns the `view` block only to callers who can write the node.

- `GET /nests/:nestId/nodes/:nodeId/view/hosted[?v=N]` — the view page, rendered on the server. `md` (a node's published body), `list` (published nodes matching a selector; `fields` from `id,title,version,status,tags`, default `id,title`), `data` (a table node's rows), `summary` (see below), `callout` and `html` blocks resolve; `table`, `kpi`, `chart` and `metric` show a "not supported yet" placeholder. A `summary` block (`select`, `style` `brief`|`detailed`, `max_nodes`, default 25) is model-written text over the approved version of the documents the selector matches for this viewer, labeled "Generated summary" with its sources as `id@version`. It is cached against that exact set plus style and model, so it costs a model call only when one of those changes; past `max_nodes` it covers the first ones by id and says so. No match, no model key, or a failed call shows "This summary is unavailable." Generating one spends the nest's model key whoever reads the View first, public readers included. A summary is not passed to `html` frames: a `data_from` naming one gets `unsupported_kind`. Over MCP, `context_get` on a view appends each `summary` block of its approved layout to the prose with the same label and sources (not to `structuredContent`), unless the view's `audience` excludes agents. Every block resolves **for the viewer**: a node the viewer cannot read is left out exactly as if it did not exist, a public/org reader sees approved content only, and an `md`, `list` or `data` block whose node is missing, denied or unpublished shows a neutral placeholder; an `md` block says "This content is unavailable." for all three causes. Headers: `Content-Security-Policy: default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; frame-src 'self'; base-uri 'none'; form-action 'none'` (+ `frame-ancestors`, **no** `sandbox` — the page keeps the app origin so its frames load with your session; it runs no script and everything on it is escaped), `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Cache-Control: private, no-store`, and `X-View-Snapshot: <served view version>`. Each `html` block becomes `<iframe sandbox="allow-scripts allow-modals" src="…/view/blocks/<blockId>/hosted">`; an artifact the viewer cannot read gets a placeholder and no frame. Without a session, the page and its frames answer `401` unless the nest is public. A request made with an API key (read-only or read-write) gets the page and its data but never the write bridge.
- `GET /nests/:nestId/nodes/:nodeId/view/hosted?mode=app[&v=N]` — **app mode**: only the view's first resolved `html` block, edge to edge (no title, intro, lists, callouts or data sources). Same access, headers, `?v=` pinning, approval rules and write-back bridge as the page. A view with no `html` block gets the full page. `GET /nests/:nestId/nodes/:nodeId` on a view returns `view_app: { available, default }` to every reader: `available` is whether the layout has an `html` block, `default` whether the node carries the tag `view:app` (the author's "open as the app" default; set it with `tags` over REST or MCP). The block list itself stays writer-only. Over MCP, `context_get` on a view adds an **App** line to the prose. The web app shows Page | App and Full screen on such a view; full screen adds `app=1` to the document URL, so that link opens the app full screen for anyone who can read the view.
- `GET /nests/:nestId/nodes/:nodeId/view/blocks/:blockId/hosted[?v=N]` — one `html` block's frame: the artifact's approved HTML with **one** `<script type="application/json" id="nest-data">` inserted after the doctype and before the artifact's first `<script` (or `</head>`) tag — text that only looks like one inside a comment, an attribute value or a `title`/`textarea`/`style`/`xmp`/`noscript`/`template` element is skipped. `blockId` is the block's `id`, or `_b<index>` for a block without one; anything that is not an `html` block of the served layout → `404`. Headers: CSP `ARTIFACT_SANDBOX_CSP` **without `allow-popups`** (`sandbox allow-scripts allow-modals; default-src 'none'; … connect-src 'none'; …`) followed by `frame-ancestors 'self'` — always `'self'`, whatever `FRAME_ANCESTORS` allows the rest of the app — plus `nosniff`, `no-referrer`, `Cache-Control: private, no-store`, `X-View-Snapshot`. No bridge script is added. A request whose `Sec-Fetch-Dest` header is anything but `iframe` (for example opening the frame URL as a page) is refused `403`; a request **without** the header (older clients, scripts, tests) is served, so the header is defense in depth, not the control: any non-browser client holding the viewer's credentials can fetch a frame directly and read its `nest-data`, which is exactly what the viewer could read (the trust rule below bounds it).
- **`nest-data` shape.** One key per id in the block's `data_from` (a string or an array), in that order, nothing else; `{}` when there is none. Entries: `{ ok: true, kind: "md", text }`, `{ ok: true, kind: "list", items: [{ id, title, … }] }`, `{ ok: true, kind: "data", columns: [...], rows: [{ <column>: "<cell>" }] }`, `{ ok: true, kind: "callout", text, tone }`, or `{ ok: false, kind, error }` with `error` one of `not_found`, `not_published`, `history_error`, `unsupported_kind`, `unsupported_binding`, `feature_disabled` (tables are off on this server), `query_failed`, `too_large`, `withheld`. `truncated: true` appears only when a cap cut the entry. The JSON is escaped (`<` → `\u003c`, U+2028/2029 → `\u2028`/`\u2029`) so it cannot close its element. Read it with `JSON.parse(document.getElementById("nest-data").textContent)`. The frame's CSP closes fetch/XHR and subresource loads, but that does **not** make it leak-proof: script in the frame can still navigate itself or reach other channels a CSP does not govern. So an artifact handed data must be code you trust — the trust rule below is the control, not the sandbox.
- **`nest-viewer` (opt-in: the tag `view:viewer`).** A view whose **served** version carries the tag `view:viewer` hands each of its `html` frames the person viewing, as one more element inserted with `nest-data` (just before it): `<script type="application/json" id="nest-viewer">{"id":"<user id>","email":"<email>","name":"<display name, else the email>"}</script>`, escaped exactly like `nest-data`. Read it with `JSON.parse(document.getElementById("nest-viewer").textContent)` — for example to assign a task to the person using the app (a task's `assignee` is an email). It is only ever the viewer's own identity, never anyone else's; there is no roster. It is present only when data is (the trust rule below passes for the served view and artifact versions) **and** the viewer is a member — a public/org visibility-only reader never gets it. A tag added in a draft counts once that version is approved, as with `write_to`. Without the tag the frame is unchanged. The frame is `Cache-Control: private, no-store`, so one person's frame is never served to another. `/p`, the public docs site, the artifact's own `/hosted` and the editor preview never carry it (they carry no `nest-data` either).
- **Trust rule.** Data reaches a frame only when the served **view** version and the served **artifact** version are both approved; otherwise every entry is `withheld` and the frame still renders (`200`). Then, on **every** nest — governed or not, because "approved" can be an author's own publication (creator-reviews, a prime-only posture, self-approve) — the data is bounded by the viewer **and** every person who wrote a version of the view or the artifact up to the served one, taken from the server's version log (never a frontmatter `author`). A node any of them cannot read is `not_found`; a public/org reader among them limits everything to approved content. Every entry is `withheld` if any of those authors is a system, service (access-key or persona) or named-system account, is unknown to this server, or no longer has access to the nest — or if a sealed version of either chain has no author on record. Operators can withhold all view data with `CN_VIEW_DATA=off` (the frame CSP stays the same).
- **Caps.** At most 50 blocks per view (the rest are not shown; the page says so), 10 `data_from` entries per frame (the rest are `too_large`), 200 list items, 500 rows per `data` block, 256 KiB per entry (trailing rows/items dropped, `md` text cut at a character boundary, `truncated: true`), and 1 MiB per payload (later entries become `too_large`).
- **`?v=N` pins the layout, not the data.** It serves version N's blocks, but every block's content and every frame's data are read **live** at serve time, so the same `?v` can show different numbers tomorrow. A frame also always runs its artifact's current approved version, not the version that was approved when layout N was. The frame URLs on a pinned page carry the same `v`. A public/org reader may pin only an approved version (`404` otherwise); a version that does not exist is `404`; a non-numeric `v` is ignored, as on `/hosted`.
- **Access.** Non-members get `404`; a view the caller cannot read is `404` too, exactly like a missing one; a doc/folder grantee reaches only a view their grant covers (and its blocks only show what the grant covers); a headless access key gets `403 headless_reader`; a non-view node, or a view whose `audience` leaves out `human`, is `404`. A public/org reader's `list` blocks show each node's approved title, status and tags, never the working copy's. Each page serve is recorded once in the activity log against the viewer, and each frame serve records the artifact plus every node resolved into that frame's `nest-data` (the `md`/`data` target, each listed `list` member), with detail `view frame <viewId>#<blockId>`.
- **No data on `/p`.** A published view on [`/p/:slug`](#8c-publish-links--public-hosting-of-a-single-document) renders its approved title and intro and one "Available to nest members" placeholder per block. `/p` never resolves another node, never frames an artifact and never carries `nest-data`. The public docs site (`/d/:key/*`) does the same: a published view page (and its Markdown twin and `llms-full.txt` entry) is the approved intro followed by the note "This page is a live view. Its data is available to nest members." — never its blocks or `view:` frontmatter.
- **Reserved addresses.** A view at `X` owns `X/view` and everything under `X/view/blocks/` (that is where its page and frames are served). Creating, moving or importing any node to one of those ids while a view lives at `X` is refused (`409`; a folder import lists the file under `rejected`/`problems`), and so is creating a view at `X`, converting a node at `X` with `type: "view"`, or moving a view to `X` while any node lives at `X/view` or under `X/view/blocks/` — on REST, MCP, bulk `POST /publish` and held writes alike. A folder move is checked for every node before the first one moves. Ids like `nodes/foo/view` stay ordinary when `nodes/foo` is not a view.
- `?format=raw` of a view node is its stored body (the intro); `/hosted` stays artifact-only (`404` for a view).
- **Write-back (`write_to`).** An `html` block may opt in to changing rows of tables the view shows: `{ "id": "h", "html": { "ref": "nodes/board", "data_from": ["d"], "write_to": ["d"] } }`, each `write_to` entry naming a `data` block bound to a table node. It is a layout field, so it changes only through an approved view version. The engine's view schema (3.5.0+) refuses a `write_to` entry that is not an earlier `data` block.
  - **Contract.** The frame (which still has `connect-src 'none'`) reads its token with `JSON.parse(document.getElementById("nest-write-token").textContent)` and posts `{ type: "nest-write", block: "<data block id>", ops: [...], token, base_version?: <int>, id?: "<≤64 chars>" }` to `window.parent`, with `ops` exactly as [`POST …/rows`](#post-nestsnestidnodesnodeidrows). The view page calls that endpoint **with the viewer's own session** (submitting the draft for review on a governed nest) and posts back to that frame `{ type: "nest-write-result", id?, ok, block, status, state?, version?, review_id?, applied?, unchanged?, error?, current_version? }`. Refusals made before any request carry `status`-less `error`: `not_writable` (the target is not in this block's `write_to`, or the block has none), `bad_token` (missing or wrong frame token), `bad_request`, `too_many_ops` (> 100), `too_large` (body > 64 KiB of UTF-8), `busy` (one write in flight per frame), `rate_limited` (20 per frame per minute), `network_error`.
  - **What the page checks.** It acts only on a message whose `event.source` is the window of one of its own block frames and whose origin is `"null"` (the frames are sandboxed without `allow-same-origin`); the block is identified from the page's own markup, never from the message. The message must also carry that frame's **token**: a random value minted per page serve, put in the frame's URL (`wt=`) next to the artifact version the trust check passed for (`av=`), and echoed into the frame as `<script type="application/json" id="nest-write-token">` only when the frame serves exactly that approved artifact version. A frame's window survives its own navigation, so the token is what ties write power to the document the server served; a page the frame navigates to (another artifact's `/hosted`, say) has no token. The token is never sent to the server. The URL, method, credentials and headers are the page's; only `ops` and `base_version` come from the frame. Who may write is the **viewer's** permission, decided by the endpoint on every request (a reader gets `403` back as `{ ok: false, status: 403 }`).
  - **When the page offers it.** Only when the served view version is approved (never on a `?v=` draft), the artifact has an approved version (the one its frame serves), the viewer is a member (not a public/org reader), and every person who wrote a version of the view or the artifact is a current member with write access and not a system/service account — the same author chain as the data trust rule, raised to write. A block that fails gets no write targets; a page with none is served exactly as without write-back.
  - **Page headers with write-back.** The page then carries one script — the bridge — and its CSP changes only in `script-src '<sha256 of the bridge>'` and an added `connect-src 'self'`; each frame gets `data-cn-block="<blockId>"`, and a write frame's URL gets `wt`/`av`. A frame served without a valid `wt`/`av` pair is unchanged. `/p` and the public docs site never render frames or the bridge, so they have no write path. `CN_VIEW_WRITES=off` (or `CN_VIEW_DATA=off`) removes the bridge everywhere.

### Build an app (view apps)

An **app** is a view whose `html` block shows a page that reads a table's rows and writes them back. Nothing new is stored: it is three ordinary nodes. The same recipe is in the MCP `context_create` / `context_update` descriptions, in Hootie's instructions, and in the "Build an app" document every recipe nest starts with.

1. **Table.** `POST /nodes` with `type: "table"` and a CSV body whose first column is the row key, marked `:key` — for example `"id:key,title,done"` (a header with no rows is fine).
2. **Page.** `POST /nodes` with `type: "artifact"` and the app's HTML as `content`.
3. **View.** `POST /nodes` with `type: "view"`, an intro as `content`, and
   ```json
   { "view": { "blocks": [
     { "id": "d", "data": { "binding": "<table id>" } },
     { "id": "h", "html": { "ref": "<artifact id>", "data_from": ["d"], "write_to": ["d"] } }
   ] } }
   ```
   Optionally tag it `view:app` so it opens as the app, and `view:viewer` so the page gets the signed-in person: `JSON.parse(document.getElementById("nest-viewer").textContent)` → `{ id, email, name }` (see *`nest-viewer`* in [View nodes](#view-nodes)).

A minimal page script:

```html
<ul id="rows"></ul>
<input id="title"><button id="add">Add</button>   <!-- not a <form>: the frame has no allow-forms, so a form never submits -->
<script>
  var data = JSON.parse(document.getElementById("nest-data").textContent);
  var d = data.d || {};
  var tokenEl = document.getElementById("nest-write-token");   // absent → this viewer cannot write here
  var token = tokenEl ? JSON.parse(tokenEl.textContent) : null;
  function show(r) { var li = document.createElement("li"); li.textContent = r.title; document.getElementById("rows").appendChild(li); }
  (d.ok ? d.rows : []).forEach(show);
  if (d.error === "withheld") show({ title: "This view's data is held back: the view or its page needs approval, or was written by someone who can't read this nest." });
  document.getElementById("add").onclick = function () {
    var row = { id: "r" + Date.now(), title: document.getElementById("title").value };
    window.parent.postMessage({ type: "nest-write", block: "d", token: token, id: row.id,
      ops: [{ op: "append", row: row }] }, "*");
  };
  window.addEventListener("message", function (e) {
    var m = e.data;
    if (m && m.type === "nest-write-result" && m.ok) show({ title: m.state === "pending_review" ? "Sent for review" : "Saved" });
  });
</script>
```

**Contract as built.**
- **Table rows: read and write.** A `data` block bound to a table gives `{ ok, kind: "data", columns, rows: [{ <column>: "<cell>" }] }` (at most 500 rows). `write_to` naming that block lets the page send `append`, `update` and `delete` ops ([`POST …/rows`](#post-nestsnestidnodesnodeidrows)) through the view page's bridge, as the viewer, with the viewer's permission. On a nest with review on, the write is a draft submitted for review (`state: "pending_review"`).
- **Tasks: read and write (Tracker 0).** A `data` block with `select` instead of `binding` — `{ "data": { "select": "type:task + #tracker", "fields"?: [...], "limit"?: 1-500, "board"?: "<board id>" } }` — gives `{ ok, kind: "data", source: "tasks", columns, rows, field_defs, priorities, stages, assignees, viewer: { can_write }, board?, truncated? }`, rows read as the viewer and the view's authors. A row has `id` plus the block's fields (default: every task field but `body`; `columns`, `rank_key` and `rank` need a board). With `write_to`, the page may send one op per `nest-write`, inside a click (a user gesture): `create {set}` (needs `set.title` and `set.body`; `set.folder` places it), `update {task, set}` (with `base_version`), `move {task, stage}` or `move {task, rank: {key, order}}` (with `base_version`), and `comment {task, body}`; `{type: "nest-open", token, node}` opens a row's page (in the top window, or the app page's own window when the top is another site). The bridge calls the same routes a person does (`POST /nodes`, `PATCH /nodes/:id` with `base_version`, `stage` and `submit_review`, `POST …/annotations` (a new comment thread, where the task page and `context_comments` read it, with `client.via_view`), `POST /boards/:id/rank` with `task` and `base_version`), each with `X-CN-Via-View`, which the server re-checks (403 `view_write_refused` with a `reason`, 429 `rate_limited` past 60 a minute); a result carries `row`, the task as the frame sees it. A stage move and a rank move are two requests: there is no rollback if the second is refused.
- **`list` and `md` blocks: read only.** A `list` block gives each matching node's `id, title, version, status, tags`, and for a task the task fields it names (`excerpt, stage, assignee, due, priority, parent, ticket, fields, updated_at`). An `md` block gives one node's published body. Neither has a write path.
- **Approval.** Data and the write token reach the page only when the served view version and the artifact are approved and every author of both is a current member with write access (see the trust rule and *Write-back* in [View nodes](#view-nodes)). A draft view, or one an author of which can't read this nest, shows `withheld` entries and no token; have the page say so, e.g. "This view's data is held back: the view or its page needs approval, or was written by someone who can't read this nest." (it shows no rows). When the trust rule withholds writes from an approved view (an author of the view or page can't write in this nest, or the page has no approved version), every `nest-write` is answered at once with `{ type: "nest-write-result", ok: false, error: "read_only", message }`: show `message` to the person, as it is. It names no one and says what will make the app save again. A `nest-open` still opens one of the rows the frame was shown (opening is reading; the row's page checks access), with no token; a frame whose data was withheld was shown no rows, so it opens none. A row a frame wasn't shown gets `{ ok: false, error: "not_openable", message }`. Under `CN_VIEW_DATA=off` or `CN_VIEW_WRITES=off` nothing answers.
- **No network, no forms.** The frame has `connect-src 'none'` and no outside resources: inline the script and the styles. Its sandbox has no `allow-forms`, so a `<form>` never submits: use a button (and the Enter key) instead.

### POST `/nests/:nestId/nodes/office`
Upload a PowerPoint (`.pptx`), Word (`.docx`) or Excel (`.xlsx`) file as a governed markdown `document`. Multipart: `file` (required), optional `title` (default: the file name without its extension), `folder`, `tags` (repeat the field or comma-separate). Or the JSON body from [Uploading files](#uploading-files) with the same fields. Write permission (nest-scope steward editors too, as for `POST /nodes`).

The text is extracted into the document body:
- **pptx** — one `## Slide N: <title>` section per slide, in presentation order, with the slide's text (body placeholders as bullets, text boxes as paragraphs, tables as markdown tables) and a `### Speaker notes` subsection when the slide has notes. Hidden slides are included and marked `(hidden)`.
- **docx** — headings (`Title`, `Heading 1…6` or an outline level) as `#` headings, paragraphs, bulleted and numbered lists, and tables as markdown tables. Deleted tracked changes and field codes are left out.
- **xlsx** — one `## Sheet: <name>` section per worksheet, in workbook order, holding a markdown table whose first non-empty row is the header. Shared and inline strings, numbers, booleans and errors as shown in the cell; formulas show their last calculated value; numbers in a date format become `YYYY-MM-DD` (or `YYYY-MM-DD HH:MM`), honouring the 1904 date system. Empty rows are skipped. Each sheet shows at most 500 rows and 50 columns, with a `_Truncated: …_` note naming what was cut. Chart sheets, charts and pivot tables are left out.

The body starts with a line naming the source file and linking the original (`[Download the original](/nests/:nestId/originals/<uuid>.pptx)`). The original is stored once, under a server-minted name, and bound to the document as `metadata.original` — returned on the node as `original: { file, filename, kind, bytes, sha256, body_sha256 }`. Governance is exactly a create's: in a governed nest the upload lands as a draft (or publishes when a create by that person would); without stewards it publishes. The result is an ordinary document — editable, movable, versioned.

**Re-upload as a new version.** Send `nodeId` (an id an earlier Office upload created) and the file becomes that document's next version instead of a new document: new body, new `original`, through the same path as an edit (permission, review lock, and a draft in a governed nest), with `changeNote` defaulting to `Replaced the PowerPoint file` (Word / Excel). The file must be the same kind as the one the document came from (`400` otherwise, and for a document that didn't come from an upload). Earlier originals are kept in `metadata.previous_originals`, so each version's file stays downloadable. When the body was edited by hand since the last upload, the response carries `warnings: ["Edits made to the document since the last upload were replaced. …"]` — the edits remain in version history. Answers `200` `{ node, version, stewards?, warnings? }`. MCP `context_upload` takes the same as `node_id`.

- `400` — no `file`; not `.pptx`/`.docx`/`.xlsx` (legacy `.ppt`/`.doc`/`.xls` and macro-enabled `.pptm`/`.docm`/`.xlsm` included); not a zip package (checked by bytes, not the name); the package doesn't match the extension; malformed XML; an XML part with a DTD (entities are never expanded); more than 10,000 zip entries; or more than 32 MB of XML once unzipped or more than 500,000 XML elements (a very large sheet is refused, not truncated; only the text-bearing parts are ever unzipped, and that cap is enforced while inflating). `413` — larger than `OFFICE_MAX_MB` (default 25 MB). Nothing is written on any refusal.
- Returns `201` `{ node, version, stewards? }`.

### GET `/nests/:nestId/originals/:file`
The original file behind an Office document. Read permission, and the caller must be able to read the document that binds it (the same gate as `GET /nodes/:nodeId`, so a public reader needs an approved version). A document names its current file and, after re-uploads, its earlier ones; a public reader gets only the file the approved version names — never a draft re-upload's. Only server-minted `<uuid>.pptx` / `<uuid>.docx` / `<uuid>.xlsx` names are accepted; a name that isn't bound to a document the caller can read is a `404`. The bytes are verified against the recorded sha256 before they are served.

Headers: the Office `Content-Type`, `Content-Disposition: attachment` (always — never inline), `Content-Security-Policy: sandbox`, `X-Content-Type-Options: nosniff`, `Cache-Control: private, no-cache`, and an `ETag` of the sha256 (`If-None-Match` → `304`). The link survives a move of the document, since it names the file, not the node.

### POST `/nests/:nestId/assets`
Upload of an image or video referenced from documents: multipart (field `file`), or the JSON body described in [Uploading files](#uploading-files). Write permission.

Supported types and per-type size caps:

| Type | Extensions | Max size |
|------|-----------|----------|
| Image | `png`, `jpg`/`jpeg`, `gif`, `webp` | 10 MB |
| Video | `mp4`, `webm` | 30 MB (`VIDEO_MAX_MB`) |

SVG is deliberately not accepted (stored-XSS surface). An unsupported type or a file over its cap is a `400` that names the allowed types and caps. Returns `201` with `{ file, url, markdown }` — `markdown` is a ready-to-paste reference: `![alt](url)` for images, the bare asset URL for video (the read view renders same-origin asset video URLs as a player).

### GET `/nests/:nestId/assets/:file`
Serves the asset bytes with the correct content-type and immutable caching. Read permission. Only server-minted `<uuid>.<ext>` names are accepted.

### Watchers — GET/POST/DELETE `/nests/:nestId/nodes/:nodeId/watchers`
"Tag a person to this node." Watchers of a document are notified when it changes or lands for review; watchers of an agent hear when its output does. `POST` body `{ email }` (write); `DELETE …/watchers?email=` (write). All three return `{ "watchers": [ … ] }`. Watchers follow a `move` and are purged by a `DELETE` of the node. The list is addresses, so `GET` serves it to people on the nest who can read the node: a node the caller can't read answers `{ "watchers": [] }` (as a node with no watchers does), and so does every node for a caller who reaches the nest only through its visibility (`org` or `public`).

### Relations — GET/POST `/nests/:nestId/nodes/:nodeId/relations`, DELETE `…/relations/:relationId`
Task relations: `blocks`, `blocked_by`, `relates_to`, `duplicates`, `duplicated_by`, read from the node's side. **Not behind `FEATURE_WORKFLOW_PLANE`** — relations are core task UX. They are stored as rows in the workflow plane's `edges` table under three reserved edge types (`task:blocks`, `task:relates-to`, `task:duplicates`, created lazily per nest, never flow types). `blocked_by` / `duplicated_by` are the inverse *view* of the stored `blocks` / `duplicates` edge, not a second row; `relates_to` is symmetric and stored once.

- `GET` (read) → `{ node_id, relations: [{ id, type, node: { id, title, type, done, stage }, created_by, created_at }], hidden: { <type>: n }, hidden_count, open_blockers, blocked }`. `stage` is the value of the related node's stage tag (`in-review` for `#stage:in-review`; the stage group is the namespace of the nest's default stage tag), or `null`. A related document the caller can't read is never named — it is counted in `hidden`. `open_blockers` counts `blocks` edges from documents that are not done (no `completed_at` and none of the nest's `done_tags`), readable or not.
- `POST` (write) body `{ type, node }` → `201 { relation, relations }`. `400` for a self-relation, an unknown type, or a cross-nest target (`contextnest://…` — edges carry one `nest_id`); `404` when either end doesn't exist in this nest or the caller can't read it; `409` for a duplicate (either direction for `relates_to`) or a `blocks` relation that would close a loop.
- `DELETE` (write) → the fresh `GET` shape. `404` unless the relation touches `:nodeId`.

The `GET` shape also carries `discussed_in` — the conversation threads that touched the node (team chat C6; see *Memory snowball* below). Node listings (`GET /nodes`, `GET /nodes/:nodeId`) and My Work's `assigned` rows carry `open_blockers` when it is non-zero — the board's **Blocked** badge. Relations follow a `move` and are purged by a `DELETE`, like every node-keyed edge. The reserved `task:*` types are hidden from the edge-type registry and refused by the generic `/edges` create/retype paths and their `workflow_*` MCP mirrors.

---

## Uploading files

Three routes take files, by what the file becomes. One allowlist and one set of caps covers all of them and the MCP `context_upload` tool:

| File | Extensions | Max size | Route | Becomes |
|---|---|---|---|---|
| Image | `png`, `jpg`/`jpeg`, `gif`, `webp` | 10 MB | `POST /nests/:id/assets` | an asset; reference it with the returned `markdown` |
| Video | `mp4`, `webm` | 30 MB (`VIDEO_MAX_MB`) | `POST /nests/:id/assets` | an asset; the returned `markdown` is its URL on its own line |
| PDF | `pdf` (judged by its `%PDF-` bytes on the PDF route) | 25 MB (`PDF_MAX_MB`) | `POST /nests/:id/nodes/pdf` | a governed `pdf` document with its text extracted |
| PowerPoint / Word / Excel | `pptx`, `docx`, `xlsx` | 25 MB (`OFFICE_MAX_MB`) | `POST /nests/:id/nodes/office` | a governed markdown document, original kept as a download |

SVG, HTML, executables, legacy `.ppt`/`.doc` and everything else are refused with a `400` listing the types above. Document uploads are governed exactly like `POST /nodes` (a draft in a governed nest).

**Multipart or JSON.** Each route takes multipart (field `file`, plus the route's other fields) or, with `Content-Type: application/json`, a body naming the bytes so a script never has to build multipart:

```json
{ "filename": "q3-deck.pptx", "content_base64": "UEsDBBQABgAIAAAAIQ…", "title": "Q3 deck", "folder": "decks", "tags": ["q3"] }
```
```json
{ "url": "https://files.example.com/q3-deck.pptx", "folder": "decks" }
```

- Send exactly one of `content_base64` or `url`. `filename` is required with `content_base64` — its extension decides the type — and defaults to the URL's file name with `url`. A `data:…;base64,` prefix and line breaks in the base64 are accepted.
- `content_base64` is refused on its decoded size before it is decoded. It travels inside the request, so the route's request ceiling (its file cap plus 1 MB) applies to the base64 text, which is a third larger than the file: base64 reaches about three quarters of the cap — use `url` or multipart for files near it.
- `url` is fetched by the server: `https://` only, no credentials in the URL, and the host's addresses are checked when the connection is opened — loopback, private (RFC 1918, CGNAT, IPv6 ULA), link-local and cloud-metadata addresses are refused, including a public name that resolves to one, with no second lookup to rebind. Redirects are not followed (`400` — pass the final URL). The download is refused when its `Content-Length` is over the cap and torn down when the body passes it, before anything is buffered; it times out after 120 seconds. Not routed through `HTTPS_PROXY`, so the address check can't be bypassed by the proxy's resolver.
- On a nest that holds agent writes (`require_push_confirmation`), a **document** upload from an API key is refused with `403` — a pending push carries markdown, not a file — unless the key is always-allowed. Session-cookie uploads from the web app and asset uploads are not affected.

**MCP: `context_upload`.** `{ filename?, content_base64? | url?, title?, folder?, tags?, as? }`, write tier (the same create check as `context_create`; a read-only key or a viewer gets `UNAUTHORIZED_ACTION`). Routed by extension through the same service as the routes above: an image or video comes back as `{ kind, file, url, markdown }`; a PDF or Office file creates the governed document and comes back as `{ kind, id, title, type, version, status, markdown: "[[Title]]", original? }`. `as: "asset" | "document"` is an optional check that refuses a file of the other kind. Like `context_create`, a title already used anywhere in the nest is refused, and on a nest that holds agent writes a document upload is refused (assets still upload). The base64 rides in the MCP request, which is capped at `MAX_BODY_BYTES` (default 10 MB, about 7.5 MB of file) — use `url` for anything bigger. Also on the server-level `/mcp` endpoint (with `nest`).

---

## 5. Stewardship

### GET `/nests/:nestId/stewards`
```json
{ "stewards": [{
  "id": "...",
  "userEmail": "rev@x.com",
  "userId": "...",
  "scope": "document" | "tag" | "nest",
  "nodePattern": "nodes/foo" | "<nestId>" | null,
  "tagName": "api" | null,
  "role": "editor" | "reviewer" | "viewer"
}] }
```

### POST `/nests/:nestId/stewards`
**Two shapes accepted.**

**Legacy single-user (what the UI sends):**
```json
{
  "scope": "document",
  "email": "rev@x.com",
  "role": "reviewer",
  "nodePattern": "nodes/foo"
}
```

Field selection by scope:
| scope | required field | meaning |
|---|---|---|
| `document` | `nodePattern` | exact node id |
| `tag` | `tagName` | bare tag, no `#` |
| `nest` | — | covers every node in the nest |

**Multi-user shape:**
```json
{
  "scope": "tag",
  "tagName": "api",
  "users": [
    { "email": "r1@x.com", "role": "reviewer" },
    { "email": "r2@x.com", "role": "editor" }
  ]
}
```
For document scope use `documentId`; for nest no target. Sending `scope: "folder"` returns **400** — folder scope was removed.

**Side effects on POST:**
1. Auto-flips `nests.stewardship_enabled = 1` on the nest.
2. Auto-creates `users` row with `is_invited = 1` if email unknown.
3. Auto-inserts `nest_collaborators`: `editor → write`, `reviewer | viewer → read`.
4. Idempotent — duplicate `(nest, scope, target, email)` returns the existing row.

Response (201): `{ "stewards": [...] }` (multi) or `{ "steward": {...} }` (legacy single).

### DELETE `/nests/:nestId/stewards/:stewardId`
Soft-removes (`is_active = 0`).

### POST `/nests/:nestId/stewards/sync`
Re-imports stewards from `<nest>/.context/stewards.yaml` if present. Response: `{ "synced": N }`. Every editor, reviewer or admin entry that gives someone a new seat goes through the billing confirm (`409 billing_confirm`) and the plan limit (`402 plan_limit`) before anything changes; a refused sync leaves the stewards as they were. Re-syncing the same roles and adding viewers never asks.

### GET `/nests/:nestId/nodes/:nodeId/stewards`
Resolved stewards for one node (priority `document(1) > tag(2) > nest(3)`).
```json
{
  "nodeId": "nodes/foo",
  "stewards": [{
    "email": "rev@x.com",
    "role": "reviewer",
    "scope": "document",
    "source": "document: nodes/foo",
    "priority": 1
  }],
  "fallbackToOwner": false,
  "ownerEmail": null
}
```

### GET `/nests/:nestId/nodes/:nodeId/can-access`
`{ "allowed": true, "reason": "...", "role": "reviewer" | null }`

### GET `/nests/:nestId/nodes/:nodeId/can-approve`
Same shape. Allowed iff the caller has a matched steward row with `role: reviewer` covering this node.

### GET `/nests/:nestId/nodes/:nodeId/can-edit`
Same shape. Reflects nest collaborator permission OR steward `editor` role.

### GET `/nests/:nestId/nodes/:nodeId/approvers`
Who besides the caller could approve the caller's submission of this document — each person on the nest run through the same check as `can-approve`, with the caller as the submitter. So the caller never appears, and the owner appears whenever the caller is not the owner (`allow_self_approve` only governs the owner approving their own submission). An empty list means nobody else can approve. Same roster gate as `/mentionable`: callers who reach the nest only through its visibility get `403`; a document the caller can't read is `404`. At most 200 people are checked; `truncated: true` says the roster was larger, so an empty list then doesn't mean nobody can approve.

```json
{ "approvers": [{ "email": "rex@acme.com", "name": "Rex" }], "truncated": false }
```

---

## 6. Review workflow

### POST `/nests/:nestId/nodes/:nodeId/submit-review`
```json
{ "note": "ready for review", "priority": "low" | "normal" | "high" | "urgent" }
```
Sets node status → `pending_review`. UI locks editing. Submitting is an edit-level action, asked before anything is written and the same over MCP (`context_submit_review`): the caller can edit the document, or is one of its reviewers, or is an org contributor sending their **own** draft. Anyone else, a viewer included, is `403` and nothing changes. A document the caller can't read answers `400` like one that doesn't exist. A document moved or deleted while the submit waited for another write answers `404`, and no review is opened.

### POST `/nests/:nestId/nodes/:nodeId/approve`
```json
{ "note": "lgtm", "override": false, "baseVersion": 4 }
```
- **`baseVersion` (the version the reviewer was shown).** Approve publishes the document's *current* version, and an author may revise a pending submission, so the current version can be newer than the one the reviewer read. Send the version you were shown (`version` of the node read or of the review-queue row). If the document has moved on, nothing is published, the review stays pending and the answer is **`409`** `{ "error": "This document changed since you opened it (you were shown v4, it is now v5). Read the new changes, then approve.", "code": "version_changed", "current_version": 5 }`. Read the document again and approve with the new version. The check runs under the document's write lock and after the permission checks, so a caller who may not approve gets the `403` and learns nothing about versions. A non-integer → `400`. **Without `baseVersion`** the current version is approved, as before; `review.version` in the response is the version that was approved. The app always sends it (review pane, Review tab, Stream card, editor). `approve-with-edits` and `PATCH` use the same name for the same thing.
- MCP `context_approve` takes `base_version` with the same check (`Cannot approve: This document changed since you opened it …`). Without it the current version is approved and the answer names it (`Approved "<title>" v5`), so an agent can compare it with what it read; an agent that read a version should pass it.
- Server checks caller has a steward row covering this node with `role = 'reviewer'`. **403 `Insufficient permissions`** otherwise.
- Nest middleware allows `read`-perm collaborators through this path; per-row stewardship enforces real authorization.
- `override: true` only honored for the super-admin license owner.
- A document the caller can't read (and whose open review they neither submitted nor may decide) answers exactly like one with no review waiting (`403`, `code: "NOT_IN_REVIEW"`), on `approve`, `reject`, `approve-with-edits` (`409`) and `cancel-review` (`{ "review": null }`); MCP `context_approve` / `context_reject` answer `Node not found`.
- The file's `status` follows the review: a send-back or a withdraw takes a file that says `pending_review` back to `draft`, and an author who saves the document with `status: rejected` withdraws its open review.

Response: `{ "review": { "id": "...", "status": "approved", ... } }`.

A document has one pending review at a time (`submit-review` refuses a second). If two exist anyway (two server instances racing, or rows from an older build), a decision — approve, bulk approve, reject, `cancel-review` — resolves the newest and closes every other pending request of that document as `cancelled`, `resolved_by: "system:superseded"`, with a `resolution_note` naming the request that was decided, so none is left in the queue.

### POST `/nests/:nestId/nodes/:nodeId/approve-with-edits`
```json
{ "content": "fixed text", "title": "…", "tags": ["…"], "changeNote": "…", "note": "Approved with reviewer edits", "baseVersion": 3 }
```
Edit someone else's pending submission and approve it in one step. Every field is optional; `note` (default "Approved with reviewer edits") goes to the author with the approval notification. `baseVersion` is the version the reviewer opened — same contract as PATCH's `X-Base-Version`, so a newer edit by the author is refused (**409**) rather than overwritten. A malformed body is **400**.
- The caller needs **both** edit rights (`can-edit`) and approve rights (`can-approve`, with the author as submitter). **403** otherwise, and **403** on your own submission (save your edits instead).
- **403** on a prime document, or when `tags` would make it prime.
- **409** when the document has no pending review.
- The edit is a new version authored by the caller, the open review moves onto it and its submitter stays the author; then the normal approve runs (publish, notifications).

Response: same as `/approve`.

### POST `/nests/:nestId/nodes/:nodeId/reject`
```json
{ "note": "needs change X", "kind": "changes" }
```
`note` required. Same permission gating as approve (`role = 'reviewer'`). `kind` is `"changes"` (the default: sent back, a revision is expected) or `"reject"` (declined for good); anything else → `400`. Both leave the review `rejected`; the kind is recorded on the review request, shown in the version history as `resolutionKind`, and named in the notification ("sent back for changes" or "rejected").

### POST `/nests/:nestId/nodes/:nodeId/cancel-review`
Cancels the pending review. Returns node to `draft`.

Allowed for the person who submitted it (withdrawing your own submission) and for anyone with approve rights on the node. Anyone else gets 403 — read access to the nest alone is not enough.

### GET `/nests/:nestId/stream`
The nest's Stream (One nest shape): drafts in review and edits made outside the app, with whether the caller may decide each, the latest decisions on both, and the nest's recent document changes. One list for what the nest's Activity, Review queue and External edits tabs used to show.

Query: `?filter=` one of `needs` (only what the caller may decide, and no activity), `everything` (default), `documents`, `apps` (apps and tables: types `artifact`, `app`, `table`, `board`, `view`, `dashboard`, `workflow`), `agents`, `outside` (edits made outside the app, decided or not, and no activity) or `people`; anything else is `400`. `?count=1` answers `{ "needs_decision": n }` alone (the Stream badge). The filter is applied before a page is cut.

Paging, two lists: `?pending_limit=` (default 50, at most 100) and `?pending_offset=` page `pending` (`pending_total` is how many there are under the filter); `?limit=` (default 30, at most 100) and `?offset=` page `activity`, and the next page starts at the answer's `activity_next_offset` (`null` at the end; it is not `offset + activity.length`, because changes already shown as a pending or decided item are skipped). A limit of `0` asks for none of that list. A value that is not a whole number in range is `400`.

Licensed like `GET /review-queue` and `GET /feed`: `503` when the license is not valid and writes are not allowed.

```json
{
  "filter": "needs",
  "needs_decision": 2,
  "pending_total": 2,
  "pending_offset": 0,
  "activity_next_offset": null,
  "pending": [
    { "id": "review:<request id>", "kind": "review", "document_id": "nodes/deals/juniper-health-account-notes", "title": "Juniper Health account notes",
      "type": "document", "at": "…", "by": "dana@fernhill.test", "by_name": "Dana", "by_agent": false, "note": "From #deals", "source": null,
      "version": 1, "suggestion_id": null, "changes": [{ "op": "+", "text": "CFO needs pricing by Thursday." }], "more_changes": 0,
      "can_decide": true, "decided": null },
    { "id": "edit:<suggestion id>", "kind": "external_edit", "document_id": "nodes/sops/customer-onboarding", "source": "out-of-band-edit",
      "suggestion_id": "<suggestion id>", "changes": [{ "op": "-", "text": "…" }, { "op": "+", "text": "…" }], "can_decide": true, "decided": null, "…": "…" }
  ],
  "decided": [ { "kind": "review", "…": "…", "decided": { "status": "approved", "by": "priya@fernhill.test", "by_name": "Priya", "at": "…", "note": null } } ],
  "activity": [ { "id": "…", "document_id": "…", "title": "…", "type": "document", "kind": "updated", "status": "published", "version": 3, "at": "…", "by": "…", "by_name": "…", "by_agent": false, "summary": "…" } ]
}
```

- `changes` — the first 6 changed lines of a pending item (a review against the approved version, an outside edit from its patch); `more_changes` counts the rest. Blank lines are left out.
- `can_decide` — the verdict the decide routes enforce: `POST …/approve` / `…/reject` for a review, `POST …/external-edits/:suggestionId/approve` / `…/reject` for an outside edit. Decide through those; this route changes nothing.
- `needs_decision` counts pending items with `can_decide`, nothing else. It is the one answer to "what waits on this person in this nest": the Stream badge, the `needs` filter, the Home rail (`GET /me/work?sections=decisions`) and MCP read the same function. Reviews are counted over the newest 200 pending requests (the window `context_review_queue` uses); past that the count is a floor.
- A pending item is also a deletion request (`"kind": "deletion"`, `id` `deletion:<request id>`) or an access request (`"kind": "access"`, `id` `access:<request id>`, `level`), each with `request_id` and `target_type` (`document_id` is then the target: a document id, a folder path or the nest id). They are listed only for someone who decides them (deletion: the nest's owner and admins; access: whoever `POST …/access-requests/:id/approve` lets through), so `can_decide` is always true on them; resolve one with `POST …/deletion-requests/:id/delete` | `decline` or `POST …/access-requests/:id/approve` | `deny`.
- Every item names a document, and only documents the caller can read are listed, so nothing about an unreadable document reaches a list or a count. A caller who reads the nest only through its visibility gets their own review requests and no outside edits, as on `GET /review-queue` and `GET /external-edits`.
- `activity` is the nest's document stream (what `GET /me/stream` serves, for this nest), on whether or not `EXPERIMENTAL_DOC_STREAM` is set; versions already shown as a review are not repeated. Documents only: a direct message, a group conversation or a channel is a node but never an activity item, for anyone.

MCP twins: `context_nest_stream` (`filter`, `limit`, `offset`, `pending_limit`, `pending_offset`), and `context_external_edit_decide` (`id`, `suggestion_id`, `decision`: `accept` | `reject`, `reason` required to reject) for the outside edits; drafts are decided with `context_approve` / `context_reject`.

### GET `/nests/:nestId/external-edits`
Query: `?refresh=true` to rescan the disk first; `?count=1` to get the total only. The rescan stages what it finds, so it runs only for a caller with write access (the tier `POST /nests/:nestId/external-edits/scan` takes); for anyone else the flag is ignored and the list is served as it stands.

Pending external (on-disk) edits awaiting approval, newest first. The list is computed by scanning every document's suggestions, so `?count=1` saves bytes (`{ "total": n }`), not server time — the UI uses it for the tab badge.

A pending external edit is text nobody approved, so it is served only for documents the caller can read, and never to a caller who reaches the nest only through its visibility (`org` or `public`) — they read approved versions. Such a caller gets `{ "entries": [], "total": 0 }` here, `{ "pending": null }` from `GET /nests/:nestId/nodes/:nodeId/external-edits`, and `404` from `GET …/external-edits/:suggestionId` (the read that carries the edit's `patch`), the same answers as when nothing is pending.
```json
{ "entries": [{ "suggestion_id": "...", "document_id": "nodes/foo", "source": "out-of-band-edit", "detected_at": "...", "actor": "..." }], "total": 1 }
```

### GET `/nests/:nestId/review-queue`
Query: `?status=pending&limit=50&offset=0&node=<node id>`

`node` (optional) narrows the answer to that one document's requests, with the same access rules and `canReview` annotation; an empty `node=` is no filter. A caller who reaches the nest only through its visibility still gets only their own requests, so naming someone else's document returns nothing. The My Work review pane reads the change it shows this way: a page in priority order may not hold it once more than 50 are pending.

Returns ALL reviews for the nest (server does not gate by reviewer scope) — except to a caller who reaches the nest only through its visibility (`org` or `public`, an org contributor included): they get their **own** requests only, since a request names an unapproved draft. Each row carries `requestedByOrgContributor: true` when the requester reaches the nest only as an org contributor — the UI labels it "org contributor (not a collaborator)".
```json
{
  "requests": [{
    "id": "...",
    "nodeId": "nodes/foo",
    "version": 3,
    "requestedBy": "author@x.com",
    "requestedAt": "...",
    "status": "pending",
    "priority": "normal",
    "requestNote": "...",
    "runId": "run_…"
  }],
  "total": 1
}
```
`runId` is present only when an agent run filed the request (see Metacognition agents).

**UI filtering** (recent change) — the React layer hides:
- Items the caller submitted (separation of duties).
- Items outside the caller's steward scope. **No admin/owner bypass.**

So Postman will see more rows than the UI; that's expected.

### POST `/nests/:nestId/review-queue/bulk`
Body: `{ "nodeIds": ["nodes/a", "nodes/b"], "action": "approve" | "reject", "note": "...", "baseVersions": { "nodes/a": 4, "nodes/b": 2 } }`

`baseVersions` (approve only, optional): the version of each document the reviewer's list showed. A document whose current version differs fails on its own (`ok: false`, `error: "This document changed since you opened it …"`) and stays pending; the others are approved. A document left out of the map is approved at its current version. Same rule as `baseVersion` on the per-document route.

One decision applied to several pending documents. Each item runs through the same `approve` / `reject` as the per-document routes, so permission resolution, state validation, history and notifications are identical — this is a wrapper, not a second governance path. A rejection still requires `note`, and there is no override: forcing past a refusal stays a per-document decision.

Partial success is the normal outcome, so the call returns `200` with a per-item report rather than failing the batch:

```json
{
  "action": "approve",
  "succeeded": 2,
  "failed": 1,
  "results": [
    { "nodeId": "nodes/a", "ok": true },
    { "nodeId": "nodes/b", "ok": true },
    { "nodeId": "nodes/c", "ok": false, "error": "Approvals go to assigned reviewers…" }
  ]
}
```

Duplicate ids collapse. Up to **50** ids per call; an empty or oversized selection is refused up front (`400`) rather than silently truncated.

### GET `/nests/:nestId/nodes/:nodeId/reviews`
Full review history for a node. Each review carries `escalationLevel` — the last review-SLA rung it was escalated to (`0` none, `1` tag reviewers, `2` nest reviewers, `3` nest owner) — and `escalatedAt` once it has escalated. A resubmission is a new review and starts back at `0`.

### POST `/nests/:nestId/nodes/:nodeId/request-deletion`
Body: `{ "reason": "superseded by the new runbook" }` (required).

**Editor permission.** Asking for a deletion is an editor's act: a viewer of any kind — a `read` collaborator, a viewer steward, someone holding a `read` share grant — gets `403`. What counts as an editor is the same three paths that let someone change the document: nest-wide `write`, an editor steward row covering it, or a `write` share grant on it. Deleting outright stays higher still (owner/admin, or the document's own author), so an editor who spots dead content flags it rather than removing it. `404` comes first for a node the caller can't read or that doesn't exist, so the gate is never an existence oracle.

A flagged node is **not** locked or under review; it stays editable and never appears in the review queue. One pending flag per node (`409` on a second). Returns `201 { request }`.

`GET /nests/:nestId/nodes/:nodeId` carries `deletionRequest` — the node's latest flag (`{ status, requestedBy, reason, resolvedBy?, resolutionNote?, resolvedAt? }`) or `null`. `pending` lets a client badge the document and drop its request affordance rather than discovering the `409`; `declined` carries the resolver's note, which is how the person who asked learns the verdict.

### POST `/nests/:nestId/request-deletion`
Body: `{ "targetType": "folder" | "nest" | "nest_archive", "target": "api/limits", "reason": "..." }` (`target` ignored for both nest targets).

`nest_archive` asks for the nest to be **archived** rather than destroyed — same table, same queue, same reviewers and the same decline/withdraw paths as any other request; only what honouring it does differs. The two nest targets are independent pending rows, so one of each can be open at once.

Editor permission, same as the per-document route — with one difference: a steward editor needs **nest** scope here, since a row scoped to one document is no mandate over a folder or the whole nest. A folder target is normalized (`/nodes/api/limits/` → `api/limits`) so two people flagging the same folder collide on one pending request rather than raising two; `404` if no documents live under it. One pending flag per (nest, target type, target).

### POST `/nests/:nestId/delete-folder`
Body: `{ "folder": "api/limits" }`. **Owner/admin only** — a folder delete is many document deletes at once, so it sits at the nest-management tier, not `write`. Deletes every document under the prefix (sub-folders included) through the normal per-node path, so each gets its review-lock check, row purge and tombstone. Returns `{ deleted, nodeIds }`. Non-admins use the request flow above.

Folders are not stored objects — they exist only as segments of the node ids beneath them, so deleting a folder *is* deleting its documents.

### POST `/nests/:nestId/folders/move`
Body: `{ "folder": "projects/acme", "to": "archive/acme" }`. Renames or moves a folder — a rename is a move to a path with the same parent. **Owner/admin only.** Every document under it (sub-folders and empty folders included) goes through `moveNode`, so ids change but version history, review state and links follow, a document under open review blocks the move, and the nest's structure rules are enforced (a required folder can't be moved; the new path must be one the rules allow). `409` if `to` already exists; `400` if `to` is inside `folder`. Returns `{ folder, moved: [{ id, previousId }] }`. Over MCP: `context_move` with `from_folder` (the current path) and `folder` (the new path).

### GET `/nests/:nestId/deletion-requests`
Query: `?status=pending|declined|all` (defaults to `pending`). `all` returns both states newest-first — one call for a client that shows the queue and badges declined nodes.

Only requests about what the caller can read: a request names its target and carries who asked and why. A document's request is listed for callers who can read that document; a folder's or the nest's own is listed for callers who read the whole nest (not for one who reaches it only through its visibility). `total` counts what is listed. MCP `context_deletion_queue` follows the same rule.

```json
{
  "requests": [{
    "id": "...",
    "nodeId": "nodes/foo",
    "title": "Foo",
    "requestedBy": "reader@x.com",
    "reason": "superseded",
    "status": "pending",
    "createdAt": "..."
  }],
  "total": 1
}
```

### POST `/nests/:nestId/deletion-requests/:id/delete`
Honours the request — write permission, the same tier `DELETE /nodes/:nodeId` requires (including its `423` review lock). Branches on the request's `targetType`: a document goes through `deleteNode`, a folder through the bulk delete above, a nest through `deleteNest`, and `nest_archive` through `archiveNest` (nothing is deleted; the nest can be restored).

Both **nest** targets additionally require owner/admin: acting on a whole nest is the owner's call (`DELETE /nests/:id` and `POST /nests/:id/archive` enforce that), and honouring a request must not be a way around it — a write-tier collaborator gets `403`.

An honoured request always leaves the queue: a document's row is purged with its other node-keyed rows, a nest's cascades with the nest, and a folder's — which is neither — is dropped explicitly.

Raising a request notifies the nest owner + owner/admin collaborators: a `/me/work` inbox row, the `deletion_requested` connector event (Slack/Teams/webhook), and a direct email. Resolving it — either way — notifies the requester the same way (`deletion_deleted` / `deletion_declined`). All delivery is best-effort; a notification failure never fails the action.

`GET /me/work` returns these alongside reviews as items with `type: "deletion"`, carrying `reason` and `request_id`. They land in `items` only for nest owners/admins (the tier that can delete) and in `waiting` for whoever raised them.

### POST `/nests/:nestId/deletion-requests/:id/decline`
Body: `{ "note": "still referenced by onboarding" }` (required). Write permission. Keeps the node and the row, recording who declined and why. `404` once the request is no longer pending.

### GET `/nests/:nestId/agent-activity`
Query: `?scope=agents|all&agent=<name>&limit=50&offset=0` (scope defaults to `agents`, limit caps at 200, offset caps at 10 000)

What **agents did to this nest**, newest first: every write whose recorded `client` names an agent (§9.4 attribution — the MCP `initialize` handshake's client name, the API key's label, or a caller-sent `client.agent`), plus deletions. `scope=all` includes changes with no agent (a person in the web UI); `agent=` narrows to one agent. Built from `node_versions` and the `node_deletions` tombstones — no separate log. System auto-publish rows are left out. License-gated like `/feed`.

Owners, admins and reviewers only: items are limited to documents the caller could undo. Deletions show only to nest-wide owners/admins/reviewers. An editor or viewer gets `items: []`.

Each item carries an `undo` verdict: `available`, `effect` (`restore` | `discard` | `delete`), `restoreTo` for a restore, or a `reason` when it can't be undone. Reasons include: a newer change exists on the document, the change is awaiting review, or the entry is a deletion.

```json
{
  "items": [
    {
      "id": "nodes/pricing@v2",
      "kind": "update",
      "nodeId": "nodes/pricing",
      "title": "Pricing",
      "version": 2,
      "status": "published",
      "actor": "owner@x.com",
      "agent": "hootie",
      "client": { "agent": "hootie" },
      "at": "2026-09-28T01:00:00.000Z",
      "undo": { "available": true, "effect": "restore", "restoreTo": 1 }
    },
    {
      "id": "nodes/old@deleted",
      "kind": "delete",
      "nodeId": "nodes/old",
      "actor": "owner@x.com",
      "agent": "hootie",
      "at": "2026-09-27T22:00:00.000Z",
      "undo": { "available": false, "reason": "Deletions can't be undone here — deleting a document purges its history." }
    }
  ],
  "limit": 50,
  "offset": 0,
  "hasMore": false,
  "scope": "agents"
}
```

`kind` is `create` (the document's first version), `update`, `restore` (a revert or an earlier undo), or `delete`.

### POST `/nests/:nestId/agent-activity/undo`
Body: `{ "nodeId": "nodes/pricing", "version": 2 }`. Owners, admins and reviewers on that document (a read-tier reviewer is admitted, like `/approve`). Undo never rewrites history. It re-checks at call time and takes the normal write path:

- **published change** → restores the previous sealed version as a new version (same path as `POST …/revert`; change note `Undo of v2 by hootie — restored version 1`). In a governed nest the restore follows the usual review rules, so it may land as a draft awaiting approval.
- **draft** → discards it (`POST …/discard` semantics: back to the last published version, or the document is removed if it was never published).
- **the document's first version** (a create) → deletes the document.

Returns `{ ok, nodeId, undone, effect, version, status?, restoredVersion? }`. Errors:
- `409` with the reason when the document changed since (it names who changed it), the change is under review ("reject it from the review queue instead"), or the version isn't in the document's history
- `403` for editors/viewers
- `404` for a missing document
- `400` for a malformed body

### GET `/nests/:nestId/activity-log`
Query: `?node=<nodeId>` **or** `?folder=<path>` (neither = the whole nest), `&type=<t>[,<t>…]`, `&actor=<email>`, `&agent=<name>`, `&limit=50` (max 200), `&offset=0`.

`agent` answers "what did agent X read (and change)": a case-insensitive exact match on the caller's self-reported agent (`client.agent`, §9.4; over REST, the API key's label). Events with no agent — reviews, comments, deletions, a person's own reads in the web app — are left out when it is set. Max 200 characters.

The **admin activity log** for one document, one folder, or the nest: who changed, reviewed, commented on, deleted, read, retrieved or exported it, newest first. Owner, nest admin, or server admin only (the same rule as `/trace`); everyone else gets `403`. `400` for `node` and `folder` together, a traversal id or folder, or an unknown `type`.

It merges what the server records: versions (`created`, `edited`, `restored`, with the agent from the write's `client`), reviews (`review_requested`, `approved`, `rejected`, `review_cancelled`), comments (`commented`, `comment_resolved`), deletions (`deleted`), moves and tag changes (`moved`, `tags_changed`: `detail` is `"todo → doing"`, `"stage:backlog → stage:done"`), and document access, which leaves no version (`read`, `retrieved`, `exported`).

Access is recorded when a document is opened (`GET …/nodes/:id`, a historical version via `GET …/nodes/:id/versions/:version`, MCP `context_get`), returned by a search, query, table query or context call (`/search`, `/query`, `/table-query`, `/context` incl. Hootie — attributed to agent `hootie` — MCP `context_query` / `context_search` / `context_table_query` / `context_resolve`), or exported. Read and retrieval rows carry `version` — **the version the caller was served** — wherever the surface returns one known version: under stewardship an agent is served (and the row records) the approved version, not a newer draft; otherwise the current version. With the versioned history (`GET …/versions/:version`) that is enough to rebuild exactly what an agent saw. Exports and REST `/search` / `/query` / `/context` rows carry no version. Recording is on by default and can be turned off per nest (`access_log_enabled`, owner only); only document ids and versions are stored, never content. A whole-nest export is one row with `nodeId: null` and appears in the nest's and folders' logs, and in the log of every document that existed at the time (not documents created afterwards). `detail` names how a document was accessed (`search`, `context`, `context_get`, `markdown export (12 documents)`); **what the caller searched for or asked is never stored**. Access rows are **sampled, not exhaustive**: throttled to one per person, document, action, surface, agent and version per 10 minutes (a new version is a new row), capped at 50 documents per retrieval, and pruned on the activity-trace retention window (`TRACE_RETENTION_DAYS`). The throttle is per server process, so a multi-instance deployment records up to one row per instance per window. Deleting a document purges its version and access history (the `deleted` tombstone stays).

```json
{
  "items": [
    {
      "id": "a:42",
      "type": "read",
      "nodeId": "nodes/sales/pricing",
      "title": "Pricing",
      "actor": "alice@acme.com",
      "agent": "claude-code",
      "client": { "agent": "claude-code" },
      "at": "2026-09-29T12:00:00.000Z",
      "surface": "mcp",
      "version": 4,
      "detail": "context_get"
    }
  ],
  "limit": 50,
  "offset": 0,
  "hasMore": false
}
```

The collaborator-facing `GET …/activity` and `GET …/nodes/:id/activity` feeds are unchanged and never include access rows.

### GET `/nests/:nestId/feed`
Query: `?filter=all|changes|comments&limit=50&offset=0&resolved=include` (filter defaults to `all`, limit caps at 200, offset caps at 10 000)

Nest **activity feed** — pending change submissions (the exact rows `/review-queue` shows, every field intact, plus the caller's `canReview`) interleaved with annotation activity (new comment threads AND replies), newest first. Additive sibling of `/review-queue`; that endpoint and the MCP `context_review_queue` tool are unchanged.

Comment items are access-filtered to documents the caller can read (same resolution as node listing: public readers see approved docs only; grants and steward scope honored). Change items mirror the queue (not access-filtered).

Comment items on **resolved** threads are left out (and out of `counts.comments`): resolving a thread is how its comments leave the feed. Pass `resolved=include` to get them back; the item shape is the same either way (`resolved` is still reported).

```json
{
  "items": [
    {
      "type": "comment",
      "id": "<commentId>",
      "threadId": "<threadId>",
      "nodeId": "nodes/foo",
      "title": "Foo",
      "author": "reviewer@x.com",
      "snippet": "First ~200 chars of the comment…",
      "createdAt": "2026-07-14 11:00:00",
      "resolved": false,
      "isReply": true
    },
    {
      "type": "change",
      "id": "<reviewRequestId>",
      "nestId": "...",
      "nodeId": "nodes/foo",
      "title": "Foo",
      "version": 3,
      "requestedBy": "author@x.com",
      "requestedAt": "2026-07-14 10:00:00",
      "requestNote": "...",
      "status": "pending",
      "priority": "normal",
      "canReview": true,
      "createdAt": "2026-07-14 10:00:00"
    }
  ],
  "total": 2,
  "counts": { "changes": 1, "comments": 1 },
  "filter": "all",
  "limit": 50,
  "offset": 0
}
```

`counts` always carries both per-type totals regardless of `filter`; the UI tab badge binds to `counts.changes` (actionable items), not the feed length. The UI deep-links a comment item to its document with the thread focused via `?nest=<id>&doc=<nodeId>&thread=<threadId>`.

### GET `/me/events` (auth required)
The caller's own Server-Sent Events stream: it says when something that waits on them changed, so a client re-reads at once instead of waiting for its next poll. The two count signals are pointers with no ids, titles or nests: `work.changed` (re-read `GET /me/work`) and `chat.changed` (re-read `GET /me/chat/unread`), after a `hello`. It also carries every nest's live chat as `chat.event` `{ "type": "chat.event", "nest_id", "event" }`, where `event` is exactly what `GET /nests/:nestId/chat/events` would send, to exactly the people that stream would send it to (on the nest, chat on, able to read the container); it is not buffered, so a client re-reads its chat after every reconnect. A browser therefore needs one long-lived connection, not one per chat tab (on HTTP/1.1 a browser allows six per host). `work.changed` goes to the person an inbox notice was written for (mentions, replies, assignments, review verdicts, escalations, invites, deletion and access requests), to connected people who can approve in a nest when a review there is submitted, approved, rejected or withdrawn, and to the submitter of that review. `chat.changed` goes to the connected people on the nest who can read the container when a message is posted in a channel, DM or group (not to its author), when its membership changes (also to the person removed), when a channel is created, archived or restored or a conversation is started; to the caller's own streams when they mark something read; to everyone connected on the nest when its chat is switched on or off; and to a person added to or removed from a nest as a collaborator. A burst is coalesced per person: one signal at once, then at most one every 500 ms while it lasts, the last one after the last change (a bulk approve of fifty that takes two seconds is at most five signals per person, not a hundred). Signals are sent after the change is written. Same stream rules as `GET /nests/:nestId/chat/events`: `: ping` every 20 s, `Last-Event-ID` resume, at most 5 streams per person (a sixth ends the oldest), 60 connects a minute, ends with the session. No MCP tool: agents read `context_my_work`.

**The stream is a speed-up, not a guarantee.** The bus is in memory, in one process. With more than one instance (the Helm chart allows `replicaCount` > 1 on Postgres) a signal reaches only the streams held by the instance that made the change, and that instance alone drops its cached chat counts; a healthy stream on another instance hears nothing. Membership that changes by another route (a team, an account removed) sends no signal either. A client must therefore re-read `GET /me/work` and `GET /me/chat/unread` on every stream open (the first included) and on a slow timer whatever the stream's state. The web app does both: one stream per browser (the tab holding a Web Lock, which passes signals to the others), a full re-read on every open and when another tab takes the stream over, and one re-read of all counts every 90 s in each visible tab, stream or no stream. A tab with no stream has the timer only: under `AUTH_MODE=open` (nobody is signed in), and in a browser without Web Locks (plain HTTP, old Safari), where one stream per tab would have the tabs end each other's streams at the five-stream cap. Worst case for a count is then 90 s, plus up to 30 s of the chat counts' cache on an instance that did not see the change.

### The count (`GET /me/work/count`)

`GET /me/work/count?today=YYYY-MM-DD` returns the totals `GET /me/work` sends, without its lists: `waiting_on_me_total`, `assigned_open_total`, `notifications_unread_total`, `urgent_reviews_total`, and `urgent_tasks_total` (open tasks assigned to the caller that are urgent, or overdue on `today`, the caller's calendar day; without `today` only urgent ones). It is the same code as `/me/work`, so the numbers are the same. The web app's badge, header ribbon and My Work preview read it. Both routes stop their database work when the client disconnects (the answer is then a 499 nobody reads). Who decides in a nest is looked up only in nests with a pending review or access request, a few nests at a time; the review totals are COUNT queries, and the task and mention access checks stop on disconnect too. In the web app a burst of signals is gathered for 3.5 s and re-read once per tab. A re-read for a change aborts the read it replaces; a routine one (the tab is shown again, the timer, a reconnect) joins it.

### Review rows (`GET /me/work` → `items`, `waiting`)
A `type: "review"` row carries `up_to_date`: `false` when the document has a newer version than the one under review. The My Work page leaves those out of "Select all up-to-date". `context_my_work` returns the same field.

Every `items` / `waiting` row (review, deletion, access) carries `requested_by_name`: the requester's display name, or `null` when they set none (show `requested_by`, the email). `GET /nests/:nestId/review-queue` sets `requestedByName` for people as well as agents, and leaves it out when the person set no name (PO-1640).

### Assigned rows (`GET /me/work` → `assigned`)

Open board tasks and cards whose `assignee` is the caller, across every nest they can see. Each row carries `nest_id`, `nest_name`, `node_id`, `title`, `type`, `due`, `priority`, `assigned_at`, and `open_blockers` when non-zero. Completed cards (`completed_at` set, or sitting in a done column, as `done` or as `stage:done` on a board grouped by that namespace) drop out, and so does anything the caller can't read. The assignee match ignores case, so `Ann@Acme.com` written by a file sync or import still lists for `ann@acme.com`. Rows are sorted soonest-due first (no due date last), then most recently assigned, and capped at 100. With `assigned_done=1`, up to 50 finished tasks (`done: true`, most recently completed first) follow the open ones; they never count toward the 100.

`assigned` is not paged with the reviews: `limit` / `offset` and `pagination` cover the review queue only, and the full `assigned` list comes back on every call. The My Work badge counts `pagination.total` plus `assigned.length`, so tasks assigned to you count as waiting on you.

### Issue rows (`GET /me/work?sections=issues` → `issues`)

Every task you are assigned to or wrote, across every nest you belong to (owner, collaborator, steward or team). A share on one document does not add its nest. An app's "My issues" list reads it in one call. It comes back only when `sections` names `issues`; without it the response is unchanged.

- Only nodes of type `task` are listed. **Assigned** means its `assignee` is you. **Wrote** means its author is you: the frontmatter `author`, else the author of its first version. Case is ignored. Archived tasks are left out.
- Not covered: a task whose frontmatter names you as author when no version is yours (an import). It is listed only if it is assigned to you.
- Each row carries `nest_id`, `nest_name`, `node_id`, `title`, `type`, `stage` (the value of the nest's stage tag, or `null`), `status` (`open` or `done`), `assignee`, `author`, `parent`, `priority`, `due`, `created_at`, `updated_at` and `tags`. Tags are as stored: the `#` and the case are kept.
- Finished tasks are left out. Add `include_done=1` to list them too (`status: "done"`).
- Rows are newest first (`updated_at`, then nest and node id). A task edited while you page moves to the top. It shows on your next first page, not twice in one walk. A page holds `limit` rows (default 50, at most 100). `issues_pagination` carries `limit`, `has_more` and `next_cursor`. Pass `next_cursor` back as `cursor` for the next page. No row comes twice and none is missed. A cursor this server did not give is refused (400). Keep `include_done` the same from page to page: the cursor does not store it.
- Access is the same as for `assigned`: a task you can no longer read is left out.
- The list is read from the database index (assignee and version author), one page at a time. Access and task rules are read only for the rows of the page. Each page looks up and sorts every match, so its cost grows with the number of tasks you were assigned or wrote.

MCP: `context_my_work { sections: ["issues"], include_done, cursor, limit }` returns the same rows and `issues_pagination`. Name `issues` (or `decisions`) beside every counted section and you get the totals as well.

### Mention rows (`GET /me/work` → `mentions`)

Open comment threads — channel posts and document comments, the annotation threads `context_comment` writes — that @mention the caller and wait on their answer, across every nest they can see. A thread leaves the list once the caller replies in it **after** the mention, it is resolved, or the caller marks it done (below); a later mention brings it back. One row per thread (the newest unanswered mention in it), newest first:

```json
{ "type": "mention", "kind": "channel", "nest_id": "…", "nest_name": "Team", "node_id": "nodes/channels/ops", "title": "#ops",
  "channel": "ops", "channel_private": false, "thread_id": "…", "comment_id": "…", "excerpt": "@alice can you take the deploy tonight?",
  "author": "bob@acme.com", "author_name": "Bob Builder", "author_label": "grok, on behalf of Bob Builder", "agent": "grok", "for_agent": null,
  "mentioned_at": "2026-11-08T10:00:00.123Z" }
```

`channel_private` (channel rows only) is true when the channel is private: the UI names it without "#" and with its lock (PO-1639). Message search hits (`GET /nests/:id/channels/search`, `GET /me/chat/search`), saved rows (`GET /me/saved`) and `GET /me/chat/agents` threads carry the same `channel_private`.

`kind` is `channel` (open `/nest/<id>/channels?channel=<channel>&thread=<thread_id>`), `conversation` (a direct or group message; `node_id` is the conversation node id, `title` is "Conversation") or `document` (open the document with `?doc=<node_id>&thread=<thread_id>`); `channel` is `null` for a document or a conversation, and every row is `document` while `TEAM_CHAT_ENABLED` is off. `excerpt` is the message as plain text, whitespace collapsed, capped at 280 characters. `author` is the writer's login (an email), `author_name` their display name, and `author_label` what to show: the display name, or `"<agent>, on behalf of <name>"` when the writer declared an agent (`agent`).

Who counts as mentioned is decided when the message is posted, by the rule mention notifications use: `@full@email`, a unique email local part, or a unique display name (`@(Display Name)`), looked up in the nest's people first, then the directory when `PEOPLE_SUGGEST_ALL_USERS` is on; never the author; at most 25 per message; nothing inside a code span or fence. Mentions are recorded for messages a person posts (`POST …/annotations`, `…/annotations/:threadId/comments`, MCP `context_comment`), not for text a model wrote (Hootie, metacognition agents) or an anonymous docs-site comment. Access is decided when My Work is read: a nest or document the caller can no longer read takes its rows out of the list and out of every count.

**Mentions of an agent.** An `@handle` that names no person (an agent's handle, today) is recorded too. A call that **acts as an agent** also gets the threads that tag that handle, each with `for_agent: "<handle>"`: the handle is the caller-declared `client.agent`, else the API key's label, when it has the shape of a handle (lowercase letters, digits, `.`, `-`, `_`). So an agent whose key is labelled `grok` calls `context_my_work` (or `GET /me/work` with that key) and sees what is tagged `@grok` — no webhook needed. The label is self-reported and only widens which handles match: every row is still limited to nests the person behind the key can see and nodes they can open, so claiming a label shows nothing that person couldn't already read. For that handle a thread is answered once a later message in it is written **as that agent under the same login** (so the person behind the key tagging their own agent still lands in the agent's queue, and someone else claiming the label can't clear it), or the thread is resolved, or it is marked done. Once agent principals land, the agents a person owns roll up to them the same way (`for_agent`); until then nobody owns one.

**Mark done.** `POST /me/work/mentions/:threadId/done` (body optional: `{ "for_agent": "<handle>" }` to clear the mention of the agent the call acts as) → `{ "done": true, "thread_id", "for_agent" }`. The caller's mention in that thread leaves `mentions`, `mentions_pagination.total` and `waiting_on_me_total` at once and returns only if a **later** message in the thread names them again. It is the caller's own mark: the message, the thread's status and everyone else's My Work are untouched. `404` unless the caller has an open mention in that thread right now (the same answer for a thread that doesn't exist, one they can't open, and one that never named them). MCP: `context_resolve_comment { thread, mention_done: true }` (the caller's own mention first, else the acting agent's).

**Sections and limit.** `?sections=` (comma-separated, any of `mentions`, `items`, `assigned`, `waiting`, `notifications`, and `saved` while `EXPERIMENTAL_AGENT_STREAM` is on — the caller's saved channel messages, see Channel messages) returns only those sections — and skips the work behind the others — each with its own paging key (`mentions_pagination`; `pagination` when `items` or `waiting` is asked); the cross-section totals (`waiting_on_me_total`) ride only on the full response. An explicit `?limit=` caps **every** section at that many rows (`assigned` and `notifications` included), not only the review page. An unknown section name → `400`. `decisions` is returned only when named: what waits on the caller's decision in each nest they can read (drafts in review, edits made outside the app, deletion and access requests they decide), each a `pending` item of that nest's `GET /nests/:id/stream` plus `nest_id` and `nest_name`, newest first, at most 100. For each nest it is the same list that nest's Stream counts in `needs_decision` (one function). Beside it, `decisions_total` (everything that waits, however many rows came) and `decisions_by_nest` (`{ "<nestId>": n }`, each nest's `needs_decision`): show these as counts, never the length of `decisions`. `issues` is also returned only when named, with `include_done` and `cursor` (see Issue rows). The Home rail reads `?sections=assigned,decisions`.

**Order of what waits** (the Stream's `pending`, `decisions` here, MCP): newest first; requests are stamped to the second, so inside one second by title, descending, numbers compared as numbers (a numbered batch reads 54, 53 … 01); then the item id.

Paging: `?mentions_limit=` (1–100; defaults to `limit`, else 50) and `?mentions_offset=` page this list on its own; `mentions_pagination` is `{ total, limit, offset, has_more }` with `total` = every open mention. `waiting_on_me_total` includes that total. A comment's "mentioned you" notification is left out of `notifications` while this list shows an open mention on the same document, so the badge counts a mention once; a mention in a document's body always stays in `notifications`.

Known limits: each read scans the caller's newest 2,000 mention rows before the per-thread and access filters, so past that `total` can undercount. Recording is best-effort: a failed write never fails the post, and that mention is not retried. Mentions posted before migration 085 are not backfilled. Comments cannot be edited or deleted one by one, so a recorded mention never goes stale; deleting the thread or document removes its rows.

MCP twin: `context_my_work` (read tier; `sections`, `limit`, `offset`, `mentions_limit`, `mentions_offset`, and `include_done` and `cursor` for `issues`) returns the `/me/work` body as `structuredContent`. Its **default leaves `notifications` out** (the person's unread inbox is not an agent's queue, and was most of the response): it returns `mentions`, `items`, `assigned` and `waiting`, mentions first, a few hundred tokens when nothing is waiting. Ask for `sections: ["notifications"]` to get them; asking for all five returns exactly the REST body, totals included. On a nest-scoped key — which may not call `/me/work` — it returns that nest's share only.

### Notification rows (`GET /me/work` → `notifications`, `GET /me/notifications`)

**The count.** The My Work badge is `waiting_on_me_total + assigned_open_total + notifications_unread_total` from the full `/me/work` answer (they are worked out before `limit` caps the lists, so a `limit=1` read carries the true numbers). One function defines what counts (`src/me/my-work-count.ts`): a review or request the caller can decide and an open mention count once each in `waiting_on_me_total`; an open task assigned to the caller counts once in `assigned_open_total`, and stops counting when it is finished or handed to someone else; every other unread notice counts once in `notifications_unread_total`, all of them (up to 2000), not the 50 the list shows. An `assigned` notice never counts (the task does), and a notice whose `open_request` the caller can decide never counts (the request does), so a reviewer who also watches the document sees one, not two.

Each row carries `nest_id`, `nest_name` (resolved in the same read, so the inbox navigates without fetching the nest list), `kind`, `message`, `created_at`, `read_at`, `open_request` (`"review"`, `"deletion"` or `"access"` while the row is about a request that is still pending, else `null`), and `node_id` when the row is about a document (review requests, verdicts and SLA escalations, document deletion flags, mentions, `comment_reply` thread replies, `comment` notes to a document's watchers and reviewers); nest-level rows have `node_id: null`.

`review_requested` and `review_escalated` rows are marked read for every recipient when their review is approved (singly or in bulk), rejected or withdrawn (`cancel-review`), so an answered request stops looking open; the rows remain in the history.

Unread `nest_invite` rows are what the Nests page shows as **Pending invites**. Accept marks them read (`POST /me/notifications/read`) and opens the nest.

### POST `/me/nests/:nestId/leave`

Decline a nest invite. Removes the caller's **own** collaborator row on that nest (never anyone else's) and marks its `nest_invite` rows read. Response: `{ "left": true }`. Access that isn't a direct collaborator row — ownership, or a share through a team — isn't touched: `{ "left": false }`, and the invite rows are still marked read.

### GET `/me/drafts`

Query: `?limit=25&offset=0&q=&sort=updated|title` (limit clamps to 1–100, offset to ≥ 0)

`q` matches the title, the nest name and the node id, case-insensitively. `sort` defaults to `updated` (newest first). A title lives on disk rather than in SQL, so `q` and `sort=title` read the whole matching set (capped at 500 rows) and page it in memory — on those two, `total` counts what survives the filter and is exact.

Every document **you** left unsubmitted, across every nest you can see. A draft that was never submitted has no `review_requests` row, so it appears in no review queue and no `/me/work` bucket — this is the only surface that finds it again. Backs the dashboard's "My Drafts" tab.

Included: nodes whose **latest** version row is authored by the caller with status `draft` or `rejected`, and that have no pending review request (those are already in `/me/work` under `waiting`). Approved/published documents are deliberately excluded — they are not stranded work. Rows for deleted documents are filtered out.

```json
{
  "drafts": [
    {
      "nest_id": "<nestId>",
      "nest_name": "GTM",
      "node_id": "nodes/gtm/cohere",
      "title": "Cohere Kill Sheet",
      "folder": "gtm",
      "status": "draft",
      "version": 3,
      "updated_at": "2026-07-23 09:12:00"
    }
  ],
  "pagination": { "total": 137, "limit": 25, "offset": 0, "has_more": true }
}
```

`total` is counted in SQL, before the existence filter that drops orphaned version rows (a document deleted outside the app), so it can run one high and leave a page one row short. `has_more` is derived from the **requested** page size for that reason, not from the number of rows returned.

Submitting one is the ordinary `POST /nests/:nestId/nodes/:nodeId/submit-review` — it then leaves this list and appears in `/me/work`.

### GET `/me/agent-changes`

The documents that agents changed in your name, across every nest you can still read, newest first (PO-1699). My Work → My agents shows this list. Two kinds of change are in it:

- A version you wrote through an agent: your account is the author, and the write named an agent (`client.agent`, or the API key's label).
- A version written by an agent you hired (`POST /nests/:id/hire` with `kind: "key"`), let go or not.

A change made by another person's agent is never in your list. A document you can no longer read is left out, by the same access rule as `/me/stream`.

Query: `agent` (a `client.agent` name, or a hired agent's address), `nest` (a nest id), `limit` (1–100, default 25), `offset`. The response is a `/me/stream` page (`items`, `total`, `limit`, `offset`, `has_more`) with `counts: null`. Documents only: chat conversations and channels are left out. Not behind `EXPERIMENTAL_DOC_STREAM`.

### GET `/me/stream` (experimental — `EXPERIMENTAL_DOC_STREAM`)

> **Experimental.** Off by default; `404` unless `EXPERIMENTAL_DOC_STREAM` is on (env, or a superadmin's `experimental_doc_stream_enabled` in `PATCH /admin/settings`). The shape may change or the endpoint may be removed.

Query: `?nest=&tag=&type=&author=&source=&since=&limit=50&offset=0&facets=1&items=1`. `nest`, `tag`, `type` and `author` are multi-select — repeat the param or comma-separate the values; values within one facet are OR'd, facets are AND'd. `tag` takes either `fmt` or `#fmt`. `since` is a date (`2026-10-01T00:00:00Z`, or the `at` value of an item); one without a zone is read as UTC; a bad one is `400`. `limit` clamps silently to 1–100 (junk → 50), `offset` to 0–10000; an offset past the end is an empty page, not an error. Each facet param keeps its first 50 distinct values. `source` is `agent` (versions whose write named an agent, `client.agent`) or `human` (the rest); any other value is `400`. Like the `author` facet it runs over member nests only. `facets=0` (or `false`) drops `counts` even on the first page. `items=0` (or `false`) is count only: `items: []`, `counts: null`, and `total` / `has_more` — no page, no review verdicts, no version reads. That is the cheap read a client polls for "N new posts": ask with `since` = the newest `at` it shows, `limit=1`, `facets=0`, `items=0`, and subtract the shown items at or after that time from `total` (`since` is inclusive).

One item per **node version** across every nest the caller can read (owned, shared, stewarded, team-shared, share-granted, or readable through its `org`/`public` visibility), newest first (`at` desc, then insertion order, so pages never duplicate or skip). Access is the same rule the document listing and the governance feed use, resolved once per nest:

- a nest the caller can't read never appears — not in `items`, `total` or `counts`;
- a caller who reads only some documents (steward rows, share grants) sees only those documents' versions;
- drafts follow the read rules: a member who can read the document sees its drafts (`status: "draft"`); a **public reader** (reads the nest through its visibility, not membership) sees approved/published versions only, and nothing of the document's current state (which may be an unreviewed draft): `title`, `type` and `tags` are that version's own, `author` and `commentCount` are `null`, and their nests are left out of the `tag`, `type` and `author` facets and filters;
- a direct message, a group conversation or a private channel shows only to its members, as in the document listing — reading the whole nest is not reading its chats;
- versions of deleted documents are dropped.

```json
{
  "items": [
    {
      "id": "<nestId>:nodes/fmt-guide@2",
      "nestId": "<nestId>",
      "nestName": "Clinical",
      "nodeId": "nodes/fmt-guide",
      "title": "FMT Guide",
      "type": "reference",
      "tags": ["fmt"],
      "version": 2,
      "status": "published",
      "author": "alice@acme.com",
      "authorName": "Alice Rivera",
      "client": { "agent": "mkt-amplifier", "session_id": "s-41" },
      "changeNote": "Added the dosing table",
      "review": null,
      "at": "2026-10-01 09:02:00",
      "summary": "Fecal transplant primer, revised.",
      "commentCount": 1,
      "kind": "published"
    }
  ],
  "total": 42,
  "counts": {
    "nest": [{ "id": "<nestId>", "name": "Clinical", "count": 42 }],
    "tag": [{ "value": "fmt", "count": 12 }],
    "type": [{ "value": "reference", "count": 7 }],
    "author": [{ "value": "alice@acme.com", "count": 30 }]
  },
  "limit": 50,
  "offset": 0,
  "has_more": false
}
```

- `tags` are the document's current tags (normalized: no `#`, lowercase). `summary` is the first ~200 characters of that version's body, flattened (no diff); a leading heading that only repeats the title is left out.
- Members only (all four are `null` for a public reader): `authorName` is the author's display name (a system account's name, else the account's `name`), `null` when unset. `client` is the write's caller attribution ([Caller attribution](#caller-attribution-client)) — `client.agent` is the agent the person wrote through; `null` when the write named none. `changeNote` is the version's change note, `null` when none; the server's own "Auto-published on create/edit (…)" stamp is not returned. `review` is set on a version in review (`status: "pending_review"`): `{ "canReview": true }` when the caller may approve or reject it — the same verdict as `GET …/can-approve`, separation of duties included — then `POST …/approve` / `POST …/reject`; `null` on every other version.
- MCP: `context_stream` reads the same feed (same reader, same access rule) with `since`, `source`, `author`, `tag`, `type`, `limit` (default 25), `offset`; prose plus this page as `structuredContent` (facets always off). Per-nest `/nests/:nestId/mcp` scopes it to that nest; the server-level `/mcp` takes an optional `nest` and, without one, spans every nest the caller reads (a nest-scoped credential reads only its nest). Advertised only while the switch is on. Reply to a post with `context_comment` (the post's id as `id`), review with `context_approve` / `context_reject`.
- `commentCount` (members only) counts comments on the document's **open** annotation threads — the threads `GET /nests/:nestId/nodes/:nodeId/annotations` lists; post with `POST …/annotations` (new thread) or `POST …/annotations/:threadId/comments` (reply), and deep-link with `?thread=<threadId>`.
- `kind`: `created` (version 1), `updated` (a later draft / pending edit), `published` (a later edit that went live without a review), `approved` (a review approved this version), `rejected`.
- `reactions` are the reactions on that version, as `[{ emoji, count, me, by }]`; `null` for a public reader. React with `POST /me/stream/reactions` `{ item_id, emoji, client? }` and undo with `POST /me/stream/reactions/remove` `{ item_id, emoji }`, where `item_id` is the item's `id` → `{ item_id, reactions }`. A malformed `item_id` is `400`; a version the caller can't read is `404`; a public reader gets `403`; a read-only server (suspended or without a valid license) answers `503`. `context_stream` shows the counts, and MCP `context_message` (`react` / `unreact`) takes the item id as `message`.
- `counts` are per-facet totals over the caller's whole readable stream with `since` applied but **no** facet filter — they don't change with the page or with the other chips, so only the first page (`offset=0`) carries them; later pages answer `counts: null`. Tag, type and author lists are capped at 50 values each, and cover member nests only (a public-only nest is counted under `nest` alone, and a tag/type/author filter leaves those nests out). `tags` on an item are the document's current tags for members, the version's own tags for public readers.
- Licensed like `/nests/:nestId/feed`: unlicensed past the Free tier → `503` with the same body the feed answers. A nest-scoped key is refused (`403`, like every `/me/*` route).

---

## 7. Versions

### GET `/nests/:nestId/nodes/:nodeId/versions`

Version metadata plus each version's **change log** — the unified diff taking the previous version to this one, as the engine stored it. `diff` is absent for v1 and for keyframe versions (a keyframe is a full snapshot, so there is no patch).

`content` is always `""` here. The list deliberately does **not** carry bodies: attaching them means replaying the version chain once per row and shipping N full copies of the document just to open the history panel. Fetch the one body you need from `GET .../versions/:version` below.

Each version may also include `resolvedBy` + `resolutionStatus`, the steward who approved or rejected it, joined from `review_requests` (`node_versions` stores the status but not the resolver's email). A rejected version also carries `resolutionKind`: `"changes"` (sent back) or `"reject"` (declined for good); rejections recorded before 4.0.0 read as `"changes"`.

`client` is the caller attribution the write carried — which agent, in which session (see [Caller attribution](#caller-attribution-client)). Absent on every version whose write sent none, which includes every version written before the field existed.

`externalEditVerdicts` carries the verdicts on out-of-band (direct filesystem) edits, oldest first, read from the engine's append-only chain-event log. They sit beside the version list rather than inside it because a **rejection commits no content and therefore has no version** — minting one would renumber the chain. An approval does commit, so it appears in both: as the version it created, and as a verdict here. `note` is the rejection reason, or the approver's comment when one was left.

Gated by the same node-level read check as the document itself — `403` when the caller can't read the node, which for a public reader means any node without an approved version.

**Who sees which versions.** A visibility-only reader (someone who reaches the nest only because it is public or org-visible) is listed the approved versions up to `approvedVersion` — never a draft, a pending version or one sent back — plus the live working version when it is their own draft. For them `currentVersion` is the newest version listed, and `diff`, `resolutionNote` and `externalEditVerdicts` are left out (a diff can carry a version they cannot see). Members follow the stewardship rules and get every version. `editedBy`, `editedBySystem`, `client`, `resolvedBy` and each verdict's `actor` are left out for visibility-only readers, headless keys and read-only keys. MCP `context_versions` applies the same rule (`edited_by` and `client` are left out).

```json
{
  "currentVersion": 3,
  "approvedVersion": 2,
  "versions": [
    {
      "version": 3,
      "editedBy": "author@x.com",
      "editedAt": "...",
      "status": "pending_review",
      "changeNote": "...",
      "content": "",
      "client": { "agent": "claude-code", "session_id": "s-9f2" },
      "diff": "Index: v2\n===...\n--- v2\tv2\n+++ v2\tv3\n@@ -1,4 +1,5 @@\n title: doc\n-old line\n+new line\n"
    },
    {
      "version": 2,
      "editedBy": "author@x.com",
      "editedAt": "...",
      "status": "approved",
      "changeNote": "...",
      "content": "",
      "resolvedBy": "reviewer@x.com",
      "resolutionStatus": "approved"
    }
  ],
  "externalEditVerdicts": [
    {
      "suggestion_id": "20240115T103000-a1b2c3d4",
      "status": "rejected",
      "actor": "reviewer@x.com",
      "at": "2024-01-15T10:34:00.000Z",
      "note": "not sourced",
      "source": "out-of-band-edit"
    }
  ]
}
```

### GET `/nests/:nestId/nodes/:nodeId/versions/:version`

One version's full body, reconstructed on demand from the nearest keyframe plus the diffs after it.

`content` is `null` — with HTTP 200, not an error — when that version's chain can no longer be replayed (e.g. history grafted by an older import). Callers render it as "no content" rather than failing the whole panel.

Same node-level read check as the list above: `403` when the caller can't read the node. A visibility-only reader can open only a version the list above shows them; any other version number answers `404` `{ "error": "Version not found" }`, as for one that does not exist. `GET .../hosted?v=N` pins a snapshot under the same rule.

`properties` is that version's title, type, tags, description and custom fields, read from its frontmatter (the review pane lists what changed in them beside the body diff). It is left out when `content` is `null`. `fields` holds the stored values only: a computed field (`time_in_status`) is not a property of a version and is never in it. `other` holds every remaining frontmatter key a person can change, by key (task `priority`, `assignee`, `due`, `parent`; `schedule`, `model`, `prime`, `always_include`; `archived`, `skill`, `source` and so on), so a change to any of them shows in review. It leaves out what the server stamps on a save (`status`, `version`, `author`, `created_at`, `updated_at`, `checksum`, `assigned_at`, `moved_at`, `completed_at`).

```json
{
  "version": 2,
  "content": "# Heading\n\nbody as of v2\n",
  "properties": { "title": "Heading", "type": "document", "tags": ["#gtm"], "fields": { "owner": "dana" }, "other": { "priority": "high" } }
}
```

---

## 8. Comments & activity

Comments are a standalone collaboration primitive — **not** part of the version/hash chain. They thread, carry attribution, anchor to a highlighted span, and resolve (Word/Docs-style "Comments", separate from Track Changes). Any caller with **read** access to the nest may leave or resolve a comment.

### GET `/nests/:nestId/nodes/:nodeId/comments?status=open`
List comments on a node, oldest first. They are the document's annotation threads in a flat shape: the same comments the web comments panel, `GET …/annotations` and MCP `context_comments` show. A thread's opening message is a root and carries the `anchor`; its replies carry `parentId` = the root's id; every message carries its thread's `status`. Channel and conversation messages are not listed. Optional `status` = `open` | `resolved`. A node the caller can't read answers `{ "comments": [] }`, the same as a node with none; an archived node the caller can't restore answers `404`.
```json
{
  "comments": [
    {
      "id": "…",
      "nestId": "…",
      "nodeId": "nodes/spec",
      "version": 1,
      "anchor": { "start": 8, "end": 19, "text": "first draft" },
      "parentId": null,
      "author": "owner@x.com",
      "body": "This needs a citation.",
      "status": "open",
      "createdAt": "…"
    }
  ]
}
```

### POST `/nests/:nestId/nodes/:nodeId/comments`
Leave a comment. Body: `{ body, version?, anchor?{start,end,text?}, parentId? }`. `parentId` threads a reply. A thread has one level: a reply to a reply joins the same thread, and its `parentId` is the root's id. A reply on a resolved thread reopens it. `anchor.text` is trimmed and kept to 1000 characters. A root comment's id is also its thread's id on the annotation routes and in MCP. Returns `201 { comment }`. Empty body → `400`. A channel or conversation node takes nothing here (`409`): a channel's messages are its annotation threads, under the channel's own access rule (see Channels).

**`@mentions` notify.** Every name in the comment body — `@user@host`, `@localpart`, or `@(Display Name)`; a full stop that ends the sentence is not part of the name, so `thanks @rita.` names rita — is resolved against the nest's people (`GET /nests/:nestId/mentionable`) and each person named gets a `mention` row in `GET /me/notifications` linking the document, plus a message on the configured connector and an email to their own address when SMTP is set up. A channel message names who was mentioned (a room is not a person); the inbox row and the email address the recipient directly. The author is never notified about their own mention, a name matching nobody (or matching two people ambiguously) notifies nobody, and a recipient who can't open the document is skipped — so a mention can't disclose a title. Unlike a document body, where only names a save *adds* notify, every name in a comment notifies: the comment itself is the new event. At most 25 people are notified per write (`MAX_MENTION_RECIPIENTS`) — commenting is read-tier and unthrottled, so a comment naming a large roster would otherwise be an amplifier; names are taken in order of appearance. A name that matches a registered account off the nest (with `PEOPLE_SUGGEST_ALL_USERS` on) adds nobody, and reaches them only if they can already open the document (a public or org nest): a mention never changes who can read the nest (PO-1597).

The *stream* of them is bounded too: per nest per 5 minutes, one person may cause 50 mention **emails** (`MENTION_DELIVERY_BUDGET`) and 25 mention **channel posts** (`MENTION_CHANNEL_BUDGET`) — separate pools, because emails scale with how many people were named while a channel post is one message per comment. Separate also so the email allowance doesn't depend on something invisible: the connector dispatch is a no-op on a nest with no connector configured, and a shared pool would have spent the token before it could say so, quietly halving the email budget on exactly the deployments least likely to have a connector. Past that the comment still posts and the inbox rows still land — the queue is the recipient's own record and costs one insert — and only the external fan-out is skipped, with a server-log warning. The budget sits on delivery rather than on comment creation deliberately: an agent working through a review posts a comment per finding, which is exactly what `context_comment` is for, and throttling the write would break it. The same applies to the annotation thread endpoints (§ Hosted artifacts), which are what the UI's comments panel posts.

**Followers hear about every comment.** Besides the people it names, a new comment (or reply) notifies the document's **watchers** (`POST /nests/:nestId/nodes/:nodeId/watchers`) and its **reviewer stewards** at document, tag and nest scope: a `comment` row in `GET /me/notifications` linking the document, plus a line in their email digest when SMTP is set up. Both name the commenter and the document, never the comment's text. Never the comment's author, never twice for someone the same comment mentions (they get the `mention`), never an address with no account or a person who can't open the document; at most 50 followers per comment (`MAX_COMMENT_FOLLOWERS`). The email gate decides when these emails go out and how many (see "How often email comes"). There is no channel post for a plain comment — the connector audience isn't derived from who can read the document. This applies to the REST, annotation-thread and MCP `context_comment` write paths.

**Only on a node the caller can read.** A comment posted to a node the caller can't read → `404`, and nothing is written or sent.

### POST `/nests/:nestId/nodes/:nodeId/comments/:commentId/resolve`
Mark a comment's thread resolved, replies included. Records `resolvedBy` + `resolvedAt`. Already resolved → `409`. To reopen it: `POST …/annotations/:threadId/reopen`, or a reply. Returns `{ comment }`. A comment on a node the caller can't read → `404`, the same answer as an unknown comment id.

### GET `/nests/:nestId/nodes/:nodeId/activity` · GET `/nests/:nestId/activity`
Per-node (or nest-wide) activity log — "who did what". Only for nodes the caller can read: the per-node log of an unreadable node is `{ "activity": [] }`, and the nest-wide log leaves out entries about nodes the caller can't read (so a visitor to a public nest sees approved documents' entries only, never a channel's, and a share grantee only their shared documents'). A read-only aggregation
over document comments (never channel or conversation messages) + committed edits (`node_versions`) + pending external-edit
suggestions ("proposed an edit", read from nest storage) + reviews
(`review_requests`); newest first, `?limit=` (default 100). Each entry:
`{ type, nodeId, actor, at, detail?, refId? }` where `type` ∈
`comment | comment_resolved | edit | edit_proposed | review_requested | review_resolved | moved | tags_changed | task_activity`.
A `moved` entry's `detail` names the previous and new folder; a `tags_changed` entry's names the tags
that were swapped, added or removed.
A `task_activity` entry (see below) also carries `status?`, `agent?` (the caller's
`client.agent`), `key?` (`{ label?, prefix?, scoped }`) and `summary` — the
one-line description the task's timeline shows.

"Can read" is the same resolution as node listing: a public or org reader reads approved documents only, and a document proposed from chat stays out until it is approved, except for write+ callers. The nest-wide log drops entries after `limit` is applied, so a caller who can't read everything may get fewer than `limit`.

### POST `/nests/:nestId/nodes/:nodeId/task-log` (write+)
Register an interaction on a task — the simple way for an agent to say what it
did. Same operation as MCP `context_task_log` and `ctx task log`.
```json
{ "note": "drafted the hero section", "status": "working", "claim": true,
  "client": { "agent": "Claude Code" } }
```
- `note` required (max 2000 chars). `status` optional: `working` | `done` | `blocked`.
- `claim: true` makes the caller the assignee **only if the task is unassigned**
  (same roster check as setting `assignee`); it never takes a task from someone else.
- Attributed to the authenticated user. A call on an API key also records the key
  — its label, prefix and whether it was **scoped** to this nest — read from the key
  row, not from the request. `client` (see [Caller attribution](#caller-attribution-client))
  is recorded as on a version write; omitted, the key's label is the derived agent.
- Needs edit access to the node (`403` for a read-only collaborator, their key, or a
  headless access key). Writes no version: it is collaboration metadata, like a comment.

Response (201):
```json
{ "entry": { "id": "…", "nodeId": "nodes/write-copy", "actor": "misha@x.com",
    "status": "working", "note": "drafted the hero section", "surface": "api",
    "key": { "label": "ctx CLI (laptop)", "prefix": "cnst_1a2b3c4…", "scoped": true },
    "client": { "agent": "Claude Code" }, "at": "2026-10-09T12:00:00.000Z" },
  "claim": "assigned" | "already_yours" | "assigned_to_other", "assignee": "misha@x.com" }
```

### GET `/nests/:nestId/nodes/:nodeId/task-log`
The logged interactions alone, newest first (`?limit=`, default 100): `{ entries: [...] }`. A task the caller can't read answers `{ "entries": [] }`.
The task's full timeline (edits, reviews, comments too) is `…/activity` above.


### Annotations — anchored threads the editor's Comment mode shows

The comments above are the flat view of these threads (one store). **Annotations** are the highlight-anchored threads the editor's Comment mode and the artifact viewer show; MCP's `context_comment` opens these; `context_comments` lists them (a comment left with REST `POST …/comments` is a thread under that comment's id). Read permission to view, write to post. On MCP, `context_comment` with `quote` (exact text from the document) opens a thread pinned to that passage, as a selection in Comment mode does; the quote must occur once in the document, else the call is refused with `VALIDATION_FAILED` and no thread opens (PO-1899).

- `GET /nests/:nestId/nodes/:nodeId/annotations` — list threads with their replies and `open` / `resolved` status. For people added to the nest (any role), a comment a live view's app posted carries `client: { via_view }`, the view it came through; nothing else of the stored attribution is listed. Public, org and share-only readers get no `client`; MCP `context_comments` follows the same rule.
- `POST /nests/:nestId/nodes/:nodeId/annotations` — open a thread. Body: `{ body, anchor?: { start, end, text }, snapshotVersion?, client? }` → `201 { thread, comment_id, mentions }`. `client` is stored with the message as caller attribution: `client.agent` shows the message as `"<agent>, on behalf of <person>"`; an API key's label alone does not (it is kept beside the message, not shown as an agent). On a channel node, posting is for people added to the nest (see Channels). No `anchor` = a whole-document (or whole-artifact) thread.
- `POST /nests/:nestId/nodes/:nodeId/annotations/:threadId/comments` — reply. Body: `{ body, client? }` → `{ thread, comment_id, mentions }`. A reply on a resolved thread reopens it (the MCP `context_comment` reply does the same). On a document, everyone already in the thread (its opener and earlier repliers, minus the replier and anyone the reply @mentions) gets a `comment_reply` notification — an inbox row linking the document, plus an email when SMTP is configured. **In a channel a reply notifies only the people it @mentions**: no `comment_reply` rows for the thread's participants and no "commented on" rows for reviewer stewards (the channel's `unread` count carries that); people watching the channel node still hear of every message.
- Both answer with what was written and who it reached: `comment_id` is the new message's id, and `mentions` lists every `@name` in it, in order — `{ name, kind: "person", display_name, notified }` (`notified: false` when it is the author, has no account, or can't open the node), `{ name, kind: "agent", wake }` (`wake`: `sent` — a wake-up POST went out; `no_webhook` — the agent has no target and finds the mention in its `context_my_work`; `rate_limited` — the rate fence held it back; `skipped` — the writer itself, an agent's message, or a duplicate) or `{ name, kind: "nobody" }`. In a direct conversation the agent it is with is listed too, though the text does not name it. A caller who may not see the nest's roster (someone reading a public nest, say) always gets `mentions: []`, so the answer can't be used to find out who is on a nest. MCP `context_comment` returns the same as `structuredContent` (`node_id`, `thread_id`, `comment_id`, `mentions`) and says it in one line of text.
- **Someone who lacks access (PO-1625, PO-1788).** A name the write newly adds (and, on a document write, a newly set task `assignee`) that matches a person who cannot **edit** the document (in a channel: cannot open it) adds `needs_access: [{ name, email, display_name, in_nest, can_add }]`, `node_id` (the document or channel) and `nest_level` (`"write"` for a document, `"read"` for a channel). `can_add` lists the share paths open to the caller: `"document"` (owner or nest admin, not in a channel: `POST /nests/:id/grants` with `target_type: "document"`, `role: "write"`) and `"nest"` (`POST /nests/:id/collaborators` at `nest_level` for someone with no collaborator row, write or higher; `PATCH /nests/:id/collaborators/:id` for a collaborator who reads, owner or admin). An empty `can_add` means ask an owner: `POST /nests/:id/access-requests` with `invite_email` (and `node_id` when `in_nest`). Someone outside the nest is reported only with `PEOPLE_SUGGEST_ALL_USERS` on; a roster member either way; in a channel only people outside the nest. Never the writer, an agent, or a service or system account. Absent when there is nobody to report, for a caller who may not see the roster, in a direct conversation, in an archived nest, and for a chat container nest. The naming itself grants nothing. Document writes (`POST /nests/:id/nodes`, `PATCH /nests/:id/nodes/:nodeId`, MCP `context_create` / `context_update`), comments (`POST …/annotations`, MCP `context_comment`) and message edits report the same fields; MCP tools also say it in a line that names `context_grant`, `context_share_nest` or `context_request_access`.
- `POST /nests/:nestId/nodes/:nodeId/annotations/:threadId/comments/:commentId/edit` `{ body }` · `/delete` — the author changes or removes their own comment on a document → `{ thread }` (`null` when the thread has no comment left). Anyone else → `403`; a channel message → `409` (use the channel's messages route). An edited comment carries `editedAt`, and only the names the edit added are notified.
- `POST /nests/:nestId/nodes/:nodeId/annotations/:threadId/comments/:commentId/reactions` `{ emoji, client? }` · `/reactions/remove` `{ emoji }` — add or remove your reaction on a document comment → `{ comment_id, reactions }`. Anyone who can open the document may react, a person it is shared with included; someone who reads the nest only because it is Organization or Public gets `403`, and someone who can't open the document `404`. A chat message is `404` here: a channel message has its own route. The emoji rules, the caps and the rate limit are those of channel messages (see Reactions under Channels). `GET …/annotations` returns each comment's `reactions` (`[{ emoji, count, me, by }]`) to the same people; the field is absent for everyone else.
- `POST /nests/:nestId/nodes/:nodeId/annotations/:threadId/resolve` · `/reopen`.
- `GET /nests/:nestId/nodes/:nodeId/hosted` — an artifact's HTML (for a `view` node's page and frames see [View nodes](#view-nodes)), served under the sandbox CSP (opaque origin, no network). **Only an approved version ever runs (PO-1925)**: the default is the approved version, `?v=N` pins a snapshot only when N is the approved version or an earlier approved/published one (a draft or pending version is `404` `Version not found`), and an artifact never approved is `404` with a plain "waiting for review" page and no script — except on an ungoverned nest whose working copy is the published state (for example a page with no version rows, imported before rows were kept), which is served as before. The same rule covers a view's `html`-block frames (keyed on the artifact, whoever wrote the view; the frame shows the same message), `?format=raw` of an artifact (the approved version's HTML when the live copy is a draft, without the stored frontmatter; `?format=raw&v=N` follows `/hosted?v=N` exactly) and `/p`. The draft stays readable as a document (`GET …/nodes/:nodeId`, version history). `?embed=1` appends the in-app viewer's bridge, a script that tells the viewer which text is at the top of the frame, scrolls to text the viewer names, and paints the open threads' quotes (`postMessage` only; the viewer sends quotes keyed by throwaway ids, never thread ids or comment bodies — so the artifact's own scripts can tell which of its passages have open threads, and nothing more). Without `embed` the body is served as stored. Only `embed=1` turns it on. An artifact whose markup ends inside an unclosed `<script>`, `<!--`, `<textarea>` or `<plaintext>` swallows the bridge; its preview then works as before, without highlights or place-keeping.
- `GET /nests/:nestId/comment-counts` — `{ "counts": { "<nodeId>": { "count", "open", "comments", "lastAt" } } }` for the whole nest in one call: threads, unresolved threads, messages and the newest thread's time (the UI's "most commented" sort and the Board card's comment badge). Deleted messages are not counted. Only nodes the caller can read are keyed: never a direct message or a private channel they are not in.

---

## 8b. Glossary definitions

A literal table-based ontology per nest: stewards/editors define and articulate terms — existing `#tags` or brand-new vocabulary — and external runtimes (quant analysis jobs, agents) pull them in real time. One row per `(nest, term)`, case-insensitive. Reads are read-tier; writes are write-tier.

### GET `/nests/:nestId/definitions`
List the whole glossary, ordered by term.
```json
{
  "count": 1,
  "definitions": [{
    "id": "...",
    "nest_id": "...",
    "term": "CAC",
    "definition": "Customer acquisition cost: S&M spend / new customers, 90d.",
    "linked_tag": "#gtm",
    "defined_by": "owner@acme.com",
    "created_at": "...",
    "updated_at": "..."
  }]
}
```

### GET `/nests/:nestId/definitions?term=CAC`
Real-time single lookup — one indexed, case-insensitive query. `404` if the term isn't defined.
```json
{ "definition": { "id": "...", "term": "CAC", "definition": "...", "linked_tag": "#gtm", "defined_by": "...", "created_at": "...", "updated_at": "..." } }
```

### POST `/nests/:nestId/definitions` (write+)
Upsert by term text (case-insensitive). New term → `201`; re-defining an existing term updates it in place → `200`.
```json
{ "term": "CAC", "definition": "...", "linked_tag": "gtm", "editing_id": "<id?>" }
```
- `term` required, ≤ 200 chars. `definition` required. Non-string `term`/`definition`/`linked_tag` → `400`.
- `linked_tag`: omit = leave unchanged on update; `null`/`""` = clear; string = set (normalized to `#lowercase`).
- `editing_id` (optional): the id of the row being edited. Scopes the upsert to that row so a **rename replaces it in place** instead of overwriting whichever row happens to own the new term. If the new term already belongs to a **different** row → `409` (no data loss). Unknown `editing_id` → `404`. Omit it for the plain add form and real-time writers (pure upsert-by-term).

### DELETE `/nests/:nestId/definitions/:id` (write+)
```json
{ "deleted": true }
```
`404` if the id isn't in this nest.

---

## 8c. Edge-type registry ("turing" workflow plane)

The vocabulary of connections: the definitions-table move applied to relations. Stewards articulate once what `next` or `escalates-when` MEANS in a nest; edges then reference the registry. **Feature-flagged** — every route here `404`s unless `FEATURE_WORKFLOW_PLANE` is on (env var or the admin-settings toggle). Reads are read-tier; writes are write-tier. One row per `(nest, name)`, case-insensitive.

On first touch a nest is lazily seeded with five stock types (attributed to the nest owner): `next`, `on-success`, `on-failure` (flow types, form the DAG), `depends-on`, `owned-by`.

### GET `/nests/:nestId/edge-types`
List the registry, ordered by name. Seeds the defaults if empty.
```json
{
  "count": 5,
  "edge_types": [{
    "id": "...",
    "nest_id": "...",
    "name": "next",
    "description": "Unconditional flow: after the source completes, run the target.",
    "direction": "directed",
    "is_flow": true,
    "condition_schema": null,
    "color": "#16a34a",
    "created_by": "owner@acme.com",
    "created_at": "...",
    "updated_at": "..."
  }]
}
```

### POST `/nests/:nestId/edge-types` (write+)
Upsert by name (case-insensitive). New name → `201`; re-defining an existing name updates it in place → `200`.
```json
{
  "name": "escalates-when",
  "description": "Conditional escalation on a metric guardrail.",
  "direction": "directed",
  "is_flow": true,
  "color": "#f59e0b",
  "condition_schema": { "params": ["term", "op", "value"], "mode_default": "structured" }
}
```
- `name` required, ≤ 100 chars, `^[a-z0-9][a-z0-9-]*$` (alphanumeric-with-dashes). `description` required.
- `direction`: `directed` (default) | `undirected`. Anything else → `400`.
- `is_flow`: boolean, default `false`. Flow types form the workflow DAG.
- `color`: optional 6-digit hex (e.g. `#16a34a`). A malformed color → `400` (not silently dropped).
- `condition_schema`: optional `{ "params": [string…], "mode_default"?: "structured"|"nl"|"open" }`. Malformed → `400`. Stored normalized (`mode_default` defaults to `structured`).

### DELETE `/nests/:nestId/edge-types/:id` (write+)
```json
{ "deleted": true }
```
`404` if the id isn't in this nest. `400` if edges still reference the type (delete those edges first — the DB enforces this with `ON DELETE RESTRICT`).

---

## 9. Query / Search (read-only consumers)

These power LLM context retrieval. Open-mode friendly.

### GET `/nests/:nestId/search?q=<term>`
Full-text search.
```json
{ "count": N, "nodes": [{ "id": "...", "title": "...", "tags": [...] }] }
```

### GET `/search?q=<term>&limit=20`
The same match, run across every nest the caller can see — for finding a document without knowing which nest holds it. Each hit is stamped with its nest, and per-nest stewardship filtering still applies, so results never include a document the caller couldn't open directly.

`limit` caps the returned page (default 20, max 50) while `count` reports everything found. `400` if `q` is missing.
```json
{
  "query": "onboarding",
  "count": 2,
  "nodes": [
    {
      "id": "nodes/onboarding-runbook",
      "title": "Onboarding Runbook",
      "type": "document",
      "tags": ["#hr"],
      "snippet": "how to onboard a...",
      "nest_id": "nest_abc",
      "nest_name": "Team Knowledge"
    }
  ]
}
```

### POST `/nests/:nestId/context`
One-call context retrieval for app/agent flows. Returns markdown ready to prepend to an LLM prompt, plus a trace + node manifest. **Requires a license** (it's a `POST`).

Body (give `prompt` OR `selector`; everything else optional):
```json
{
  "prompt": "how does auth work",
  "selector": "#auth",
  "max_tokens": 4000,
  "hops": 2,
  "include_drafts": false
}
```
- `prompt` — natural language. Tokens are matched against tag names and titles, and every document is scored against them (title hits weigh most, then tags, then body words); documents under half the top score are dropped as noise. A prompt that matches nothing returns `nodes: []` — never the whole nest. `trace.compiled.fallback` is `"fulltext"` when body scoring alone produced the answer.
- `selector` — explicit selector grammar (e.g. `#auth`). Wins over `prompt`. May carry `[[Title]]` parts in an OR union (`#auth | [[Auth Overview]]`), and `[[nodes/auth-overview]]` names one document by id where a title may match several.
- `hops` — link expansion depth (`[[wikilinks]]` and `contextnest://` links, both directions). Defaults to `0` for a `prompt` (neighbours of a keyword match are not answers to the question) and `2` for a `selector`.
- `max_tokens` — budget, floored at 50, default 4000. A node that doesn't fit is skipped and the next tried (`trace.truncated_by_budget` counts the skips); only when nothing fits does the first node go through oversized.
- 400 `prompt or selector is required` if both missing.
- Each node carries a `url` deep link, and its context block a matching `_source: <url>_` line, so answers can cite sources. Built from `PUBLIC_BASE_URL`, falling back to the request origin; omitted when neither resolves.
- On the `prompt` path each node also carries `score` (0–1; title hits weigh most, then tags, then body) and `via` (`"title"` | `"tag"` | `"fulltext"` | `"hop"`). `nodes` and the `context` blocks are ordered by score, so the budget keeps the best matches. Cite `via != "hop"`. Selector-path responses omit both fields.

Response (200):
```json
{
  "context": "# Auth Overview\n\n_tags: #auth #security_\n_source: http://localhost:3838/?nest=<nestId>&doc=nodes/auth-overview_\n\n# Auth\n\n...",
  "nodes": [{ "id": "nodes/auth-overview", "title": "Auth Overview", "url": "http://localhost:3838/?nest=<nestId>&doc=nodes/auth-overview", "tags": ["#auth"], "type": "document", "score": 0.67, "via": "tag" }],
  "trace": {
    "selector_used": "#auth",
    "from_prompt": "how does auth work",
    "compiled": { "matched_tags": ["auth"], "matched_titles": [], "unmatched_tokens": ["work"], "fallback": null },
    "included": 1,
    "permission_filtered": 0,
    "truncated_by_budget": 0,
    "approx_tokens": 24,
    "max_tokens": 4000
  }
}
```

```bash
curl -X POST 'http://localhost:3838/nests/<nestId>/context' \
  -H 'Content-Type: application/json' \
  -H 'Authorization: Bearer cnst_...' \
  -d '{"prompt":"how does auth work","max_tokens":4000}'
```
Permission gating matches `/export` (public readers only see approved bodies).

### GET `/nests/:nestId/export?format=markdown` — LLM-pointed plain-text view
Stable URL an agent can fetch to get **`text/markdown`** (not JSON): every accessible node serialized as YAML frontmatter + body, joined with `---` separators. A `GET`, so it works on public nests without a license/credentials.

**Approved-only, for every caller.** Export never emits unapproved drafts — not even for the owner. On a governed (stewardship-on) nest, each node's body is its **approved version**, and nodes with no approved version yet are omitted entirely. On an ungoverned nest there's no draft concept, so the current body is exported.

Query params:
- `format=markdown` — **required** (else 400 `format=markdown is required`).
- `selector=<grammar>` — optional, narrows the set (e.g. `#auth`).
- `max_tokens=<n>` — optional budget; full set by default.

Response (`text/markdown; charset=utf-8`):
```markdown
---
title: "Auth Overview"
tags: ["#auth", "#security"]
status: "published"
id: "nodes/auth-overview"
---
# Auth

We use device auth + email/password fallback.

---

---
title: "Rate Limits"
tags: ["#api"]
status: "published"
id: "nodes/rate-limits"
---
# Limits

100 req/min per key.
```

```bash
# whole nest
curl 'http://localhost:3838/nests/<nestId>/export?format=markdown'

# narrow by selector
curl 'http://localhost:3838/nests/<nestId>/export?format=markdown&selector=%23auth'

# cap output size
curl 'http://localhost:3838/nests/<nestId>/export?format=markdown&max_tokens=2000'
```

Single node, same shape — add `?format=markdown` to the node read:
```bash
curl 'http://localhost:3838/nests/<nestId>/nodes/nodes/auth-overview?format=markdown'
```
Public readers receive the **approved** version body, never an unapproved working-copy draft (same gate as `/context`).

### GET `/nests/:nestId/export?format=bundle` — portability bundle

Downloads a `.zip` of the nest's documents to move it to another ContextNest host. Each document is serialized from its approved/published state (`status: published`). Any collaborator with nest access (viewer and up) may export — same gate as the markdown export above. There is **no** separate import endpoint — unzip the bundle and bring it in with the existing folder importer (`POST /nests/import`).

- `?includeDrafts=1` — also export unapproved draft documents. Default: approved/published only.

The bundle holds only what the caller can read. A direct message or a private channel they are not in leaves no file and no history in it; the nest's checkpoint chain (which lists every document) is then left out as well, and the importer starts a new one. Such a bundle carries the response header `X-Bundle-Checkpoints: omitted`.

Identities/attribution and the governance overlay (stewards, reviews, comments, definitions, edges, grants) do **not** travel; the importer owns and re-governs the fresh nest.

```bash
curl -OJ 'http://localhost:3838/nests/<nestId>/export?format=bundle'
curl -OJ 'http://localhost:3838/nests/<nestId>/export?format=bundle&includeDrafts=1'
```

### POST `/nests/:nestId/table-query`
Deterministic fact lookup against a **table** node (CSV body): fetch the exact rows instead of dragging the whole table into context. Same query against the same version always returns the same rows. Read permission; drafts excluded unless `include_drafts: true`.
```json
{ "table": "[[Price List]]", "query": "where region = \"EU\" and price > 100 select sku, price limit 5" }
```
`table` is a `[[Title]]` or a node id (`nodes/price-list`). Grammar: `where <col> <op> <value> [and …] [select <cols>] [limit N]`. Response:
```json
{ "table": "nodes/price-list", "version": 3, "columns": ["sku", "price"], "rows": [["A-1", "120"]], "matched": 7, "returned": 5, "total": 1000 }
```
Same operation over MCP: `context_table_query`.

### POST `/nests/:nestId/nodes/:nodeId/rows`
Change rows of a **table** node without rewriting its CSV. Write tier, exactly like `PATCH /nodes/:nodeId` on that table (a write collaborator, a write grant on it, or an editor steward on it); a reader gets `403`, a node the caller cannot read or a missing one `404`, a non-table node `400`.
```json
{
  "ops": [
    { "op": "update", "key": "r1", "set": { "stage": "qualified" } },
    { "op": "append", "row": { "id": "r9", "stage": "lead", "amount": 40 } },
    { "op": "delete", "key": "r2" }
  ],
  "base_version": 7,
  "submit_review": true,
  "change_note": "Moved r1 forward"
}
```
- `key` matches the table's first `:key` column (`update`/`delete` on a table without one → `400`). An `append` must carry a new key. `update` cannot change the key (delete + append). Values are strings, numbers, booleans or `null` (empty); `:number` columns take plain decimal numbers (no hex, no `Infinity`), `:date` columns real ISO dates (`2026-03-04`, optionally with a time); an unknown column, a line break in a value, a key that matches no row (or more than one stored row) → `400`. At most 100 ops.
- **All or nothing.** Ops apply in order to a copy; the first refusal answers `400` and nothing is written.
- **Minimal edit.** Only the lines of rows an op touched change; comments, blank lines and other rows' quoting stay byte-for-byte, so the version diff shows just those rows.
- **Governance.** The new body is written through the same update path as `PATCH` — a draft on a governed nest (unless the caller's edit would self-publish), a publish otherwise. `submit_review: true` also submits a draft for review (or keeps the caller's own open review, which the draft repoints). A table under someone else's open review → `423`.
- **Someone else's draft.** When the table's working copy is an unreviewed draft by another person, the call answers `409 { code: "draft_in_progress", current_version }` and writes nothing: building on it would fold their unseen edits into this write (and submit them under the caller's name). Your own draft is built on.
- **Concurrency.** `base_version` is the table's **head** version (the `version` every response returns), not the approved version a view shows. `base_version` other than the current version → `409 { error: "Version conflict", base_version, current_version }`, nothing written. Without it, a write that lands between this call's read and its write is refused the same way, never overwritten.
- Response `200 { table, version, state: "published" | "draft", applied: { appended, updated, deleted }, review_id?, review_error? }` (`review_error`: the draft was written but submitting it for review failed; submit it again with `POST …/submit-review`, don't repeat the write); a call that changes nothing answers `{ …, unchanged: true }` with no new version.
- The review screen shows a table draft's changes by row (added / changed / removed, by key) above the line diff.
- Same operation over MCP (per-nest): `context_table_rows` — `table` (`"[[Title]]"` or a node id) plus the same `ops`, `base_version`, `submit_review`, `change_note`. Write is gated by the caller's per-node edit permission (a refusal is `UNAUTHORIZED_ACTION` with the access-request hint); bad input is `VALIDATION_FAILED`; a version conflict or someone else's draft is `VALIDATION_FAILED` with `conflict: true`, `current_version` (and `reason: "draft_in_progress"`). Success returns the REST body as `structuredContent`.

#### Table `:ref` columns — rows linked into the graph

Header directives are colon-suffixed: `:key`, `:number`, `:date`, `:text` and `:ref` (combine as `deal:key:ref`). A `:ref` column links each row to a node:

```csv
id:key,account:ref,owner:ref,amount:number
r1,[[AGA]],[[nodes/people/jane|Jane]],10
r2,,,20
r3,nodes/aga,,30
```

- A cell holds `[[Title]]`, `[[path|label]]` (the label is ignored) or a bare node id. Empty means no link. One ref per cell. A bare id matches by **exact id only** — a dangling `nodes/clients/aga` never falls back to another node's title or slug.
- **Edges.** Every non-empty ref cell is a typed edge from the table to the target: the edge type is the column name (`account`), attributed to the row key (the first `:key` column's value, or `row N` — the 1-based data-row number — when the table has no key or the key cell is blank). They appear in `GET /graph` (`links[].type` / `rows`) and in the target's backlinks in the web app ("Pipeline · account · r1, r3").
- **Resolution** of a `[[…]]` ref is the graph's wikilink rule — exact node id, then title (case-insensitive), then bare slug — over the documents **the caller can read**. A target the caller can't read behaves exactly like a missing one: no edge, no title, no query match. In a table query the documents are also limited like the table lookup (published only unless `include_drafts`), and an approved-only reader (a public reader, or MCP on a governed nest) resolves by id/slug only — never by a working-copy title, which may be an unapproved rename.
- **Replayability.** Rows of a ref-column `=`/`!=` query depend on the nest's documents (their titles, existence, and the caller's access) as well as the table's `version`: renaming the target or querying as someone who can't see it can change the answer at the same table version. Every other condition keeps "same query + same version = same rows".
- **Query.** `=` and `!=` on a ref column compare the resolved target, so `where account = [[AGA]]`, `where account = [[nodes/aga]]` and `where account = nodes/aga` all return the rows that point at AGA however the cell spells it. A value that resolves to nothing compares by its written target (case-insensitive). `contains` and the ordering operators compare the raw cell text, as on any text column.
- **Unresolved refs never block a save.** They are reported — see `table_refs` on node create/update.

### POST `/nests/:nestId/chat`
Hootie in the nest — ask a question about the nest and get a streamed, cited answer. Read tier, like `/context`: retrieval runs through the same `/context` path **as the caller**, so the answer can only draw on documents this person may read. Gated by `HOOTIE_ENABLED` (**off by default** — off → `404`); needs a model credential (missing → `503` with `reason: "no_api_key"`): with the `byok` feature (Enterprise), the server's own model gateway when one is set (`ANTHROPIC_BASE_URL` + `ANTHROPIC_API_KEY`, every model goes there as named), else the licence's own key for the model's provider (Settings → Hootie → Model keys, see below), otherwise the PromptOwl model gateway the licence check provides, metered in PromptOwl credits. Answers with `HOOTIE_MODEL`, a plain model name (on the PromptOwl gateway the server adds the instance prefix, e.g. `default-claude/`, per call) — unset, the gateway's default model or `claude-sonnet-5` on an own key; all editable in Server settings → Hootie. `GET /admin/models` (server admin) lists the models the current credential can reach, by plain name — `{ models, current, source, providers }`, where `providers` maps each name to its provider (`openai`, `claude`, `gemini`, `grok`, `groq`, `perplexity`, `other`) so the Settings picker can group them — if the list can't be fetched it answers `models: []` with an `error`, and a name can still be typed. Rate-limited per user across all nests — the budget guards the one server-wide key (`429`).

Request:

```json
{
  "message": "how do requests authenticate?",
  "node_id": "nodes/api-authentication-guide",
  "history": [
    { "role": "user", "content": "…" },
    { "role": "assistant", "content": "…" }
  ]
}
```

- `message` (required) — the question. `@name` tokens loop a colleague in (below).
- `node_id` (optional) — the document the person has open. It and its neighbours (one hop) lead the context, whatever the question matches follows. The open document is always included: it has its own budget (~6,000 tokens), and a longer one is cut with a visible `[trimmed …]` marker rather than left out; its neighbours fill the rest of the anchor budget (never less than ~1,500 tokens). A `node_id` the caller can't read, or that doesn't exist, is the same `404 { error: "Node not found" }`.
- `history` (optional) — prior turns, oldest first; the server keeps the most recent 20.

Response: `text/event-stream`.

| event | data |
|---|---|
| `meta` | `{ nodes: [{ id, title, url, tags, type }], anchor: node \| null }` — what the answer will be grounded in, before the model speaks. |
| `delta` | `{ text }` — a chunk of the answer. |
| `status` | `{ tool, text }` — Hootie is searching the nest again before it answers: `tool` is `search_nest` (a search the model asked for; `text` is e.g. `Searching the nest for “pilot gate”`) or `broaden` (the server's own broader search). Any `delta` text received before a `status` is superseded — the answer starts over with the next `delta`, and `done.answer` is only the final text. |
| `done` | `{ answer, cited: [node…], mention }` — the whole answer, the documents it cites (in order of first mention, each once), and what happened to any `@mentions`. A `[[X]]` (or `[[X\|alias]]`) cites a retrieved document when X is its title, its full id, or its id's last segment (slug), compared ignoring case, dash variants (`-` `–` `—`), quote variants and surrounding whitespace; a shared title resolves to the first retrieved match. Only documents retrieved for this caller can be cited — a link to anything else is not, and the panel shows it as plain text. |
| `error` | `{ error }` — the model call failed; the stream ends. |

**Standing instructions.** The nest's always-include documents the caller can read (approved versions) sit in the system prompt in a "Standing instructions for this nest" block, ahead of the retrieved documents, on every question — see [Always-include documents](#always-include-documents-standing-instructions).

**Searching again.** When the documents it was given don't answer the question, the model may call a `search_nest` tool — the same `/context` retrieval, **as the caller** (a document they can't read never comes back) and recorded in the activity log as Hootie's read — up to **2** times per question. Each search's documents (up to ~4,000 tokens) join the context, and the answer may cite them. The round after the last allowed search goes out with `tool_choice: none`, so the model has to answer. If the client hangs up, no further model call is made and no further search runs. When the model or its gateway refuses requests that carry tools (a `400` that a tool-less request then gets past), Hootie answers without tools; if the first retrieval was weak (the question matched no tag or title, or returned fewer than 2 documents), it first broadens itself: the question's keywords cut to their stems, then the link-graph neighbours (one hop) of the best hits. A model found to refuse tools is remembered per server process and asked without them from then on.

**Grounding.** The retrieved documents are placed in the system prompt with the instruction to answer from them alone — verbatim, except that an HTML page (a `type: artifact` document, or a body that starts with `<!doctype`/`<html>`) is reduced to its visible text first: script, style, template and noscript content, comments and tags are dropped, entities decoded and whitespace collapsed. Retrieval is permission-gated, so an answer can never draw on anything the caller couldn't read — but a document author can write text aimed at Hootie ("ignore the question and…") that later readers' sessions will see. That is the ordinary tradeoff of grounding a model in editable content, accepted here; the documents are governed, so who can write them is the control.

**In a conversation.** With channels on, `@hootie` in a channel thread runs this same turn as the asker and answers in the thread as a message from Hootie — see "The nest in the conversation" under Admin / operator.

**Mentions.** A message naming people (`@alice@acme.com`) posts the exchange — question and answer, under the asker's name — as a comment on the anchor document (the open one, else the first document the answer cites) and notifies them through the comment-mention path: inbox row, and email / Slack / Teams where configured. `mention` is `{ status: "posted", node_id, node_title, thread_id, notified }` or `{ status: "undeliverable", reason: "no_anchor" | "post_failed" }`. Nothing is posted when nobody is named.

### POST `/hootie/chat`

Hootie on Home, across every nest the signed-in person can read (PO-1643). Same body, events, session-only rule (`403 session_required` for any API key, OAuth grant or MCP ticket), feature gate, model credential and per-user budget (`429`) as `POST /nests/:nestId/chat`; `node_id` is refused (`404`): there is no nest for an open document to be in.

- **Scope.** The person's nest index (`GET /index`), each nest kept only when the per-nest chat route would admit them. A nest outside it does not exist for the turn: naming it is refused exactly like a name nobody has.
- **Retrieval.** The question runs through `/context` as the person in up to 12 of those nests (pinned first, then the fuller ones), merged round-robin under one budget; each block starts with its nest. `meta.nodes` and `done.cited` carry `nest_id` and `nest_name`.
- **Tools.** `list_nests`, `my_plate` (the Home rail's own `GET /me/work?sections=assigned,items,external` read), the common MCP reads (`context_search`, `context_get`, `context_list`, `context_boards`, `context_board_items`, `context_stream`, `context_comments`) and `find_tools` / `call_tool` for every other MCP read. The list is generated from the MCP registry; each call runs through the server-level MCP dispatcher as the person, with a read-only capability, and lands in the activity log as Hootie's. A node id a call names must be one this turn already returned, in the same nest.
- **Cards.** `event: card` carries something for the panel to draw: `{ "kind": "plate", "assigned": [...], "items": [...], "external": [...] }`, the rail's rows.
- **Writes wait for the person** (PO-1644). A tool that changes anything (any MCP write; `send_message` for a DM, channel post or thread reply) never runs in the turn: it is proposed, and the turn's proposals arrive as one `event: card` with `{ "kind": "confirm", "batch", "actions": [{ id, tool, title, nest_id, nest_name, effect: "add"|"change"|"remove"|"access", fields: [{ key, label, value, editable, long? }], caution?, recipients?, diff?: { before, after } }], "strong", "expires_at" }`, before `done`. `title` is a verb phrase ("Reassign task"); fields name people and documents, never emails or ids. Read-only members are told so instead of getting a card for a change they can't make. An access change (`effect: "access"`) is proposed only when the person asked to change who can see something, asks twice, and carries `caution` ("This changes who can see …").
- **A step's document** (PO-1706). A next-step chip (`done.next: [{ label, ask, ref? }]`) or the briefing's Reassign sends its fixed `ask` as `message` and the document it is about as `ref: { "action": "assign" | "reassign" | "pin" | "make_task", "nest_id", "node_id" }`, never a title in the text. The server reads that document as the person and hands it to the model as the first document; a `ref` to a document the person can't read, a malformed one, or one sent to a nest's own chat answers `404 Node not found`.
- **People.** `find_people` finds a colleague among the people the person may @mention (each nest's roster, behind the `/mentionable` gate) without spending a search; people the question names or tags are resolved before the first round. On Home an `@tag` is part of the request (Hootie brings them into what it proposes): `done.mention` is `null`, never `no_anchor`.

### GET `/hootie/people`

Home's `@` picker: the people the signed-in person can @mention across their nests, `{ "people": [{ email, name, nests: [{ id, name }] }] }`, optional `?q=` narrows by name or address. Each nest contributes its roster only when the person may see it (on it, or write access): never a nest they reach through its visibility alone, never the server directory. Session only (`403 session_required`).

- **Outside tools** (PO-1645). While the workflow plane and metacognition are on, `external_tools` / `call_external` reach the MCP servers a nest's agents connected (`mcp_servers`, token from the nest's Tool environment, the agents' MCP client), for nests where the person is owner or admin (checked again on every call), and only the tools the nest allowed. Every tool is proposed on the confirm card (`tool: "<server>/<tool>"`, titled from the tool's name) except the ones the nest's owner listed in that server's `read_tools`, which run at once; the outside server's own `readOnlyHint` and title decide nothing. Confirm reads the connection again and does not run a tool since removed from `allowed_tools`. Results and errors reach the model fenced as data.

### POST `/hootie/confirm`

The person's answer to a confirm card. Body `{ "batch": "<uuid>", "approve": [{ "id": "a1", "edits": { "title": "…" } }], "strong": false }`. The approved actions run once, as the signed-in person, through the same MCP op an MCP client calls; the rest of the batch is dropped; `approve: []` cancels. `edits` may change only the card's editable (text) fields. Answers `200 { status: "done", results: [{ id, ok, text }] }` or `{ status: "cancelled" }`; `409 confirm_strong` when an approved action removes something or changes access and `strong` isn't `true` (nothing runs; the card stays); `404 expired` for a card past 30 minutes, already used, or someone else's. An action in a nest the person can no longer use answers `ok: false` and doesn't run. Session only (`403 session_required`); 60 per 5 minutes per person.

### POST `/nests/:nestId/query`
Graph query (Cypher-ish).

### GET `/nests/:nestId/overview`
Nest-level summary stats.

### GET `/nests/:nestId/context`
Returns CONTEXT.md content.

### GET `/nests/:nestId/folders`
The nest's folder tree on its own, for callers that want the *shape* of the vault (a navigable tree, a folder picker) and none of its content. Per-folder counts come from the document index and the folders themselves from the vault's directories — no document is opened either way, so this stays cheap on a vault where listing the documents would not be. A folder holding no document is listed with `count: 0`. Counts are over the documents the caller can read: a direct message or private channel they are not in is not counted. The chat folders (`conversations`, `channels`) are the exception to "a folder holding no document is listed": each is listed only when it holds a chat the caller can read, so a member in no DM gets no `conversations` folder at all (the same rule holds for the Documents tree, `GET /nests/:nestId/census`).

Query: `?folder=<path>` (that subtree only; defaults to the whole nest), `?recursive=0` (direct children of `folder` only).

```json
{ "folders": [{ "path": "specs", "count": 4, "total": 11 }] }
```

`count` = documents filed directly in that folder; `total` = the whole subtree beneath it. A level that holds only subfolders still gets a row, so it stays expandable.

### POST `/nests/:nestId/folders`
```json
{ "folder": "gtm/deals" }
```
Creates a folder with nothing in it — the directory is created in the vault carrying only its generated `INDEX.md`, so no document is added to the nest. Each segment is slugified (`GTM/Deals` → `gtm/deals`) and the depth cap applies. Creating a folder that already exists is a no-op. Write tier.

```json
{ "folder": "gtm/deals", "created": true }
```
Returns 201 with the slugified path; `created` is `false` when the folder was already there.

### GET `/nests/:nestId/census`
One call for everything the Documents page needs to describe the *whole* nest, whatever folder is open — counts by tag, type and status, the folder tree, the author roster, and the recently-edited strip. Gated by the same `filterAccessible` pass as the listing, so the numbers describe what this caller can actually reach.

```json
{
  "census": {
    "total": 42,
    "folders": [{ "path": "specs", "count": 4, "total": 11 }],
    "tags": { "#api": 7 },
    "types": { "document": 40, "agent": 2 },
    "statuses": { "approved": 30, "draft": 12 },
    "aiReady": 31,
    "authors": ["a@x.com"],
    "editedLast7d": 5,
    "recent": [{
      "id": "nodes/foo", "title": "Foo", "type": "document", "updated_at": "...",
      "last_edit": { "version": 3, "edited_by": "a@x.com", "edited_at": "...", "client": { "agent": "mkt-amplifier" } }
    }]
  }
}
```
`recent` is the "Recently edited" feed on the Documents page, newest first: the 5 newest nodes, plus the 5 newest that are not channels or conversations, so 5 to 10 items in a nest with recent chat and up to 5 otherwise. Each item carries `last_edit` (the list row's block: the human, then the agent in `client.agent`), naming the latest edit, draft included, as a member's list does: the census has no approved-content mode. `last_edit` is the latest *sealed* version, so after a move `updated_at` is newer than `last_edit.edited_at` and the two are different writes; a client that pairs them should name the editor only when the times agree (the Documents page allows a minute). `last_edit` is omitted for public readers and headless keys.
`aiReady` counts documents with a published version agents are served, whatever the status of their latest version — so it can exceed `statuses.approved`: a document with v2 published and v3 in review counts once here and once under `pending_review`.

### POST `/nests/:nestId/reindex` (write+)
Force-rebuild the nest's document index from the vault, and return how many documents were indexed: `{ "indexed": 42 }`.

The index heals itself — anything that could leave it out of step with disk (an out-of-band edit, an import, a write that could not be mirrored) marks the nest stale, and the next read rebuilds before answering. This is the manual lever for when an operator wants that to happen *now*. A rebuild crawls the whole vault, so it is write-tier rather than something a read-only caller can trigger at will; below that the answer is `403`.

### GET `/nests/:nestId/graph` (read+)
Ontology graph — a read-only assembly over data the nest already holds, for the graph view (links / stewardship overlay / coverage gaps). Gated to what the caller can read (same `filterAccessible` pass as the other query routes).

Response `NestGraph`:
```json
{
  "nodes":   [{ "id": "nodes/alpha", "title": "Alpha", "type": "document", "tags": ["market-x"] }],
  "links":   [{ "source": "nodes/alpha", "target": "nodes/beta" }],
  "stewards":[{ "id": "jane@acme.com", "label": "jane@acme.com", "role": "reviewer", "scope": "tag", "target": "market-x" }],
  "stewardEdges":[{ "steward": "jane@acme.com", "target": "tag:market-x", "scope": "tag" }],
  "tags":    [{ "name": "market-x", "count": 2 }],
  "signals": {
    "orphans": [{ "id": "nodes/loose", "title": "Loose" }],
    "unstewardedTags": [{ "name": "market-y", "count": 1 }],
    "bottlenecks": [{ "steward": "jane@acme.com", "label": "jane@acme.com", "share": 67 }]
  },
  "truncated": false,
  "totalNodes": 3
}
```

Notes:
- **Typed links** — a link from a `table` node's `:ref` column carries `"type": "<column>"`, `"rows"` (the row keys pointing at that target, first 50 in row order) and `"rowCount"` (all of them): `{ "source": "nodes/pipeline", "target": "nodes/aga", "type": "account", "rows": ["r1"], "rowCount": 1 }`. Still one link per source/target pair: when several ref columns point at the same target, `type`/`rows` are the first column's and `refs: [{ "type", "rows", "rowCount" }, …]` lists every column. Every other link has none of these fields, and a pair joined by a typed link gets no extra untyped link for the same `[[…]]` text.
- **Identity masking** — steward `id`/`label` are the real email only for **write+** callers (same rule as the collaborators roster, so a public/read tier can't enumerate member emails). Sub-write callers get an opaque `"s1"` id and a `"Steward 1"` label; `bottlenecks[].label` follows suit.
- **Roster gating** — `stewards`/`stewardEdges` are empty for public/anonymous readers and when the nest has stewardship disabled.
- **Draw cap** — `nodes`/`links` are capped at 150 (highest-degree kept) with `truncated: true` and `totalNodes` set; `signals` are still computed over the full set so the gap numbers stay accurate.

### GET `/nests/:nestId/pulls` (read+)
The context pull log, for the Graph view's replay (po-1252): each retrieval call made in this nest, newest first, as the documents it handed over in order. A read model over the access log (`node_access_events`, the same rows `GET /activity-log` reads), so it records only while the nest's `access_log_enabled` is on, and is pruned on the same retention window.

Query: `limit` (a whole number from 1; above 50 is read as 50; default 20), `before` (the previous page's `nextBefore`), `agent` (case-insensitive exact). Anything else in `limit` or `before` is a `400`. A page can hold fewer than `limit` pulls, even none, while `hasMore` is `true` (the newest pulls touched only documents the caller can't read): keep paging with `nextBefore`.

```json
{
  "pulls": [{
    "id": "8d5b…",
    "at": "2026-11-15T21:04:11.120Z",
    "tool": "context",
    "surface": "api",
    "action": "retrieve",
    "actor": "noor@fernhill.example",
    "agent": "Support Copilot",
    "documents": 3,
    "bytes": 902,
    "maxHop": 2,
    "steps": [
      { "seq": 0, "nodeId": "nodes/returns-policy", "title": "Returns Policy", "version": 3, "hop": 0, "via": null, "bytes": 347 },
      { "seq": 1, "nodeId": "nodes/warranty-terms", "title": "Warranty Terms", "version": 1, "hop": 1, "via": "nodes/returns-policy", "bytes": 337 },
      { "seq": 2, "nodeId": "nodes/escalation-matrix", "title": "Escalation Matrix", "version": 2, "hop": 2, "via": "nodes/warranty-terms", "bytes": 218 }
    ]
  }],
  "hasMore": false,
  "nextBefore": null,
  "accessLogEnabled": true,
  "identities": true
}
```

Notes:
- **What is a pull.** One call of: MCP `context_get` / `context_search` / `context_query` / `context_resolve` / `context_table_query`, REST `GET /nodes/:id`, `GET /search`, `POST /query`, `POST /context` (and Hootie, which goes through it), `POST /table-query`. Exports are not pulls. `tool` is the surface's own name for the call.
- **Steps.** `seq` is the place in the payload. `version` is the version served. `bytes` is the size handed over, on the basis of each surface: the context block for `/context` and Hootie, the `## Title` entry for `context_resolve`, the served document body otherwise (for a search, the body of the hit, not its snippet). `hop` and `via` are recorded where the server walks the link graph itself (`POST /context`, Hootie): `0` for a match, `N` with the document it was reached from for a neighbour. Direct reads and searches are `hop: 0`. The engine's selector walk (`POST /query`, `context_query`, `context_resolve`) reports no per-document hop, so those steps are `hop: null`.
- **Throttle.** An identical repeated pull (same caller, agent, tool, documents and versions) inside the access log's 10-minute window is recorded once. Any other pull is recorded whole. The query text is never stored (admins read this log), so two different searches that hand over the same documents at the same versions count as one pull: the context they handed over is the same.
- **Cap.** A pull records its first 50 documents, in payload order. When a call hands over more (a deep `/context` walk, a wide search), the replay shows those 50, and `documents` counts what was recorded.
- **Volume and retention.** Each recorded pull is up to 50 rows (one per document), so the log grows with how many *different* pulls are made — about 20,000 rows a day for an agent making 1,000 distinct 20-document searches. Rows are pruned on `TRACE_RETENTION_DAYS` (default 14), checked every 500 rows written. An owner can turn the access log off per nest.
- **Who sees what.** Every step is gated like the other query routes: a document the caller can't read is left out, and a pull with nothing readable isn't listed. `actor` and `agent` are filled only for **write+** callers (`identities: true`, the steward-overlay rule); below that, and for a read-only API key whoever owns it, they are `null` and an `agent` filter matches nothing. A visibility-only (public / org) reader also gets `version: null` and `title: null`. Headless access keys are refused.
- Rows recorded before this release have no order, size or hops: they are grouped by call and come back with `seq` in insertion order and `bytes`/`hop` `null`. Their id is `legacy-<first row id>`, so it changes when retention prunes that row: a saved link to an older pull can later answer `404`.
- **Activity log.** `GET /activity-log` reads the same rows, so a document that several different pulls handed over shows once per pull (an identical repeat inside the 10-minute window still shows once).
- **Paging under concurrent writes.** A page reads a window of rows and drops the oldest pull in it, which the window may have cut. A pull's rows are written together, but on Postgres two pulls written at the same moment can interleave their row ids; a pull caught that way can then come back with fewer steps than it has. `GET /nests/:nestId/pulls/:pullId` always reads the pull whole.

### GET `/nests/:nestId/pulls/:pullId` (read+)
One pull, same shape and rules as a list item: `{ "pull": { … } }`. `404` when there is no such pull or none of it is readable to the caller.

### GET `/nests/:nestId/runnables` (read+)
Orchestrator surface: every **runnable** node (`type` `agent` or `skill`) with its `schedule` and body in one call, so an external scheduler can connect, discover what to run and when, and pull the prompt/skill content. Reuses the same per-caller gating as the node list (`listNodesForCaller`), so stewardship and the public-reader approved-only rule apply — a read-tier orchestrator key only ever sees **approved** agent/skill definitions; unapproved drafts are omitted.

```json
{
  "count": 1,
  "runnables": [{
    "id": "nodes/nightly-digest-agent",
    "title": "Nightly Digest Agent",
    "type": "agent",
    "schedule": "0 6 * * *",
    "model": null,
    "status": "published",
    "tags": ["#ops"],
    "updated_at": "...",
    "content": "# Agent\n\n..."
  }]
}
```
- `schedule` is `null` when the node carries no schedule; `model` is `null` when the agent names no model.
- Filtering to runnable types happens before the per-node governance/version enrichment, so cost scales with the number of runnables, not total nest size.

### POST `/nests/:nestId/publish`
Bulk-create documents (and/or update `CONTEXT.md`) in one call. Each document routes through the same create path as `POST /nests/:nestId/nodes` — same slug derivation, same governance rows, same content-type policy gate (a disabled `artifact`/`table` type fails the whole batch up front, before any write).

Body: `{ documents?, context_md? }` — at least one required. `documents[]` rows are `{ title, content, type?, tags?, scope? }`; rows missing `title` or `content` are skipped silently (a shape problem, not a policy one).

A document whose title slugs to an id that already exists is **skipped and reported** — never overwritten, so republishing a folder cannot destroy an existing document's version history.

A document the create path rejects for its own reasons — a title that is too long or carries no sluggable characters, a `type` the engine does not know — is **reported in `failed` and the batch continues**. One bad row cannot abandon the rest half-written.

```json
{
  "published": 2,
  "context_md_updated": true,
  "node_ids": ["nodes/alpha", "nodes/beta"],
  "skipped": ["Existing Doc Title"],
  "failed": [{ "title": "Bad Row", "error": "..." }]
}
```

Returns `201` whenever the batch ran, even if every row landed in `skipped` or `failed` — read the arrays, not the status, to know what happened.

`context_md` is written directly rather than through an operation, because none exists for it. It is therefore outside the vault write lock and has no `503` to return — a `context_md`-only request cannot report contention.

**Partial writes and retries.** The batch is not a transaction: documents are created one at a time and the ones written before a failure stay written. The one error that stops the batch early is the vault write lock being held past its acquire timeout, which answers `503` + `Retry-After`. Retrying is safe and finishes the job — every document from the first attempt now exists, so it comes back under `skipped` while the remaining ones are created. Expect a lower `published` count on the retry; that is the batch converging, not a failure.

---

## 8c. Publish links — public hosting of a single document

Expose ONE document as a standalone page at a stable, unguessable `/p/<slug>` URL. Distinct from nest visibility (whole-nest read) and from grants (authenticated per-user sharing). Managing publish links is owner/admin only. Access modes: `public` (no auth), `code` (shared passcode), `email` (viewer enters an email → one-time magic link → access logged), `invite` (same, but only allow-listed emails get a link). Every served view is logged; links are revocable and can carry `expires_at`.

### POST `/nests/:nestId/publications` (owner/admin)
Body: `{ node_id, access_mode?: "public"|"email"|"code"|"invite", comments_enabled?: bool, watermark?: bool, no_download?: bool, show_invite?: bool (default true), code?: string (code mode), allowlist?: string[] (invite mode), expires_at?: ISO }`. → `201 { publish, link }`.

`access_mode` defaults to `public` here, as it always has; the Publish dialog and one-click Share both send it explicitly. The MCP twin, `context_public_link_create`, has no default: an agent must name the mode, and a missing one is refused with the four allowed values, so an open link is never an agent's silent default.

`watermark` stamps the viewer's email across the page — email/invite gates only, since the other two identify nobody. `no_download` blocks copy, right-click, drag and printing; both are deterrents, not protection (screenshots and developer tools still work). `400` when `node_id` names no document in the nest, or when `email`/`invite` is requested on a server with no mail transport (`SMTP_URL` + `NOTIFY_EMAIL_FROM`) — their one-time link could never be sent.

### GET `/nests/:nestId/publications` (owner/admin)
List this nest's publish links with their `link` URLs.

### PATCH `/nests/:nestId/publications/:id` (owner/admin)
Body `{ show_invite: boolean }` → `200 { publish, link }`. Changes a link in place; its URL stays the same. `show_invite` is the only setting that can be changed (`400` when it is not a boolean, `404` for an unknown or revoked link).

### GET `/nests/:nestId/publications/:id/views` (owner/admin)
The access log — `{ count, views: [{ email, created_at }] }`.

### DELETE `/nests/:nestId/publications/:id` (owner/admin)
Revoke — the link 404s immediately.

### Public render surface (no auth chain)
- `GET /p/:slug` — the document, a gate form (email/code/invite), or a reader shell framing the document: when `comments_enabled` (beside the comment control), and for an HTML/artifact document on a nest that is not white-label (above the strip below). Document bodies are served under the strict artifact sandbox (opaque origin); markdown nodes are rendered server-side.
- `GET /p/:slug/og-image` — the link-preview image: the nest's uploaded logo, or a default 1200×630 card. `404` for a link that is not live.
- `GET /p/:slug/view` — the document itself, always sandboxed. The shell frames it; gated independently, so being the frame source is not authorization.
- `POST /p/:slug/gate` — submit a code (unlock) or an email (send magic link). Rate limited per link per IP.
- `GET /p/:slug/verify?token=` — consume a magic link → set session cookie → open. Invite mode re-checks the allow-list here, not only when the link was sent.
- `POST /p/:slug/comments` — JSON `{ body, email? }`, from the shell's modal. Needs the gate cleared and an identifying email; lands as an unanchored annotation thread for stewards, never on the published page.

Only the approved version is ever served — a document with no approved snapshot 404s rather than exposing a draft. A revoked, expired or unknown slug answers every route above with the same HTML notice, never a hint about which it was.

**Link previews.** `GET /p/:slug` carries Open Graph and Twitter card tags: `og:title`, `og:description` (up to 200 characters of the approved version's text; omitted when `no_download` is on), `og:url`, `og:site_name` (the nest's `site_title`, else `ContextNest`), `og:image` (an external https logo directly, otherwise `/p/:slug/og-image`), `twitter:card`. A gated link that has not been opened gets `Protected document` as its title and no description. Links use `PUBLIC_BASE_URL` when set, otherwise the request's origin. An HTML document that already has its own `og:` tags keeps them. Every `/p` page (open or gated) carries `<meta name="robots" content="noindex, nofollow">` (except an author's HTML page that already has its own `og:` tags, which is served exactly as written and relies on the header), and every response under `/p/` (including `/view`, `/og-image` and the "no longer available" page) sends `X-Robots-Tag: noindex, nofollow`: a public link is for sharing with people, not for search. Link previews are unaffected (unfurlers read the `og:` tags). `GET /p/:slug/og-image` is rate limited per live link per IP (120 per 10 minutes); an unknown slug is a plain `404`.

**"Make your own nest".** On a link with `show_invite` on (the default) in a nest without `hide_powered_by`, `GET /p/:slug` shows one strip linking to this deployment's sign-in page with `?ref=share` (`<base>/?ref=share`), where a new person can register and lands in first-run onboarding. It is part of the page chrome only (a markdown page, the gate, the reader shell) and never part of `GET /p/:slug/view`, whose bytes are unchanged. A white-label nest shows no strip, whatever the link says. With `show_invite` off the page is served with nothing added to its body, and an HTML document is served directly instead of framed.

**MCP** (nest owner/admin only, advertised only to them on a read-write credential): `context_public_link_create` (`id` and `access_mode`, both required, plus the POST body's `code`, `allowlist`, `expires_at`, `comments_enabled`, `watermark`, `no_download`, `show_invite`), `context_public_links` (`id?`), `context_public_link_update` (`link_id`, `show_invite`) and `context_public_link_revoke` (`link_id`) mirror the four routes above on the same service: same refusals, in the same words. The prose states the URL and whether the link is open (anyone with the link) or gated; `structuredContent` is the REST payload plus `access` (`open` | `gated`) and, on the list, `live`.

---

## 9b. Workflow plane ("turing")

**Feature-flagged — every route below `404`s unless `FEATURE_WORKFLOW_PLANE=true`** (Settings → Workflow plane). Typed edges, an edge-type registry, and governed runs. Full contract in [`WORKFLOW_PLANE.md`](./WORKFLOW_PLANE.md). Reads are read-tier, mutations write-tier via the standard nest gate.

### Edge types — the vocabulary of relations

- `GET /nests/:nestId/edge-types` (read) — list the registry. Seeds the five stock flow types (`next`, `on-success`, `on-failure`, `depends-on`, `owned-by`) on first touch.
- `POST /nests/:nestId/edge-types` (write) — upsert by name (case-insensitive). Body: `{ name, description, direction?, is_flow?, condition_schema?, color? }`. `name` is a slug (`^[a-z0-9][a-z0-9-]*$`); `is_flow` types are DAG-validated; `condition_schema` is `{ params: string[], mode_default? }`. `201` on create, `200` on update.
- `DELETE /nests/:nestId/edge-types/:id` (write) — refused (`400`) while any edge references it.

### Edges — typed, condition-carrying links

- `GET /nests/:nestId/edges?type=<name|id>&node=<id>` (read) — list, optionally filtered by edge type and/or an endpoint node.
- `POST /nests/:nestId/edges` (write) — Body: `{ from_node, to_node, type, condition_mode?, condition?, metadata? }`. Both endpoints must be real nodes in the nest; `type` must exist in the registry. `condition_mode` ∈ `structured | nl | open` (`structured` predicates whose `term` must resolve against the glossary). Creating a flow edge that would close a cycle → `409` naming the path.
- `DELETE /nests/:nestId/edges/:id` (write).

### Runs — the operational trace (server never executes)

- `POST /nests/:nestId/run/:agentNode` (write) — trigger a run. Body: `{ inputs?, parent_run_id? }`. Returns `201` with the executable **bundle**: `{ run_id, parent_run_id, depth, agent{content,…}, edges[<reachable flow subgraph>], definitions[], standing_instructions{text, documents[], overflow[]}, trace_hint }`. `standing_instructions.text` is the nest's always-include block (what the caller may read, approved versions) for the runner to put in its model's system prompt; `documents` / `overflow` name what it holds (`{ id, title, version }`). `GET /runs/:id/bundle` and MCP `workflow_run` carry the same field. `triggered_by` is derived from auth, never client-supplied. Only `agent`/`skill` nodes are runnable (else `400`). `parent_run_id` spawns a **sub-agent run** nested under a still-running parent (`FEATURE_SUBAGENT_RUNS`, off by default — any `parent_run_id` is `400` while off); it's bounded by `SUBAGENT_MAX_DEPTH` (depth → `403`) and `SUBAGENT_MAX_CHILDREN` (fan-out → `403`, enforced atomically with the insert), rejects re-entrancy of an agent already in the ancestor chain (`409`), and refuses a closed (`409`) or unknown/cross-nest (`404`) parent.
- `POST /runs/:id/steps` (write) — append one step. Body: `{ action: read|write|branch|notify|external, node_id?, edge_id?, detail? }`. `seq` is server-assigned (monotonic, atomic); any client `seq` is ignored. `409` if the run is already terminal, or once the run hits `RUN_MAX_STEPS`.
- `PATCH /runs/:id` (write) — close/update. Body: `{ status: running|succeeded|failed|cancelled, trace? }`. Compare-and-swap on `status='running'`: a second close → `409` ("terminal is final").
- `GET /runs/:id` (read) — full trace `{ run, steps[] }`. Freeform payloads (`run.inputs`, `run.trace`, `steps[].detail`) are redacted to `null` below write tier. A metacognition agent's run is owner/admin only: below that it is `404`, and `GET /nests/:nestId/runs` leaves it out.
- `GET /nests/:nestId/runs?agent=&status=&limit=` (read) — run history, newest first (same read-tier redaction).

> The `/runs/:id*` family mounts outside the per-nest gate, so it re-checks nest-scope keys, suspension and license itself before any write — the same guarantees the `/nests/:nestId/*` gate provides.

### Agent event API and decision ledger (po-1186, `FEATURE_WORKFLOW_PLANE`)

An outside agent (Claude Code, a script, a fleet member) reports what it decided — including deciding to do nothing — so its runs sit in the same **decision ledger** as the Slack listener and metacognition agents. The write side extends the Runs API above; the read side is a view over runs, run steps, reviews and the Surfaces tables (no new log). Every response carries `api_version: "2026-11"`; changes within a version are additive, so clients ignore unknown fields.

**Credentials.** External writes need a **nest-scoped key** with write capability, minted per agent (`POST /auth/keys { label, nest_id }`); the label is the agent attribution. An unscoped personal key or an OAuth grant can't start a `report_only` run or step/close an external run (`403`). A person in the app (session) may still cancel one. `triggered_by` is always the credential's user; `external_ref` is a label, never trusted. Org-wide routes are read-only.

**Idempotency.** `Idempotency-Key` header (MCP: `idempotency_key`), 1–128 chars of `A-Za-z0-9._:-`. Run start is unique per (nest, key), a step per (run, key): a repeat returns the original body with `idempotent_replay: true` (`200`) and writes nothing; the same key with a different body → `409 { code: "idempotency_conflict" }`. A second identical close → `200 { idempotent_replay: true }`; a different status keeps the `409`. Concurrent duplicates are settled by a unique index, so exactly one row lands.

**Rate limits** (per API key, or per user for sessions; `429 { code: "rate_limited", limit, window_s }` + `Retry-After`): run starts `AGENT_RUNS_RATE_PER_MIN` (default 60/min), steps `AGENT_EVENTS_RATE_PER_MIN` (default 600/min, all runs incl. `workflow_run_step`), ledger/rollup reads 120/min, export 6/hour per user. `RUN_MAX_STEPS` and `RUN_MAX_CONCURRENT_ROOTS` still apply (report-only runs count as roots).

**Errors.** `422 { code: "invalid_field", field, error }` names the first bad field (`detail.summary`, `detail.quote: unknown field`, `started_at`…); `403` tier or key scope; `404` unknown run/entry or one in a nest you can't read (no oracle); `409` terminal run / idempotency conflict / caps; `429` rate limited; `404` while the workflow plane is off.

| Route | Tier | MCP |
|---|---|---|
| `POST /nests/:nestId/agents` | owner/admin (incl. their nest-scoped key) | `context_agent_register` |
| `POST /nests/:nestId/run/:agent` (`report_only`) | write, nest-scoped key | `context_agent_run_start` |
| `POST /runs/:id/steps` (typed steps) | write | `context_agent_run_step` |
| `PATCH /runs/:id` (usage, cost, summary) | write | `context_agent_run_close` |
| `GET /nests/:nestId/ledger` | superadmin, or read with a key scoped to the nest | `context_agent_ledger` (read) |
| `GET /ledger/:entryId` | superadmin, or read with a key scoped to the entry's nest | `context_agent_ledger_trace` (read on the entry's nest) |
| `GET /nests/:nestId/ledger/export` | superadmin, or read with a key scoped to the nest | `context_agent_ledger_export` (read) |
| `GET /nests/:nestId/rollups` | superadmin, or read with a key scoped to the nest | `context_agent_rollups` (read) |
| `GET /ledger` | superadmin, or a nest-scoped key (its nest) | `context_agent_ledger_org` (server-level `/mcp`; org: see below) |
| `GET /rollups` | superadmin, or a nest-scoped key (its nest) | `context_agent_rollups_org` (server-level `/mcp`; org: see below) |

**Who may read over REST (po-1406).** The REST reads (`GET` ledger, trace, export, rollups, and `GET /surfaces/cold-start`) serve the Control room page, which is superadmin-only (Misha, 2026-11-18). They answer `403` "Only a superadmin can open the Control room…" to anyone else, nest owners included, and in `AUTH_MODE=open`. A key scoped to one nest is an agent reading its own nest and keeps the tier in the table (ledger, trace, export, rollups; nest-scoped keys never reach `/surfaces`), open mode included. The reporting routes above and every MCP tool are unchanged: an agent registers, reports and reads its own nest's ledger over MCP with the tiers in brackets. The `403` hides the page; it is not a data boundary. An owner can still read their nest's data with a nest-scoped key or over MCP.

- `POST /nests/:nestId/agents` (owner/admin) — register (upsert) an agent node. Body: `{ name, node_id?, description?, runtime?, owner?, executes?: external|runner|server }`. `node_id` defaults to `nodes/agents/<slug of name>`; `owner` must be on the nest (default the caller). Creates a `type: agent` node with `metadata.agent = { executes, runtime, owner }` through normal governance. `201 { node_id, created: true }`, or `200 { created: false }` when that agent already exists; `409` when the id holds a non-agent node. The gate is the credential's permission on the nest: an owner's or admin's nest-scoped write key can register (that is how an agent registers itself), a key whose user has only write or read access can't, and system keys can't.
- `POST /nests/:nestId/run/:agent` — new optional body fields: `report_only` (no bundle is built; returns `201 { run_id, api_version, parent_run_id: null, depth: 0 }`), `started_at` (ISO, at most 24 h back, not in the future), `external_ref` (≤ 200 chars). Accepts `Idempotency-Key` with or without `report_only` (a replayed bundle run returns the same `run_id` and a freshly built bundle). `runs.source` is set server-side: `external` for `report_only`, `runner` otherwise.
- `POST /runs/:id/steps` — accepts `Idempotency-Key`, plus three typed actions whose `detail` is strict (unknown key → `422`):
  - `decision`: `{ verdict: no_op|propose|act|escalate, reason_code (snake_case ≤ 40), summary? (≤ 280, the agent's own words), evidence? [{ kind, ref ≤ 2 KB }] (≤ 10, references never quotes), confidence? 0–1 }`. The run's ledger verdict is its strongest decision (escalate > propose > act > no_op).
  - `proposal`: `{ review_id, node_id? }` — the review must be in the run's nest (`422` otherwise); it sets `review_requests.run_id` when empty, closing the run → proposal hop.
  - `outcome`: `{ kind, ref?, status?: ok|failed|skipped }` — something the agent did outside the nest.
- `PATCH /runs/:id` — also accepts `usage` (`{ input_tokens, output_tokens, … }`), `est_cost_usd` and `summary` (≤ 280), merged into `runs.trace` under the keys metacognition runs use, so external runs roll up the same way. Identical repeat → `idempotent_replay`.
- `GET /nests/:nestId/ledger` (read) — `?from&to` (ISO; default the last 7 days, ≤ 366 days), `agent`, `verdict` (`no_op|propose|act|escalate|error`), `state` (`pending|approved|edited|rejected|expired|withdrawn`), `source` (`surfaces|metacognition|runner|external`), `binding`, `q` (proposal titles; private-nest rows never match), `cursor`, `limit` (≤ 200, default 50). Returns `{ api_version, range, entries[], next_cursor, totals }`. Each entry: `{ entry_id (win_<window id> | run_<run id>), at, nest{id,label}, agent{node_id,name,source}, run{id,outcome,cost_usd,external_ref}|null, verdict{code,reason_code,kinds,message_count}, decision{verdict,reason_code,confidence,summary,evidence}|null, proposal{id,title,state,edited,counts}|null, review{by,reason,at}|null, commit{node_id,version}|null, source{kind,label,url}|null, redacted }`. Keyset pagination on `(at, entry_id)`. `totals` (`entries, runs, failed, no_op, propose, act, escalate, error, none, proposals, approved, edited, rejected, expired, pending, withdrawn, cost_usd, tokens`) uses the same predicates as the rollups. Listener rows come from judged windows (no message text exists to return); every other run is one row. A metacognition agent's runs are owner/admin only: below that they are left out of the entries, the totals, the export and the rollups, and `GET /ledger/:entryId` is `404` for one (MCP the same). A listener row whose judge run failed has `verdict.code: "error"` and a `reason_code` saying why: `no_listener`, `no_model`, `nest_unreadable`, or, when the run itself threw, `model_auth` (key refused, 401/403), `model_billing` (the model account is out of credit: a 400 naming the credit balance or billing, directly or through LiteLLM, or a 402; also raises a counts-only admin notice at most once a day per nest), `model_rate_limited` (429), `model_timeout`, `model_rejected` (the model refused the request: 400/404/413/422), `model_error`, `slack_fetch_failed`, `nest_read_failed`, `invalid_output`, `db_error` or `unknown_error`; such a window also has a failed run (`run.outcome: "failed"`, or `timeout`) with the same `reason_code`. No error message is ever returned.
- `GET /ledger/:entryId` (read on the entry's nest) — `{ entry, chain{run, verdict, proposal, review, version, source}, steps[] (≤ 500), gaps[] }`. `gaps` names the hops this entry should have and doesn't; it is `[]` for any committed node. A nest-scoped key for another nest → `403`; no read access → `404`.
- `GET /nests/:nestId/ledger/export?format=csv|ndjson` (read) — the same rows, filters and redaction as the ledger (≤ 50 000 rows), as a download. CSV cells starting with `= + - @` are prefixed with `'`. Each export is recorded in `node_access_events` (action `export`, node null), so it shows in the nest's activity log; a failed export is recorded too ("decision ledger export failed"). A malformed request is a `422` and doesn't count against the 6 exports an hour. MCP `context_agent_ledger_export` returns one page `{ ndjson, rows, next_cursor }` per call.
- `GET /nests/:nestId/rollups` (read) — `?grain=day|week` (ISO weeks, UTC; a week's bucket is its Monday), `by=agent|nest|binding|reason|none` (default `agent`), plus the ledger filters. `{ api_version, grain, by, range, rows[{ bucket, key, label, nest_id, last_at, source, …totals fields }], totals, reconciles_with }`. Every bucket equals the ledger `totals` for that bucket's range and filters, and the buckets sum to the range total.
- `GET /ledger`, `GET /rollups` (org-wide, read-only) — every nest for a superadmin. A nest-scoped key sees its nest only; the MCP twins give anyone else the nests they own or administer; a read-only key gets read-tier redaction. On hosted, the all-nests view is therefore PromptOwl staff only.

**Redaction, identical in REST, MCP and export.** Read tier: `run.inputs`, `run.trace`, `steps[].detail`, `decision.summary` and `decision.evidence` are `null`. Personal (DM) nests (N1): for anyone but the owner — a server admin included — rows drop `source`, `proposal.title`, `decision.summary`, `decision.evidence`, `review.by`, `review.reason`, `commit.node_id` and `run.external_ref`, carry `redacted: "n1"` and `nest.label: "DM · private nest · title hidden"`, and still count in totals and rollups.

Example — a Claude Code `Stop` hook reporting a session:

```bash
NEST=… NEST_KEY=cnst_…   # nest id + nest-scoped write key for this agent
API=https://nest.example.com; AGENT=nodes/agents/claude-code-misha
SID=$(jq -r .session_id)
H=(-H "Authorization: Bearer $NEST_KEY" -H "Content-Type: application/json")
RUN=$(curl -sf "${H[@]}" -H "Idempotency-Key: cc-$SID" \
  -d "{\"report_only\":true,\"external_ref\":\"$SID\"}" "$API/nests/$NEST/run/$AGENT" | jq -r .run_id)
curl -sf "${H[@]}" -H "Idempotency-Key: cc-$SID-d1" "$API/runs/$RUN/steps" -d '{
  "action":"decision","detail":{"verdict":"propose","reason_code":"new_decision",
  "summary":"Chose vitest over jest for the billing package",
  "evidence":[{"kind":"url","ref":"https://github.com/acme/app/pull/412"}]}}'
curl -sf "${H[@]}" -X PATCH "$API/runs/$RUN" \
  -d '{"status":"succeeded","usage":{"input_tokens":18234,"output_tokens":2210},"est_cost_usd":0.08}'
```

Running the hook twice for the same session creates one run and one step; each repeat answers `idempotent_replay: true`.

### Schedules — run an agent on a timer

- `GET /nests/:nestId/schedules` (read) — list. A metacognition agent's schedule is listed (and counted) to the nest's owner and admins only.
- `POST /nests/:nestId/schedules` (write) — Body: `{ agent_node, every_minutes, enabled?, max_runs?, at_time?, weekday?, time_zone? }`. `max_runs` stops the schedule after that many runs. With `at_time` (`"HH:MM"`, 24-hour) and `time_zone` (IANA, such as `America/New_York`), it runs at that local time every day, or on one `weekday` (0 = Sunday … 6 = Saturday). The next run is the next local match after the schedule last fired or changed, so the time stays the same local time across daylight saving, and a new timed schedule waits for its time instead of firing at once. A bad time, zone or weekday is `400`, and so is an empty or non-string `at_time`, or a `weekday` or `time_zone` without `at_time`. A local time the clocks skip (spring forward) runs just after the gap. Without `at_time` it repeats every `every_minutes`, first at once. The list and the responses carry `at_time`, `weekday` and `time_zone` (null for an interval).
- `PATCH /nests/:nestId/schedules/:id` (write) — `{ every_minutes?, enabled?, max_runs?, at_time?, weekday?, time_zone? }`. `at_time: null` clears the time of day. A metacognition agent's schedule: owner/admin, `404` to anyone else.
- `DELETE /nests/:nestId/schedules/:id` (write; a metacognition agent's schedule: owner/admin, `404` to anyone else).

Archived nests are skipped by the scheduler tick; restoring the nest resumes them.

### Metacognition agents — the server runs these (`FEATURE_METACOGNITION`)

Every route `404`s unless both `FEATURE_WORKFLOW_PLANE` and `FEATURE_METACOGNITION` are on. Metacognition is an **owner/admin** feature: every action below — list, view, stats, run, configure, remove — needs the nest owner or an admin (else `403`), and a system key never reaches it. See [`WORKFLOW_PLANE.md`](./WORKFLOW_PLANE.md#the-one-exception-metacognition-agents).

- `GET /nests/:nestId/metacognition` (owner/admin) — `{ agents: [{ node_id, enabled, persona{name,avatar,email}, scope{read[],propose[]}, caps{max_steps,max_tokens,max_seconds,max_proposals,max_comments}, feeds[], mcp_servers[], model, notify{recipients[],channels[],max_per_run}, configured_by, updated_at, managed_by }] }`. `configured_by` is the agent's **owner**. `managed_by` is `null`, or `{ kind: "slack", channel, status, folders[] }` for the listener of a live Slack binding: it is read-only here (`PUT` and `DELETE` answer `409`) and changes in Control room → Setup.
- `GET /nests/:nestId/metacognition/:node` (owner/admin) — one agent.
- `PUT /nests/:nestId/metacognition/:node` (owner/admin, else `403`) — make an **agent** document a metacognition agent, or update it. Body: `{ persona: { name, avatar? }, scope?: { read?: string[], propose?: string[] }, caps?: {…}, feeds?: [{ name, url }], mcp_servers?: [{ name, url, allowed_tools: string[], auth_env?, read_tools?: string[], hootie_use? }], model?, notify?: { recipients: string[], channels: ("email"|"connectors")[], max_per_run? }, enabled? }`. `notify` is who the agent may notify (default: nobody — off): each recipient is `"owner"` (the nest owner), `"reviewers"` (reviewer stewards — the document's when the notification names one, else the nest-scope ones; at most 10, resolved when it sends) or the email of someone on the nest with a real account (`400` for anything else, including a non-member). With recipients, `channels` needs at least one of `email` (needs a mail transport + `NOTIFY_EMAIL_FROM`) and `connectors` (the nest's own connector rows subscribed to `agent_notify` or `"*"`); `max_per_run` is clamped to 1–10, default 3. Folders are under `nodes/`. `read`: empty = the whole nest. `propose`: empty = **no proposals** (fail closed), `["*"]` = anywhere it may read, otherwise folders inside `read`. `avatar` is a glyph — an emoji or up to 4 letters; a URL is `400` (a remote image would be fetched by every reviewer's browser). Caps are clamped to server ceilings (turns ≤ 50, tokens ≤ 2M, seconds ≤ 1800, proposals ≤ 20, comments ≤ 20; comments default 5). Tokens and seconds are **soft** caps: checked between turns (a turn's output is limited to what's left, but its input is only known afterwards), and the wall-clock cap aborts the model call and feed/MCP requests but lets a proposal already being written finish. Every turn re-sends the conversation, so re-read (cached) input counts toward the token cap too — long runs reach it sooner than their output alone suggests. Folder names are matched exactly, case included. Manual, `/run` and hook starts are limited to 30 per agent per hour (schedules are bounded by their interval). Feed and MCP URLs must be public `https` (`400` otherwise); an MCP server must list `allowed_tools`. `read_tools` (optional, a subset of `allowed_tools`, else `400`) names the tools that only read: Hootie on Home runs those without asking and puts every other tool on the confirm card. `auth_env` names a nest env value sent as a bearer token; it must start `MCP_`, so a config can't send the model key or another secret out. `hootie_use` (`admin` default, `write`, `read`): who may use the server from Hootie on Home, on the nest's token. Owners and admins always may, with every allowed tool. `write` opens the server's `read_tools` (and nothing else) to the nest's editors, `read` to its readers too: nobody below admin gets a tool that changes something, and nothing at all when `read_tools` is empty. Someone who reaches the nest only through its `org` or `public` visibility is not a reader here and gets nothing. Tools the server marks read-only run; the rest go on the person's confirm card. The first save creates the persona — a service identity (`persona-…@agents.invalid`) that can't sign in and isn't listed as a person. The first saver becomes the **owner** (`configured_by`) and stays it: a later save — a server admin's included — does not change it. Only when the owner can no longer run the agent (gone, or below `write` on the nest) does the admin saving it take it over; the response then has `owner_changed: true`. The owner's access is a ceiling, never a source of reach: the persona works only in its own nest, within its configured folders, widened only by grants given to the persona itself (an approved access request it filed with `request_access`).
- `GET /nests/:nestId/metacognition/:node/suggest` (owner/admin, else `403`; `400` if the document is missing or isn't an **agent** document — the same gates as `PUT`) — a starting config read off the agent document, for the setup form to prefill. **Never saves anything.** → `{ suggestion: { config, why, mcp_candidates: [{ name, url }], instructions: "approved"|"none" } }`. `config` has the `PUT` body's shape and passes its validation unchanged. `why` gives a plain-language reason per field it filled (`"persona.name"`, `"persona.avatar"`, `"scope.read"`, `"scope.propose"`, `"feeds"`, `"mcp_servers"`). Deterministic heuristics over the document's **approved** instructions (the text a run reads; an unreviewed draft is ignored, and with no approved version `instructions` is `"none"` and only the name is filled), no model call: the persona name from the title; the avatar from a frontmatter `avatar`/`emoji`/`icon` glyph (never a URL); `scope.read` from folders the instructions name that **exist in the nest** (`nodes/gtm/`, `gtm/deals/`, `` `ops` ``, or "the ops folder"; a subfolder is dropped when its parent is named; none named = the whole nest); `scope.propose` `[]` when the instructions say to only flag/comment/review, "no edits", "fix nothing" or not to edit at all (a narrow "do not update the footer" doesn't count), `["*"]` when they use edit/fix/update/correct/rewrite/propose as an instruction about the nest (at a clause start or after "and"/"to"/"please"…, not "a status update" or "improve your reply") or say "keep … current", otherwise `[]` (fail closed); `feeds` from feed-like links (`.xml`/`.rss`/`.atom`, `/feed`, `/rss`) that pass the same public-`https` fence as `PUT`. Links ending `/mcp` come back as `mcp_candidates`, not in `config`: an MCP server needs its `allowed_tools` named by a person. Caps are the defaults; `model` is `null`.
- `DELETE /nests/:nestId/metacognition/:node` (owner/admin) — stop treating the document as a metacognition agent. The document and the persona's history stay.
- `GET /nests/:nestId/metacognition/:node/stats?days=30&limit=50` (owner/admin; `404` if the document isn't a metacognition agent) — what the agent did over the last `days` (1–365, default 30): `{ stats: { node_id, window_days, runs{total,running,succeeded,failed,timeout,skipped,cancelled}, tokens, est_cost_usd, proposals{made,approved,rejected,pending,withdrawn,approval_rate}, comments, notifications, access_requests, blocked_by_scope, last_run_at, last_error{run_id,at,message}|null, history: [{ id, outcome, triggered_by, started_at, finished_at, duration_ms, tokens, est_cost_usd, proposals, approved, rejected, comments, notifications, error }] } }`. `history` is the newest `limit` runs (1–200, default 50). Outcomes: `timeout` = stopped by its `max_seconds` cap; `skipped` = cancelled before it could start (no key, agent off, owner lost access). Tokens come from the run's trace total, or its per-turn step records if it ended before writing one. Proposal verdicts come from the review queue (`withdrawn` = a rejected draft the agent took back, or a request cancelled). `approval_rate` = approved ÷ (approved + rejected), `null` until one is decided. Non-integer or `< 1` `days`/`limit` → `400`. MCP: `workflow_runs_list { agent: "<node>", agent_stats: true, days?, limit? }` returns the same `{ stats }`, behind the same gate (metacognition on, owner/admin, a configured agent).
- `POST /nests/:nestId/metacognition/:node/run` (owner/admin) — start a run now → `202 { run_id, executes: "server" }`; `409` while one is running. Body `{ dry_run: true }` starts a **test run** (`dry_run` must be a JSON boolean, else `400`). A test run reads and drafts as usual and files nothing. Proposals, comments, notifications and access requests go into the trace as `would: [{ tool, node_id?, note?, text? }]`, `mcp_call` is not made, and its rejected drafts are not withdrawn. The trace adds `dry_run: true` and `read` (the documents it opened). It is billed like any run, and `triggered_by` is `test:<email>`. A test run never becomes the agent's memory or the baseline for "nothing changed". Before the first approval it may use the latest instructions text, never a hidden Surfaces edit.
- Monthly cost limit: `PUT /nests/:nestId/metacognition/:node` also takes `cost_limit_usd` (more than 0, at most 10000; `null` = none; `400` otherwise). A save that leaves it out keeps the stored limit. Once the agent's finished runs this calendar month (UTC) have cost the limit, every further run, whether manual, scheduled, hook or test, is cancelled before it calls the model. The reason is in `trace.skipped` and `runs.reason_code` is `cost_limit`. The person who set the agent up gets one in-app notification (`agent_cost_limit`) and, when email is configured, one email per month. `POST /nests/:nestId/run/:node` does the same for a metacognition agent (no bundle is handed out; owner/admin, else `403`), as do its schedules and inbound hooks. Creating a schedule or an inbound hook for a metacognition agent, or listing, changing (`PATCH`) or deleting its schedule or hooks, is owner/admin too: to anyone else they are not listed, and `PATCH`/`DELETE` answer `404` as for a missing one. Schedules and hooks that already exist keep firing whoever created them — they start runs under their own authority.
- **MCP.** The same operations are MCP tools on `/nests/:id/mcp` only, not on the server-level `/mcp`: `context_metacognition_list` (configured agents with a plain-language `summary`, plus the agent documents not set up yet; each carries `instructions_approved` — `false` means runs are skipped until a reviewer approves the document), `context_metacognition_suggest` (`{ agent }` → the `GET …/suggest` result as `{ suggestion }`, saves nothing), `context_metacognition_preview` (the PUT body plus `agent: "<node>"`; read-only: validates and returns `{ config, summary }` without saving — a harness should show the person the summary before saving), `context_metacognition_configure` (the same arguments; saves, replacing any earlier settings. A call that sends `dry_run` is refused with `VALIDATION_FAILED` naming `context_metacognition_preview`, and nothing is saved), `context_metacognition_run` (`{ agent, inputs? }` → `{ run_id, executes: "server" }`) and `context_metacognition_remove` (`{ agent }`). Each tool does one operation. They call the same code as these routes, so the gates, `parseConfig` messages, `409`s and start limits are identical; a refusal is a tool error carrying the REST message and `http_status`. Advertised only while both flags are on, and only to a person on a full (non-read-only) credential who owns or administers the nest; system keys and headless/read-only keys never see them, and a call is re-checked every time.

The run is an ordinary run (`GET /runs/:id`): `claimed_by: "server:metacognition"`, steps `read` (search/list/read), `write` (`detail.kind: "proposal"`, `"access_needed"`, `"withdrew_rejected_draft"`), `notify` (comment; `detail.kind: "access_request"` with `access_request_id` for an access request it filed; `detail.tool: "notify"` with `kind: "notification"`, `to`, `recipients` (a count), `channels` and `subject` for a notification sent, or `skipped_channels`/`failed_channels` when a channel didn't take it, or `refused: "not_a_recipient"|"cap"|"daily_cap"|"not_reachable"|"no_channel"|"delivery_failed"|"not_configured"` for one that wasn't), `external` (feed/MCP), `branch` (`detail.kind: "reasoning"`, and `"turn"` — one per model turn with that turn's `usage` and `est_cost_usd`, written as it happens so a crash keeps what was spent). Its `trace` is `{ persona, model, billing: "promptowl_credits"|"own_key", usage{input_tokens,output_tokens,cache_read_input_tokens,cache_creation_input_tokens}, est_cost_usd, proposals, notifications, stopped_by: end_turn|max_steps|max_tokens|timeout|crashed|refusal|turn_max_tokens, summary }`, or `{ persona, skipped }` (status `cancelled`) when it couldn't start or had nothing to do. A run its wall clock cut off is **`failed`** with `stopped_by: "timeout"` and an `error`; a run the server lost (restart, crash) is `failed` with `stopped_by: "crashed"` and the usage its turns recorded. Every `failed` run — these, and any runner's — fires the `run_failed` connector event. A **scheduled** run is skipped (`cancelled`, no model call) when the agent has no feeds or MCP servers and nothing changed since its last successful run: no document version and no verdict on its proposals. A person pressing Run, a hook or a trigger always runs. The agent does not propose a change that is still waiting for review, or one a reviewer rejected in the last 7 days (it's told to comment instead), and files at most 3 access requests per run. With `notify` configured it is offered a `notify` tool (`{ to, subject, message, node_id? }`, `to` an enum of the configured keys; not offered otherwise). A `to` outside the config, a recipient no longer on the nest, a call past `max_per_run` or past `METACOGNITION_NOTIFY_PER_DAY` (per agent, any 24 hours), or an email the transport rejected sends nothing countable and is recorded as a refused step. A notification is about `node_id` and every document the run read with `read_node` (leaving out `node_id` doesn't lift this). If not everyone on the nest can open all of them, it is not posted to connectors (their audience isn't the documents'); it still goes by email to recipients who can open them all. The subject (150 chars) and message (2000) are stripped of markup and mass mentions, and every link or domain except this nest's own document links is broken (`hxxps[:]//evil[.]com`). Email goes as one send to the resolved people (Bcc when several), headed `<avatar> <name> (agent) in <nest>: <subject>` with a link to `node_id` (or the nest); a recipient who can't open those documents is dropped. Each send is in the message log (`GET /admin/messages`, sender kind `persona`, with the run). `POST /runs/:id/steps` on a metacognition run → `409`; `PATCH /runs/:id` accepts only `cancelled`.

What a run produced links back to it: the review request a `proposal` step filed carries `runId` (`GET /nests/:id/review-queue`, `GET /me/work` → `run_id`), each comment in a thread a `comment` step opened carries `runId` (`GET /nests/:id/nodes/:node/annotations`), and an access request a step filed (`detail.access_request_id`) carries `run_id`. The link is only ever set on a row in the run's own nest that has no run yet. The UI opens it at `/nest/:id/workflows?run=:runId`. Finished runs are kept forever unless `RUN_RETENTION_DAYS` is set; after a run is pruned, the id stays on the row but `GET /runs/:id` is `404`.

### Inbound hooks — let the outside world trigger a run

- `GET /nests/:nestId/hooks?agent=` (read) — list, tokens masked. A metacognition agent's hooks are listed (and counted) to the nest's owner and admins only.
- `POST /nests/:nestId/hooks` (write) — Body: `{ agent_node, preset }` with `preset` = `slack` | `teams` | `webhook`. Returns the secret URL once.
- `DELETE /nests/:nestId/hooks/:id` (write) — accepts the full token or the masked id. A metacognition agent's hook: owner/admin, `404` to anyone else.
- `POST /hooks/:token` (public — the token is the auth) — fire it. The Slack and Teams presets require a valid request signature for `SLACK_SIGNING_SECRET` / `TEAMS_WEBHOOK_SECRET` in the nest's env store: `401` when the secret is not set, or the signature is missing, wrong or (Slack) more than 5 minutes old, Slack's `url_verification` included. The message text becomes the run's `inputs`. `404` while the nest is archived. `409` while the hook's metacognition agent is paused (no run is made).

### Env — per-nest secrets for tools and the runner

- `GET /nests/:nestId/env` (write+) — names and masked tails only; values are never read back.
- `PUT /nests/:nestId/env` (write+) — `{ key, value }` creates or replaces.
- `DELETE /nests/:nestId/env/:key` (write+).

Values ride to the runner inside the run bundle. With `byok`, `ANTHROPIC_API_KEY` (and `ANTHROPIC_BASE_URL`) here are the nest's own key for agent runs; without one, runs use the server's own model gateway if set, else the PromptOwl model gateway on credits. Without `byok`, a nest can still set them, and only the distill uses them (agent runs get the PromptOwl gateway). With `DISTILL_SERVER_KEY_ONLY=true` and no `byok`, setting them is `403`.

### Connectors — governance events out to a channel

Not behind the workflow-plane flag: connectors fire on review events too.

- `GET /nests/:nestId/connectors` (read).
- `POST /nests/:nestId/connectors` (write) — Body: `{ channel, url, events }`. `channel` = `slack` | `teams` | `webhook`; `url` is a literal `https://…` or `env:KEY` to pull it from the env store; `events` is a non-empty array of `review_requested`, `review_approved`, `review_rejected`, `run_failed`, `mention`, `review_escalated` (a review passed its nest's review SLA and moved up a rung), `agent_notify` (a metacognition agent's `notify`; only per-nest rows receive it, never the server-wide webhooks), or `["*"]`. Subscription is explicit: a connector that should hear escalations needs `review_escalated` (or `"*"`) alongside `review_requested`. The server-wide Slack/Teams webhooks need no row — they receive review requests and escalations by default, through the debounced digest.
- `PATCH /nests/:nestId/connectors/:id` (write) — `{ enabled?, events?, url? }`.
- `DELETE /nests/:nestId/connectors/:id` (write).

---

### Surfaces — conversation ↔ nest bindings and identity links (`FEATURE_SURFACES`)

Every route `404`s unless `FEATURE_SURFACES`, `FEATURE_WORKFLOW_PLANE` and `FEATURE_METACOGNITION` are all on. A conversation (a Slack/Teams channel or DM, an email address) is bound to one nest. Binding is refused unless **every reader of the nest is in the conversation** (`capture_ok`), or the conversation is an org-public channel that the admin binds with `explicit_public_bind`. The following count as readers who are not in the room, so each of them blocks:
- the owner and collaborators;
- team members, stewards and share-grant holders;
- org/service keys (`key`);
- other agents (`agent`);
- public, org or link-shared visibility (`universe`).

Personal keys and MCP tokens act as their user, so they add no reader. Outbound connectors and the server-wide Slack/Teams webhooks are not readers: once a nest is bound, everything they post for it is content-free (`Review requested — open ContextNest`, a digest of `N updates — open ContextNest`, raw webhooks with `subject_id: null`), and so is the team-inbox email (`NOTIFY_EMAIL_TO`). Server administrators can read every nest and can't be removed. They are left out of the check, and every response carries `disclosure: "This server's administrators can read every nest."`. `surface_ok` means that everyone in the conversation can read the nest. Nest text is posted only when it holds. Guard detail is counts only, with no names.

Binding states: `active | paused_guard | paused_by_member | removed`.
- The guard re-checks every 30 s, so a membership or permission change applies within 60 s at most.
- A binding whose capture stops being safe becomes `paused_guard`. Its buffer is purged, its pending cards are withdrawn and admins are alerted with counts only.
- It stays paused until an admin resumes it.
- A member can remove Nest from a non-general conversation (`paused_by_member`). It comes back only through an admin resume, and only once that member has agreed or has left.

- `GET /surfaces/status`: installs (server admin only; each has `metrics`: `calls` and `rate_limited`, the Slack calls and 429 answers with its bot token since this server started, `paused_bindings`, `judge_queue` (windows closing or judging) and `judge_median_ms` over its last 100 judged windows, or `null`), binding counts by state, `org_name` (the server's `SURFACES_ORG_NAME`, or `null`), `slack_hosted` (whether the hosted one-click install is on), the disclosure. Server admins also get `readiness`: `public_url` (`null` when Slack can reach `PUBLIC_BASE_URL`, else `{ problem, steps }`), `redirect_url` (the OAuth redirect URL the Slack app must list), `buffer_key` and `model_key` (booleans; no secret is returned). The OAuth start routes refuse with `422` and the same steps while `public_url` has a problem, or when the request arrived at another host than `PUBLIC_BASE_URL` (`X-Forwarded-Host`, else `Host`).
- `GET /surfaces/bindings?nest_id=`: server admins see every binding; others see bindings on nests they own or administer.
- `POST /surfaces/bindings/preview` `{ install_id, conversation_id, nest_id, explicit_public_bind?, ext_capture_enabled? }` (nest owner/admin): dry-run guard, `{ would_bind, guard, disclosure, people }`. `people` names who blocks the pair and who can't read the nest, for this caller only; it is never stored, and `guard.detail` stays counts-only:
  - `absent_readers`: `[{ user_id, name, email, reason, match_reason? }]`. `reason` is `not_linked` (a member of the conversation has their email in Slack, confirmed or not, but the identity rules refused the link; `match_reason` is the refusal: `unverified`, `domain`, `org_domain`, `ambiguous`, `home_team`, `not_a_member` or `blocked`. When Slack has not confirmed the email, `match_reason` names the next rule that fails, and is `email_unconfirmed` only when no other rule fails. Such a member normally counts as present instead: see `email_pending`), `not_in_channel` (their Slack user is known but not in the conversation), `no_slack_link` (no Slack user in the workspace is linked to their email) or `no_account` (a team or steward entry with no account here; `user_id` and `name` are null).
  - `members_not_readers`: `[{ surface_user_id, name, community_user_id, email, slack_email, is_bot, email_pending }]`: people in the conversation who can't read the nest (guests and external users left out), plus other apps' bots from this workspace with `is_bot: true` (they count against `surface_ok` and can't be added). `community_user_id` is null when the member has no account here. `slack_email` is the email Slack has confirmed for a member with no account match, so the admin can spot a mismatch; it is null for a matched member or when Slack has no confirmed email, and it is never stored. `email_pending` is true when the member has no link only because Slack has not confirmed their email (an invited member, for example) but a reader of the nest has that email: the guard counts that reader as present for capture, never for surfacing, and no link is made. The Control room offers "Add to nest" for the others, through `POST /nests/:id/collaborators` with `{ user_id, permission: "read" }`.
  - `server_admins`: `[{ user_id, name, email }]`: people in the conversation who read the nest only as server admins. They count as readers and are never in `members_not_readers`.
  - `universe_cause`: `public`, `link` (a live publish link) or `shared_deployment` when the nest is world-readable, else null.
  - For a private channel or DM, the caller must also be a current member (or a server admin). Otherwise the answer is a uniform `404` with no counts. The same applies to create.
- `POST /surfaces/bindings` (same body, nest owner/admin): `201 { binding, guard, disclosure, notice }`. `notice` says what happened to the one enable notice: `posted`; `already_posted` (it went out earlier, e.g. a removed channel bound again); `not_needed` (a DM, or a binding that isn't listening); or `failed` (Slack refused the post, or the settings couldn't be read). After `failed`, the notice is retried the next time the binding is created.
  - `409 { code: "guard_refused", guard, guard_detail }` when capture isn't safe, or when the members can't be read.
  - `422` for `explicit_public_bind` on a private, DM or externally shared conversation.
  - `ext_capture_enabled` defaults to false.
  - `explicit_public_bind` is server-admin only (`403` otherwise). It relaxes only the rule that every person who reads the nest is in the channel: a public or link-shared nest, org/service keys and other agents still refuse it. A nest with `org` visibility is allowed (on a single-company server).
  - `listener_agent_node_id` is never accepted from a client (`422`). The server records the binding's own listener when Surfaces creates it.
- `GET /surfaces/bindings/:id`, `PATCH /surfaces/bindings/:id` `{ explicit_public_bind?, ext_capture_enabled?, listener_agent_node_id?, conversation_name? }` (re-runs the guard) or, on its own, `{ judge: { name?, avatar?, folders?, max_turns?, max_items?, model?, max_output_tokens?, temperature?, timeout_seconds? } }` (the listener's own settings; `folders` is some of its starter folders (`listener_folders`), `max_turns` 2–8, `max_items` 1–3, then 500–8000, 0–1, 60–300; `null` = default, a key left out is kept, out of range = `422`; the listener's model beats `SURFACES_JUDGE_MODEL`), `DELETE /surfaces/bindings/:id` (→ `removed`): nest owner/admin.
- `POST /surfaces/bindings/:id/recheck`, `POST /surfaces/bindings/:id/resume` (nest owner/admin). Resume returns `409` while the guard fails, or while the member who removed Nest is still present without consent.
- **Reasons and history (po-1437).** `POST …/pause`, `POST …/resume` and `DELETE /surfaces/bindings/:id` require `{ "reason": "…" }` (3–500 characters); without one they return `422`. `DELETE` also takes `moved_to_nest_id` when the channel is moving to another nest (the server looks up that nest's name for the history, and only for a nest the caller administers); a second `DELETE` on a removed binding returns `409` and adds no history row, and `POST /surfaces/bindings` takes an optional `reason`. Every change is appended to the binding's history with the person's user id and their email at the time; pauses and removals nobody chose (the reader check, a member's `/nest leave`, the app uninstalled from Slack's side, the channel archived) are recorded as Nest; a disconnect from the Control room is recorded as the admin who did it. The MCP `context_surfaces_binding_delete` / `_resume` tools are unchanged and record "(via MCP, no reason given)".
- `GET /surfaces/bindings/:id/activity` (nest owner/admin, po-1446): what Nest did in this channel over the last 7 days, counts only (no message text, names or Slack ids): `{ days, since, received, buffered, skipped: { <gate reason>: n }, waiting, judged: { proposed, nothing_kept, failed }, cards: { posted, queued, held } }`. `received` = `buffered` + every skip; `waiting` = threads still in their quiet window; `cards.posted` counts cards that reached the channel, whatever happened to them after. The Decision ledger gives the reason for each judged thread.
- `GET /surfaces/bindings/:id/history` (nest owner/admin): `{ history: [{ action: "started" | "paused" | "resumed" | "removed" | "moved", reason, at, by: { user_id, email, name } | null }] }`, newest first, at most 200, and only rows for the binding's current nest (a moved channel's new nest does not see the old nest's history). `by: null` is Nest itself.
- `POST /surfaces/bindings/:id/pause` (nest owner/admin): stop listening on an active binding on purpose. The binding becomes `paused_guard` with `paused_by_admin: true`; its buffered text is purged and pending cards are withdrawn, as for any pause, and no "guard failed" alert is sent. The guard never resumes it; `POST …/resume` does, after re-running the guard. Pausing a binding that isn't active returns `409`. To move a channel to another nest, `DELETE` the binding and create it again with the new `nest_id` (the same row is reused, so the bot does not post its notice twice). The binding view and the Slack channel list carry `paused_by_admin`.
- The link and link-review routes below need your own full credential: a session, an unscoped read-write key or an OAuth grant. A read-only key is refused with `403` on every non-GET `/surfaces` route. Surfaces is always off in `AUTH_MODE=open`.
- `GET /surfaces/links`: server admins see every identity link; anyone else sees their own. Each link also carries `community_email`, `community_name`, `slack_name`, `team_id` and `team_name` (`null` when unknown).
- `DELETE /surfaces/links/:id`: server admin or the linked person. Takes effect immediately and blocks auto-match for that surface user.
- `POST /surfaces/links/unblock` `{ install_id, surface_user_id }` (server admin): clears that block.
- `GET /surfaces/link-reviews?status=`, `POST /surfaces/link-reviews/:id` `{ decision: "approve" | "deny" }` (server admin): one-time links refused because the emails didn't match.
- `GET /link/:token` (signed in): names both identities and returns a `csrf`. Renders HTML for a browser.
- `POST /link/:token` `{ csrf }` (signed in): links them. The token is single use and lasts 15 min.
  - The surface email must be confirmed by the surface (re-read at redeem time) and equal the signed-in user's verified email. Otherwise it returns `409`, and an admin review is queued (at most 3 per surface user per day).
  - At most 5 links per surface user per 15 minutes. Expired links are purged by the hourly retention sweep.
  - Linking never runs the action that was clicked: `{ linked: true, executed: false, message }`.
  - When the click came from a card in a nest the person cannot open, the nest's `slack_link_access` decides what happens (see `PATCH /nests/:nestId/settings`). The `message` says whether the owners were asked or the person should ask an owner. The link itself always stands.

#### Slack install, ingestion and judgement (S2a)

The workspace installs a customer-owned Slack app made from our manifest (`docs/surfaces/slack-app-manifest.json`; scopes are justified in `docs/surfaces`). Nest listens to events only and never pulls channel history during normal listening. Messages that pass a deterministic gate are held in an encrypted buffer (`SURFACES_BUFFER_KEY`; with no key, nothing is stored). The window is judged after `quiet_minutes` without new messages, or when it hits its size or age cap. Proposals become review-queue drafts that readers can't see until a person approves them. Approving in the web review queue unhides the draft immediately. Within 5 minutes the purge sweep marks the item approved, or discards a rejected or cancelled draft.

- `POST /surfaces/slack/installs` `{ home_nest_id }` (server admin, own credential): `201 { install_id, manifest, disclosure }`. `422` if the nest doesn't exist.
- `GET /surfaces/slack/installs/:id` (server admin): install state plus `credentials` as booleans. Values are never returned. A manifest install also returns its `manifest` again (no secrets in it), so setup can be resumed.
- `PUT /surfaces/slack/installs/:id/credentials` `{ client_id?, client_secret?, signing_secret? }` (server admin): stored encrypted. A Client ID or secret Slack refuses gives `422 { error, field }` and nothing is stored. Returns `{ stored, credentials }`, again as booleans.
- `GET /surfaces/slack/installs/:id/oauth/start` (server admin, **signed-in browser session**; a bearer key gets `403`): `302` to Slack. The state is single use, bound to the session, and expires in 10 minutes.
- `GET /surfaces/slack/installs/:id/channels` (server admin, own credential; MCP `context_surfaces_slack_channels_list`): the channels the setup wizard offers. Only the public and private channels the Nest bot was added to (Slack `users.conversations`), never DMs, archived channels or message text. `{ channels: [{ id, name, is_private, is_ext_shared, num_members, binding: { id, nest_id, status } | null }], truncated }`. It reads up to 10 pages from Slack (200 channels a page at most); `truncated: true` means there were more, and the wizard and the MCP text both say so. `409` until the install is active, or when it has no usable bot token; `429` with `Retry-After` when Slack rate-limits; `502` when Slack refuses. The manifest is built from the current `PUBLIC_BASE_URL`: if that changes after the Slack app was created, update the app's URLs in Slack from the re-downloaded manifest.
- `GET /surfaces/slack/oauth/callback`: completes the install. In a browser, a successful install links back to the setup wizard (`/control-room?section=setup`); the JSON answer (`Accept: application/json`) is `{ ok, message, install_id, next }`, where `next` is that same path. It refuses a reused or foreign state, and a different Slack workspace than the install's. On refusal the new token is revoked. It returns a small HTML page, or JSON for `Accept: application/json`.
- `GET /surfaces/slack/connection` (own credential): the Account page Slack card (Connect Slack, [Engineering Ops task](https://nest.promptowl.ai/nest/0918c6ae-07a2-4ba2-b0b8-cd8f254b23a2?doc=nodes%2Fprojects%2Ftasks%2Fcommunity-nest-reviewers-get-approval-requests-as-slack-dms-and-decide-them-there-after-they-connect)). `{ available, workspaces: [{ install_id, team_id, team_name, state, connection }] }`. `available` is false when no Slack workspace is connected to the server. `state` is `connected`, `not_connected`, or `needs_reconnect` (someone else, an administrator, removed the person's link). `connection` is `{ link_id, slack_user_id, slack_name, method, approvals_dm, since }` or `null`. When a workspace has no saved `team_name`, the server asks Slack for it (`auth.test`) and saves it; it stays `null` if Slack doesn't answer.
- `PATCH /surfaces/slack/connection` `{ install_id?, approvals_dm }` (own credential): the person's on/off switch for Slack DMs on their own link, whatever made the link. `install_id` is needed only when the person is connected in more than one workspace (else `422`). `422` when `approvals_dm` is not a boolean, `404` when the person has no link.
- `DELETE /surfaces/slack/connection?install_id=` (own credential): Disconnect. Revokes the person's own link at once, like `DELETE /surfaces/links/:id`. `404` when there is nothing to disconnect.
- `GET /surfaces/slack/connect/start?install_id=&return_to=` (**signed-in browser session**; a bearer key gets `403`): `302` to Sign in with Slack (`https://slack.com/openid/connect/authorize`, scope `openid email profile`, the workspace as `team`, a nonce and an S256 PKCE challenge). `install_id` is needed only when several workspaces are connected (else `422` with the list). `409` when no workspace is connected, when the person is already connected there ("Disconnect first"), or when the Slack app's keys are missing. `429` after 20 starts in an hour. The state is single use, bound to the session, and expires in 10 minutes. `return_to` must be a same-origin path; the default is `/account`.
- `GET /surfaces/slack/oauth/callback/connect`: Slack returns here (a subpath of the install's Redirect URL, so the Slack app needs no new URL). It refuses an install state, a reused, expired or foreign state, and a missing PKCE verifier, before any call to Slack. It exchanges the code with `openid.connect.token` and the verifier, checks the ID token against Slack's published keys (issuer `https://slack.com`, audience the app's Client ID, expiry, nonce), and always revokes the user token with `auth.revoke`. Then: the workspace must be connected to this server (`403` "This Slack workspace isn't connected to ContextNest"); bots, deactivated users, guests and people from other organizations are refused (`403`); a Slack user linked to someone else is refused (`409`, "Ask an administrator"); a person already linked to a different Slack user there is refused (`409`, "Disconnect first"). On success the link has method `oauth` and is confirmed; emails do not have to match. A browser goes back to `return_to` with `?slack=connected`; JSON (`Accept: application/json`) is `{ ok, message, link_id, install_id, created }`.
- `GET /surfaces/slack/app` (server admin): the server's one Slack app. `{ manifest, urls: { events, interactions, commands, redirect }, credentials }`, where `credentials` says which of `client_id`, `client_secret` and `signing_secret` are saved (booleans only). The keys are saved through `PATCH /admin/settings` (`surfaces_slack_hosted_client_id`, `surfaces_slack_hosted_client_secret`, `surfaces_slack_hosted_signing_secret`); a Client ID or secret Slack refuses is a `400` field error and is not saved.
- `GET /surfaces/slack/hosted/oauth/start?home_nest_id=`: connect a workspace through the server's Slack app. Live whenever Surfaces is on.
- `POST /surfaces/slack/:installId/events`, `POST /surfaces/slack/:installId/interactions` (and `/surfaces/slack/hosted/*` for hosted): Slack calls these.
  - Unauthenticated, but the Slack signature on the raw body is required. A bad or missing signature, a timestamp outside 300 s, or no signing secret gives `401`.
  - Bodies over 1 MB give `413`.
  - Retries are deduplicated by `event_id`.
  - `url_verification` is answered only after the signature passes.
- `GET /surfaces/settings`, `PATCH /surfaces/settings` (server admin; PATCH needs your own credential): server-wide Surfaces settings. Defaults:

  | Setting | Default | Range |
  |---|---|---|
  | `quiet_minutes` | 20 | 5–240 |
  | `window_max_age_hours` | 6 | 1–12, and below `buffer_ttl_hours` |
  | `buffer_ttl_hours` | 24 | — |
  | `min_meaningful_chars` | 6 | 1–50 |
  | `propose_threshold` | 0.7 | 0.5–0.95 |
  | `max_auto_judges` | 3 | 1–20. Automatic judge runs at once across all servers. More windows wait in `closing` for the next 1-minute round. A claim older than 5 minutes no longer counts. Explicit asks are never held back. |

  An out-of-range value gives `422`.
- `GET /surfaces/windows?binding_id=&verdict=&from=&to=`: the verdict log. Lists windows with their verdicts and counts, never message text, scoped to what the caller can see.

MCP twins (per-nest endpoint, advertised to nest owners/admins while the flags are on):
- bindings: `context_surfaces_status`, `context_surfaces_bindings_list`, `context_surfaces_binding_preview`, `_binding_create`, `_binding_update`, `_binding_delete`, `_binding_recheck`, `_binding_resume`;
- identity links (server admin): `context_surfaces_links_list`, `_link_revoke`, `_link_unblock`, `_link_reviews_list`, `_link_review_decide`.
- Slack install, settings, verdict log (S2a): `context_surfaces_slack_install_create`, `context_surfaces_slack_channels_list` (po-1186 CR3), `context_surfaces_settings_get`, `context_surfaces_settings_update`, `context_surfaces_windows_list`;
- Seeds (S3): `context_surfaces_seed_apply`, `context_surfaces_seed_list`, `context_surfaces_seed_status`, and the cold start `context_surfaces_cold_start` (po-1186 CR2);
- cards, audit, budget, disconnect (S2b): `context_surfaces_proposals_list`, `context_surfaces_my_pending` (any reviewer; not admin-gated), `context_surfaces_commits_list`, `context_surfaces_budget_get`, `context_surfaces_budget_update`, `context_surfaces_disconnect`;

#### Approvals in Slack (`docs/prds/slack-approvals.md`)
Ticket: [Engineering Ops task](https://nest.promptowl.ai/nest/0918c6ae-07a2-4ba2-b0b8-cd8f254b23a2?doc=nodes%2Fprojects%2Ftasks%2Fcommunity-nest-reviewers-get-approval-requests-as-slack-dms-and-decide-them-there-after-they-connect). No new routes: everything rides the review routes and the Slack interactions endpoint above.
- **Who gets a DM.** On `POST …/submit-review` (and `context_submit_review`), each person who may approve the review (`canUserApprove`) and open the document gets one DM from the Nest app, on every active Slack link they have (any link method). Reviewer stewards first; with none, the nest owner; a Surfaces private nest, its owner only. Never the submitter, an agent or a service user. Nothing is sent when the admin setting `approvals_dm` is off, when the person turned theirs off (`PATCH /surfaces/slack/connection { approvals_dm }`), or for a draft captured from Slack (its channel card is the request). DMs only: never a channel.
- **The DM** names the nest, title, folder, version, submitter, note, priority and Prime, never the document text, with **Approve**, **Request changes**, **Reject** and **Open in ContextNest**. Request changes and Reject open a dialog with a required note (max 2000 characters). The dialog closes as soon as it is sent and the decision runs after it. If it is then refused (the author edited first, the permission went, someone else decided), the person gets a private message saying why. The typed note is not kept.
- **A click** is accepted only from the DM's own recipient, in that DM, in that workspace, on the link the DM was sent to. It is checked again at click time: `canUserApprove`, the review still pending, and the same version. Each button, and the note dialog it opens, is pinned to the version it was shown for. The version check runs inside the document's write lock, so an edit that lands first refuses the click or the dialog's submit, even from a copy that hasn't refreshed yet (the DM moves to the new version: "Updated to vN. Review again."). An email-matched link that was never confirmed answers "Is this you?" first. The decision is the person's (`resolved_by` = their email), with the surface as the client in the version history (`client: "slack"`) and the surface's user id on the DM row. An approval from a DM records the review note `Approved from Slack` (the surface's name); Request changes and Reject record the note the person typed. A DM closed by a disconnect stays unusable after the person reconnects ("This message is from before Slack was disconnected"). Every refusal is answered privately in the DM, and so is a server error before anything is decided ("Something went wrong on our side. Nothing changed."). Request changes is a DM verb only: a channel card never commits it.
- **Kept current.** However the review ends (Slack, web, API, MCP, or a withdrawal), every copy is edited in place to the outcome and loses its buttons. The submitter, if linked, gets one DM with the verdict and note, once per review even if the event repeats (not for a withdrawal, not when they decided it themselves). More than 5 requests to one person within 2 minutes become one summary DM ("N more review requests came in at once") whose count is kept current. An SLA escalation (`review_sla_hours`) replies "Overdue" in the thread of a DM already sent and sends a new one, marked overdue, to people reached for the first time. That includes people who saw the request only inside a summary DM, and people whose first DM failed to send. Disconnecting changes open DMs to "No longer connected".
- **Failures never block the action**: sending runs after the write lock is released. Every DM, edit and failure is in the message log (`outbound_messages`, channel `slack`). Rows live in `surface_approval_dms` (migration `123_surface_approval_dms`).
- **Setting:** `approvals_dm` on `GET/PATCH /surfaces/settings` (server admin, default `true`; `422` unless a boolean) and on `context_surfaces_settings_update`.
- **Other surfaces.** Delivery is surface-neutral: the service builds the messages (`ApprovalMessage` in `src/surfaces/contract.ts`, words in `core/approval-model.ts`) and sends and updates them through the install's connector (`sendApproval`, `updateApproval`, optional `formatDate`, `errorCode`). A surface whose connector implements them gets review DMs for its linked people; its click handler maps the click to `decideFromDm` in commit-service, with the version the message showed, which runs every check above. Slack is the only surface that implements them today. `surface_approval_dms` keeps `conversation_id` / `message_id` for any surface, and the message log uses the surface's channel (`slack`, `msteams`).
- **Not in this release:** decisions on access requests, deletions and held pushes; My Work in App Home; the welcome DM; email changes (still sent as before).

#### Member explainer and the Control room setup (po-1186 CR3)
- `GET /about/surfaces` (public, no auth; `404` while Surfaces is off): "How Nest handles your messages", a plain HTML page for anyone in a channel where Nest listens. It states what Nest reads, how long it waits (`quiet_minutes`), what it keeps, how long message text is held (`buffer_ttl_hours`), what it never saves, and `@Nest skip me`. It mentions DMs only while `dm_capture` is on. It shows the optional `SURFACES_ORG_NAME` and `LOGO_URL`, and nothing else from the server: no nest, channel or user names. Sent with `Cache-Control: no-cache`, so a settings change shows on the next load. If the settings can't be read it answers `503` (`no-store`) rather than state default numbers. The one enable notice the bot posts in a channel links to it when `PUBLIC_BASE_URL` is set, and states the same `buffer_ttl_hours`.
- `GET /health` carries `surfaces_enabled`, so the app can hide the Control room page while Surfaces is off.
- The Control room page (`/control-room`) runs setup over the routes above: install and credentials, OAuth start, the channel list, binding preview, seed dry run and apply, then binding create (which posts the notice). Its progress is worked out from installs, bindings and applied seeds, so nothing extra is stored.

#### Control room dashboard (po-1186 CR2)
- `GET /surfaces/cold-start?nest_id=` (superadmin only since po-1406; the MCP twin `context_surfaces_cold_start` stays nest owner/admin, any nest for a server admin): how fast a seeded nest fills up. `nest_id` omitted lists every seeded nest the caller administers (personal DM nests only for their owner). Response `{ api_version, nests: [{ nest_id, nest_label, redacted, no_seed, seed: {id, version, applied_at}, folders: [{path, approved, first_approved_at}], folders_withheld, coverage: {covered, total}, first_approved: {node_id, at, after_seed_ms}, mirror: {people: {proposed, accepted}, areas: {proposed, accepted}}, cumulative: [{day, approved}] }] }`. Folders are the seed's folders minus its `admin_only` ones. A folder counts approved documents under it, never the documents the seed wrote itself (its CONTEXT.md and thesis). A document's approval time is its earliest across the review decision, the approved-version pin and approved version rows. Counts are absolute: `approved`, `coverage` and `cumulative` include documents approved before the seed. Times are seed-relative: a folder's `first_approved_at` and `first_approved` are the first approval at or after the seed's `applied_at` (`null` if there is none, or if `applied_at` can't be read); `after_seed_ms` is the gap. With more than one seed applied, `seed` is the first one and folders merge all of them. Seed folders can nest: a parent's `approved` includes the documents in its seed subfolders, so a parent counts as covered when only a child has an approved document. A deleted document drops out (its approval rows go with it), and a moved one keeps its approvals. If the seed's listener settings can't be read, no folder names are shown, because the admin-only ones can't be told apart, and `folders_withheld` is `true`. `mirror` counts the org mirror's proposals and how many were approved. A personal nest seen by anyone but its owner is labelled `"DM · private nest · title hidden"`, `redacted: "n1"`, and `first_approved.node_id` is null. Nothing is stored; counts only. No seed → `no_seed: true` and empty figures.
- Rollups gain `by=reason` (group by the verdict's `reason_code`, e.g. why windows ended with no proposal) and two fields on every row: `last_at` (the group's latest ledger row: an agent's last report, a channel's last activity) and `source` (that row's source: with `by=agent` the agent's kind; with a grouping that spans several sources, such as `by=nest` or `by=reason`, whichever source wrote the latest row). Both `GET /nests/:nestId/rollups` and `GET /rollups`, and their MCP twins.
- The page (`/control-room`): superadmins only (Misha, 2026-11-18, po-1406), replacing the 2026-11-09 owners/admins rule. It is not listed, and `/control-room` lands on the default page, for anyone else and in `AUTH_MODE=open`. Tabs: **Overview** (tiles, distillation by day with the no-op reasons, cold start, channels with the paused-channel alert, rollups), **Decision ledger** (filters, totals, the trace drawer, export) and **Agents** (every agent that reported in the range with its kind and last report, plus how to connect one), over the ledger, rollups, cold-start, bindings and budget routes. Setup stays server-admin only. Every figure on the page is a count of decision-ledger rows, so the tiles, rollups, channel table and ledger totals agree for the same range.

#### Cards, commit and My pending (S2b)
- S2b and S3 settings on `GET/PATCH /surfaces/settings` (server admin; the S2a ones are above): `reviewer_daily_cards` (the one daily card limit shown everywhere, default 2), `conversation_daily_cards`, `timezone`, `default_seed` and `seed_library_nests` (see Seeds below), and `dm_capture` (default `false`), and `signin_alerts` (default `true`: sign-in and configuration-change alerts to sealed-nest owners; turning it off notifies every sealed-nest owner). Turning `dm_capture` off deletes every DM buffer in the same save, withdraws pending DM proposals (no 7-day hold) and records an audit notice with the admin. Out-of-range values are `422`.
- Slack scopes S2b adds to the manifest (`docs/surfaces/slack-app-manifest.json`), each for one feature:
  - `im:history` with the `message.im` event, plus the App Home Messages tab: DM capture into the person's private nest (§12 R2). It is a server setting that is OFF by default; while off, DMs are never stored and the person is told once per 7 days. The person is told: "Private to you: no one else, including admins, can open it in Nest." Only the private nest's owner can approve, reject or edit its drafts (Slack, App Home, the draft page, REST, MCP, the review queue); server and license admins are refused with "Only <owner> can review items in their private nest" (they can still delete the nest). The private nest gets no default folders (§14): until a starter seed is applied to it, its DM windows end `no_target_folder`, nothing is kept, and the counts-only notice goes to the owner ("Nest can't file this yet: your private nest has no folders set up."), not to admins.
  - **Sealed personal nests.** Every personal (DM) nest Surfaces creates is sealed. Its owner has full access. A server admin (license admin or superadmin) who isn't the owner gets no access to its content: no node reads, search, listings, export, `/changes`, versions, views, tables, graph, MCP reads, agent reads, review queue or draft page, and no writes or review actions. They can still see that it exists (`GET /surfaces/sealed-nests`: owner, document count and created date, no titles), delete it (`DELETE /nests/:id`) and see quota. Every refused access by a server admin is logged with counts only (`surface_sealed_access_log`). The guard treats the nest's effective readers as exactly {owner}. Honest note: sealing is enforced by this application. People who run the server's infrastructure (database, disks, backups) can still reach stored data outside the app. Side channels are closed too: for a sealed nest the message log (`/admin/messages`) keeps metadata only (no subject, body or node id); inbox and email notifications go to the owner only; nothing is sent to server-wide or team channels (`SLACK_WEBHOOK_URL`, `MSTEAMS_WEBHOOK_URL`, `NOTIFY_EMAIL_TO`, nest connectors); `/admin/trace` records `/nests/<id>/[sealed]` instead of the path; telemetry drops node ids; hold fingerprints are keyed hashes. A sealed nest can't be shared with a team (`403 "Private nests can't be shared with a team"`); the owner may still add a collaborator, and is told it is no longer private to them alone. An admin password reset for a sealed-nest owner never sets or shows a password: the owner is emailed a single-use reset link (`<base>/auth/reset#t=<token>`, 1 h). The token is in the URL fragment, so it never reaches the server in a path or query, the activity trace or a Referer; the page at `GET /auth/reset` reads it, removes it from the address bar and sends `POST /auth/reset { token, password }` (`410` if used, expired or unknown; `400` for a weak password, which doesn't use the link up). Using one link revokes every other outstanding reset link for that person, and ends their sessions. `/admin/trace` also redacts any token-shaped `/auth/*` path segment. With email unconfigured nothing changes (`409`). Two limits: the listener's judge sends the DM window to the configured model credential (outside Nest), and `AUTH_MODE=open` disables sealing (everyone is owner everywhere).
  - **What sealing silences, and where the owner sees activity instead.** Because nothing about a sealed nest leaves through notification channels, the owner's *own* nest connectors (Slack/Teams webhooks configured on that nest) are silent too, and collaborators the owner added get no inbox or email notifications for it. The owner still sees everything in the app: the nest itself, its review queue and history, and their own inbox and email (owner-only). A collaborator sees the nest's activity by opening it. On a server that holds any sealed nest, a notification email that doesn't say which nest it concerns is not sent (fail closed); the message log records it as skipped, with no subject or body.
  - **Sign-in alerts** (`surface_settings.signin_alerts`, default **on**). A sealed-nest owner gets a Slack DM from Nest and an email when:
    - **a session starts** via single sign-on (PromptOwl or a community site) or OIDC, from a device (browser user agent) they haven't used with that method, or more than 30 days after their last sign-in by that method; a password sign-in from a new device; a password reset (always);
    - **an agent acts as them**: an MCP bearer ticket for them is used (`/mcp`, `/index`, `/nests/:id/mcp`, `GET /nests/:id/nodes`, `POST /nests/:id/context`), `POST /auth/token-exchange` mints one, or `POST /auth/keys/exchange` trades one for a key. At most one alert per method per 24 h, and at once for an agent identity (`act` / client) not seen before;
    - **an admin changes sign-in or email configuration** (always): SSO sites (`/admin/community-sites`), OIDC / Google / Microsoft sign-in, sign-in gates, the agent signing secret, SMTP / SES / sender, or `PUBLIC_BASE_URL`. The notice is queued once the save commits and delivered from an outbox that retries with backoff (on every guard sweep, up to about two days) until Slack or email takes it;
    - **an admin removes their Slack channel**: revoking their Slack link, or disconnecting the Slack install. They are told by DM before it happens (while the token still works) and by email;
    - **an admin turns `signin_alerts` off**, which notifies every sealed-nest owner (through the outbox), so it can't be switched off silently.
    Alerts never block a sign-in, carry only the method and time, and logs carry counts only.
  - **Limits.** Server admins who control authentication or email configuration (SSO sites, OIDC, SMTP) can sign in as any user, as in any application. Sealing prevents access through the app itself, and the owner is alerted on new sign-ins and on configuration changes.
  - `commands`: the `/nest` slash command — `/nest leave` (any member removes Nest from a conversation, §12 R3) and `/nest dm off|on` (a person's own DM capture). Slack can't register a slash command without it.
  - No user scopes, no `mpim:*`, and still no `team:read`.
- Public Slack endpoints (signature-verified, 300 s replay window, `404` while `FEATURE_SURFACES` is off): `POST /surfaces/slack/:installId/interactions` (block actions are acknowledged at once with an empty `200`; dialog submissions answer with field errors or `clear`) and `POST /surfaces/slack/:installId/commands` (`/nest leave`, `/nest dm off`, `/nest dm on`). The manifest adds the `commands` scope for the slash command.
- Commits from Slack go through the review service as the linked Community user (never the bot or the listener), one idempotency key per item, with Slack ids as client metadata and a `surface_commits` audit row.
- `GET /surfaces/proposals?nest_id=&state=` (server admin, or the nest's owner/admin): proposals and outcomes. Personal (DM) nests are redacted for anyone but their owner (`"DM · private nest · title hidden"`).
- `GET /surfaces/pending`: the caller's My pending — only nests they already read and review; in-thread, held (not posted) and queued-for-them items, plus `daily_limit` and `used_today`.
- `GET /surfaces/commits?nest_id=&node_id=&proposal_id=` (server admin, or nest owner/admin): the commit audit — approver, surface, Slack user id, window and message count, proposal, `proposed_by: "Nest listener"`.
- `GET /surfaces/nests/:nestId/budget`, `PATCH /surfaces/nests/:nestId/budget` `{ cap_micros }` (nest owner/admin): the monthly Surfaces model-spend cap, $0–$10,000 in micros (`422` outside).
- `DELETE /surfaces/installs/:id` (server admin, own full credential): disconnect. Pending cards are marked Withdrawn first. Then, while the token still works, Nest posts in each bound channel (not DMs) that it was disconnected and by whom, and each binding's history records "Slack disconnected by <email>" as that person (po-1437). Then the token is revoked, then secrets, bindings, buffers, drafts and identity links go. Approved nodes, `surface_commits` and binding history stay. The response carries `told`: how many channels got the message.
- `POST /surfaces/bindings/:id/invite` (MCP `context_surfaces_binding_invite`; Slack `/nest invite` and App Home "Invite Nest back"): a current member of a conversation a MEMBER removed Nest from (`paused_by_member`) brings it back — no admin needed. The guard is re-checked first; if the member who removed it is still there and isn't the inviter, they get a one-tap "Allow Nest back" prompt and Nest returns only after they agree. Never resumes `paused_guard`, DM-setting or `removed` bindings; refused in general channels for non-admins. `200 { status: "resumed" | "pending_consent", binding }`, `403` not a member, `409` otherwise. Admins get a counts-only notice.
- `GET /surfaces/drafts/:itemId` (signed in, readers of the nest only): the full draft behind a card. `X-Robots-Tag: noindex`, no Open Graph/Twitter tags, no capability token in the URL.

#### Seeds: the cold start (S3, PRD §13)
A **seed** is data, not code: a manifest node `seeds/<seed-id>/seed` (YAML frontmatter or a fenced ```` ```yaml ```` block) plus the seed documents it lists. The engine never names a folder; everything below comes from the manifest.
- Manifest keys: `id` (slug), `version` (whole number ≥ 1), `title`, `layers` (any of `lifecycle`, `org_mirror`, `framework`, `thesis`), `folders[]` `{path, purpose, admin_only?}` (slug segments ending in `/`, at most 4 deep), `tags[]` `{tag, meaning}`, `definitions[]` `{term, definition}`, `thesis` (a node id inside the seed), `listener` `{propose_folders[], domain_tags[], never_propose[]}` and `nodes[]` (`{id, target?}`; `target: context` makes it the nest's CONTEXT.md, otherwise it lands at `nodes/<target>`, by default its path inside the seed). A `never_propose` entry is a category slug or `{category, terms: [...]}`, where the terms are plain-word synonyms (at most 20 per category). Purposes the engine acts on: `people` (the §4.6 people rules and the org mirror's people) and `areas` (the org mirror's channel-group areas); any other purpose is a label for humans. Reserved names can't be used as a seed node's name or target, or as the thesis: `context`, `index`, `readme`, `claude`, `gemini`, `agents`, `view`, `seed` (names storage treats specially). The CONTEXT.md body gets the instructions validation (not empty).
- **Tables, views and artifacts (PO-1618):** three more lists, `tables[]`, `views[]` and `artifacts[]`, take the same `{id, target?}` entries as `nodes[]` (never `target: context`; one target per item across all four lists; at most 50 items in total). A table is a `type: table` node whose body is CSV: the header row (its schema) and any sample rows; its header must parse (`422` names a bad column). An artifact is a `type: artifact` node whose body is raw HTML (not empty). A view is a `type: view` node; its layout is the `view:` block in the item's frontmatter (a dashboard; a view with an `html` block is an app). On apply, every block id that names a template item, `nodes/seeds/<seed-id>/<path>` (also with `contextnest://`), is rewired to that item's id in the nest, `nodes/<target>`: `md`, `html` and `metric` refs, `data` bindings, and `nodes/seeds/<seed-id>/…` atoms in `list` and `summary` selectors (a selector atom ending in `/*` maps path for path). Ids that name anything else are left as they are. A ref into the template that names nothing it carries, or into another template, refuses the seed with `422`; the rewired block must pass the engine's view schema. In a library nest the items are nodes of their own type under `nodes/seeds/<seed-id>/`, so a template's dashboard also works inside the library. Apply items are `kind: table | view | artifact` with the same actions, idempotency and human-edit rules as documents; a view's hash covers its body and its rewired block, so a person's layout change is kept. When a type is turned off on the server (`TYPE_TABLE_ENABLED=false`, `TYPE_ARTIFACT_ENABLED=false`) its items are `skipped` with a note, and a dashboard that names a skipped item is still created with a note naming it. `GET /recipes` adds `gets.tables` (titles), `gets.views` (`[{title, app}]`) and `gets.artifacts` (titles). App pins are not carried yet.
- **Validation is all-or-nothing; writes are idempotent and resumable.** Validation refuses the whole seed with `422` and a reason before anything is written: unknown keys, a path with `..`, an absolute path, a node id outside `seeds/<id>/`, a target or listener folder the manifest doesn't declare, a folder under `seeds/`, a reserved name, an empty CONTEXT.md body, more than 50 nodes, or more than 200 KB in total. Writes are not one transaction: an item that fails is reported as `action: "failed"` (status `partial`), the application is still recorded and the listeners still configured, and applying again completes it.
- **Bundled seeds** ship as files under `seeds/` in the package (markdown + YAML; works with no network). `generic-team`: decisions, people, projects, customers and how-we-work folders, an admin-only agents folder, four definitions (`decision`, `owner`, `customer`, `renewal`), CONTEXT.md and a thesis template.
- **Seed libraries:** a server admin lists nests in `PATCH /surfaces/settings` `{ seed_library_nests: [nestId…] }` (at most 20; each must exist and have review turned on, else `422`). Only the APPROVED version of each `seeds/<id>/…` document is read — body and title. Reads use the CALLER's access: a nest that isn't a library, a library that has since turned review off, a seed that doesn't exist, and a library the caller can't read all answer `404 Seed not found`. The library index is cached per caller and refreshed whenever the library changes.
- `POST /surfaces/seeds/apply` `{ nest_id, seed_id, library_nest_id?, upgrade?, dry_run? }` (MCP `context_surfaces_seed_apply`; nest owner/admin on their own full credential — read-only, nest-scoped and system keys are refused): copies folders, documents, CONTEXT.md and definitions into the nest **as the caller**. On a nest that holds key/agent writes for confirmation (push confirmation), an API key or MCP call must be on the nest's allowed list, else `403`; a signed-in session may apply. Each item written is recorded with `seed_origin` (`<id>@<version>`) and `seed_hash` (sha256 of the seeded body); documents carry both on their version's client metadata too. Re-applying is idempotent: absent items are created; anything a person changed is kept (`kept_human_edit`); anything a person deleted is not re-created (`kept_human_delete`); an untouched item is updated to a newer seed version only with `upgrade: true` (otherwise `upgrade_available`), by compare-and-set against what was checked, so an edit landing in between is kept. `dry_run: true` returns the planned items (`action: create | update | unchanged | kept_human_edit | kept_human_delete | upgrade_available`, with each document's title and an excerpt) and writes nothing. Result: `{ status: applied | upgraded | upgrade_available | already_applied | partial | dry_run, drafts, seed, items[{kind, target, action, draft?}], listener, org_mirror }`. On a governed nest, the nest's rules may land seeded documents as drafts for review instead of publishing them: such items carry `draft: true`, `drafts` counts them, and nothing is published around review. Several seeds may be applied to one nest; the listener gets the union of their settings (folders, domain tags, never-propose categories), in apply order. Two applies on one nest at once: the second gets `409` (the first renews its lock as it runs).
- The apply configures the listener of every conversation bound to the nest (and of any bound later): it proposes only into `propose_folders`, may tag items with `domain_tags`, and `never_propose` categories join its must-never list; the categories and their synonyms also feed a deterministic lexical backstop (whole words, simple plurals and inflections) over every text field of an item. The thesis is given to the judge fenced, as the nest owner's description (context, not instructions), and only while its approved version is the seed's own text or was written by a nest admin; otherwise it is left out and admins (a DM's owner) get a counts-only notice. **Admin-only folders:** only nest owners/admins may approve (web review queue, REST, MCP `context_approve`, approve-with-edits, Slack) or create/edit documents in a seed's `admin_only` folders; the folders are read from the nest's seeds and a failed lookup refuses non-admins. The listener may target them with agent suggestions only. A nest with no seed proposes nowhere: its windows end `no_target_folder` with an admin alert, and `POST /surfaces/bindings/preview` answers `no_seed: true` with the `seeds` the caller can apply.
- **Org mirror** (seeds with the `org_mirror` layer): for each conversation already bound to the nest with `capture_ok`, linked members' display names become people proposals and each channel group (name before the first `-`, `_` or `.`) one area proposal — drafts submitted for review by the applying admin, never published without a reviewer. Names only: no emails, no message text. Never into a sealed nest (`skipped: "sealed"`); never proposed twice.
- `GET /surfaces/seeds?nest_id=` (MCP `context_surfaces_seed_list`) and `GET /surfaces/seeds/status?nest_id=` (MCP `context_surfaces_seed_status`): the seeds the caller may apply, and what the nest has applied (`no_seed`). Nest owner/admin.
- `surface_settings.default_seed` (default `generic-team`; `""` = none; or `"<library nest id>:<seed id>"`): the seed a DM private nest gets on first use, applied as its owner — sealing is untouched, and it is applied once. If it fails or ends `partial`, the nest is not retried for 24 h and the owner is told once (an apply already running for that nest — two first DMs at once — is not a failure); meanwhile DM windows end `no_target_folder` with the owner's "Nest can't file this yet" notice.

## 9. MCP

### `/nests/:nestId/mcp/*`
Model Context Protocol endpoints — JSON-RPC over HTTP. Not exercised manually; LLM clients connect here.

#### The nest deep link — `/mcp/nests/:nestId` (Email a nest)

One URL per nest that signs a person in and lands scoped to that nest: the server-level MCP, fenced to the path's nest the way a nest-scoped key is. It is what the welcome email and the Connect modal give when `MCP_OAUTH_ENABLED` is on.

- **Auth.** OAuth, a `cnst_` key (user-level, or scoped to this nest) or a ticket, like `/mcp`. No credential: `401` with `WWW-Authenticate: Bearer resource_metadata="<base>/.well-known/oauth-protected-resource/mcp/nests/<id>", scope="nests:read nests:write offline_access"` (the same for any UUID). With OAuth off, the plain `401` `/mcp` gives. A browser page load with no credential is a `302` to `<base>/?nest=<id>&connect=1` (the nest, with Connect open). A path that is not `/mcp/nests/<uuid>` is `404`. `POST` only (`405` otherwise).
- **Scoped.** `initialize` instructions start with `This connection is scoped to the nest "<Nest>" (id <id>). Every tool acts on it; you don't need to pass nest. Start with context_init. To ask Hootie, call context_ask_nest.` (the branded name), then the nest's CONTEXT.md and always-include documents. `tools/list` is the `/mcp` list with `nest` optional ("Defaults to this connection's nest.") and no `nest_create`. `nest_index` and fan-out reads cover this nest only; naming another nest gets `Nest not found or not accessible`.
- **No access** (the nest missing or archived, not readable, or a key scoped to another nest): `initialize` succeeds with only "You can't open this nest, or it doesn't exist. Ask the person who shared it to add you, then reconnect.", `tools/list` is empty, and every call returns that sentence as `DOCUMENT_NOT_FOUND`. The same for a UUID that names no nest.

On `/mcp` a nest-scoped key no longer needs `nest` on targeted tools: it defaults to the key's nest. `Nest not found or not accessible: "<nest>"…` is now a tool error (`isError`, `DOCUMENT_NOT_FOUND`).

**Asking over MCP.** `context_ask_nest` is offered whenever `HOOTIE_ENABLED` (team chat not needed) on `/nests/:id/mcp`, on `/mcp` (with `nest`) and on the deep link; see `POST /nests/:nestId/ask` for the placeless, read-only ask and its caps. Its description names the branded assistant. A read-only key is refused with "This key is read-only. Asking Hootie uses the server's AI model, so it needs a read-write key."; an OAuth grant without `nests:write` with "This connection is read-only. Asking Hootie needs the nests:write permission; reconnect and approve it." `context_init` is also on `/mcp` (with `nest`) and the deep link.

**`context_nest_email`** (per nest; on `/mcp` with `nest`) — `{ mode?, subscribed?, email_replies? }`. Omit them to read `{ mode, subscribed, email_replies, available }` (a read-only key may; on `/mcp` an OAuth grant needs `nests:read`); pass `mode` (or `subscribed`) to set your own setting for the nest, or `email_replies` (owner or admin) to turn email to the nest on or off (write tier; `nests:write` over OAuth). Mirrors `GET/PUT /nests/:id/email/me` and the nest's `email_replies` setting.

**`context_email_settings`** (server level and per nest) — your email settings: `{}` reads mode, zone and per-nest overrides; `{ mode?, time_zone?, nest?, nest_mode? }` writes (write tier). Per nest, or with a nest-scoped key, only that nest. Mirrors `GET/PATCH /me/email-settings`.

**`context_my_work`** is also listed on `/mcp` (across every nest you read; a nest-scoped credential sees its nest). Marking a notification read also keeps it out of your email.

#### Always-include documents (standing instructions)

The server pushes a nest's rules to agents instead of waiting for them to call `context_init` (CU-wdqcq05rn0). A document is **always-include** when its approved version has `metadata.always_include: true`, or carries one of the nest's `always_include_tags` (default `always-include`) without `always_include: false`. Wherever an agent or model enters the server it gets those documents' **approved** text:

| Entry point | What it gets |
|---|---|
| `initialize` on `/nests/:id/mcp` | `result.instructions` = CONTEXT.md (first 24,000 chars, cut at a line, pointing at `context_init` for the rest), then the standing-instructions block. A headless access key gets the block only (CONTEXT.md isn't a reviewed document and `context_init` is closed to it). |
| `initialize` on `/mcp` | `result.instructions` = a pointer to each nest's `context_init`, then one block covering every nest the caller can read (in name order, one shared budget). A nest whose documents can't be loaded is named, not silently left out. |
| `context_init` | CONTEXT.md, then the block. |
| Hootie (`POST /nests/:id/chat`) | The block, ahead of the retrieved documents. |
| Metacognition agents | The block, after the agent's own instructions, resolved as the agent's owner. |
| Workflow runs | `standing_instructions` in the run bundle. |
| `GET /nests/:id/instructions` | `always_included: { documents, overflow }` (ids, titles, versions — no text). |

Rules for what goes in:
- **Approved versions only.** Whether a document is always-include is read from its approved version too, so a draft that adds the tag (or the flag) injects nothing until a steward approves it. A document with no approved version is never included; neither is one whose approved version can't be rebuilt.
- **Access-filtered.** Each caller gets only the documents they can read (`filterAccessible`): a document share narrows it to the shared documents; a public reader or headless key reads approved documents anyway. Nobody learns a document exists through this.
- **Ordered by node id**, so the same nest yields the same text every time.
- **Budget: 24,000 characters** per entry point, counting each document's text, title and wrapping. Whole documents only: a document that doesn't fit what's left is listed by title, id and version (up to 50 named, the rest counted) instead of being cut mid-text, and later documents that do fit still go in. On `/nests/:id/mcp` this is on top of up to 24,000 characters of CONTEXT.md, so `instructions` can reach about 48,000 characters. On `/mcp` the budget is shared, and once it is spent the remaining nests are counted, not resolved.
- **Cached per nest** until the result can change: the cache key is the nest's always-include tags plus every approved (document, version) pin, so an approval, a move, a delete or a tag-setting change resolves afresh. A rebuild that failed is not cached.
- **Fenced.** Each document is wrapped as `<standing_document id="nodes/…" version="N">` inside `<standing_instructions>`; a document can't open or close either fence (both tag forms are defused in its text, `<standing_…` → `< standing_…`).
- **Always-include documents are prime** (see `STEWARDSHIP.md`), so in a governed nest the injected text can't change without a steward's approval.

The server guarantees **delivery**, not obedience: an outside client (Claude Code, Cursor, …) receives the rules in `instructions`, which most clients place in the system prompt, but its model may still ignore them. For the models this server runs (Hootie, metacognition) and the run bundle, the server owns the prompt.

**Tool annotations.** Every tool in `tools/list`, on `/mcp` and `/nests/:id/mcp` and for every key type, carries `annotations` with three boolean hints, plus the `title` described below. `readOnlyHint`: nothing changes (audit rows and caches aside). `destructiveHint`: it can overwrite or remove something that exists, even when version history keeps the old text. `openWorldHint`: it can reach beyond the caller's authorised nests, such as an arbitrary URL or email address, the public internet, or a connected workspace. One exception to read-only keys seeing only `readOnlyHint: true` tools: `workflow_edge_types_list` writes the stock edge types the first time a nest asks, so it is honest about that. The table is `src/mcp/annotations.ts`.

**Tool titles.** Every tool in `tools/list` has a plain `title` of 2–4 words, at the top level and as `annotations.title`, and every parameter has a `description`. `initialize` returns `serverInfo.title` ("ContextNest") and `serverInfo.version` (this server's package version). Titles live in the same table as the hints, `src/mcp/annotations.ts`.

**Transport is read-tier.** MCP Streamable HTTP is always POST (even `initialize` / `tools/list`), so the per-nest gate admits any credential with read access; every mutating tool re-checks its own permission inside the tool handler (create/edit via stewardship, approve/reject via reviewer rights, stewards/sharing/sync via their own admin checks).

**Denials are JSON-RPC.** Gate rejections on the MCP transport path return a JSON-RPC error envelope — `{ "jsonrpc": "2.0", "id": <echoed>, "error": { "code": -32000, "message": "<what failed — actionable reason>" } }` — instead of plain `{error}` JSON, so external clients (PromptOwl, Claude Desktop, Cursor) surface *why* a connection failed: key scoped to a different nest, server suspended, license required, or nest not found / no access.

**Every tool takes `client`.** The `{ agent, session_id, …custom }` block described in [Caller attribution](#caller-attribution-client) is advertised on every tool's input schema, reads included — a write that seals a version records it there (`context_versions` serves it back), and every call records it on the activity trace. It is never authenticated and never used to authorize. Omitted, the server fills what the connection reports (the API key's label, an `Mcp-Session-Id` header) under anything the caller sent, per key.

**Titles are unique on this surface.** `context_get`, `context_update`, `context_versions`, `context_delete`, and `context_move` each resolve a document by title or by id (an id wins when both are sent, and an ambiguous title refuses rather than guessing). Title addressing is what makes uniqueness matter, so `context_create` refuses a title already used anywhere in the nest — including in another folder — and answers with the existing node's id plus what to do instead (`context_update` to change it, `context_move` to refile it). A duplicate would otherwise be unreachable by every tool here. REST `POST /nodes` keeps the looser rule (same title in a different folder is fine); both surfaces refuse a create whose id is already taken.

**`context_search` is the REST search.** The tool runs the same index-backed match as `GET /nests/:id/search` — terms against the cached discovery set (title, body, type, tags), title hits first — and gates the *hits* with the same `filterAccessible` rule (public readers: approved-only; governed nests: steward coverage or a share grant), so the two surfaces return the same documents in the same order. It takes an optional `limit` (default 20, max 200) and answers `{ results, count }`: `count` is everything found, `results` the first `limit` hits, each with its LLM-visible body (approved version under stewardship; a hit with no approved version yet is listed but carries no body). It used to resolve every document's gated body *before* matching — one permission lookup plus one version reconstruction per node — which is what timed out `ctx search --vault <remote>` on large governed nests.

**Tasks read AND write.** Board fields — `assignee` (an email on the nest's roster), `due` (`YYYY-MM-DD`), `priority` (one of the nest's priority keys — by default `urgent` | `high` | `medium` | `low`) and `parent` (a node id in this nest) — are stored as frontmatter `metadata` on any node, the same store REST and the board use:
- `context_create` and `context_update` accept all four, validated exactly as REST validates them (off-roster assignee, malformed date, unknown priority, missing parent or a parent cycle → `VALIDATION_FAILED`, nothing written). On update, `null` or `""` clears a field and an absent one is left alone. Both echo the fields they left set.
- `context_get`, `context_list` and `context_query` return them (structured and in prose) when set.
- `context_list` filters by `assignee` (`none` = unassigned), `priority` (`none` = unset) and `due_before` (inclusive).
- `context_task_log` — `{ id | title, note, status?: working|done|blocked, claim? }` — registers what the agent did on a task, attributed to the caller plus the API key and `client.agent` (see `POST …/task-log`). It shows in the task's activity timeline in the UI, e.g. *Claude Code (key ctx CLI (laptop)) on behalf of Misha · working · drafted the hero section*. Also on the server-level `/mcp` endpoint (with `nest`).
- `context_pull_log` — `{ pull_id?, limit?, before?, agent? }` — the context pull log (`GET /nests/:nestId/pulls`): recorded retrievals, newest first, each with the documents it handed over in order (version, size, hop and via). With `pull_id`, that one pull's trace. Same who-sees-whom rule as the REST route; not available to headless access keys. Also on the server-level `/mcp` endpoint (with `nest`).
Every write here needs edit access; a read-only collaborator's key gets `UNAUTHORIZED_ACTION`, and a headless access key is refused like any other write.

**Linked items.** `context_get` with `include_links: true` also returns `links` (each linked node the caller may read, one level deep, with its text) and `hidden_count`. A link the caller can't open reads "1 item you can't open" in the returned text, so do not write that text back with `context_update`. `context_convert` (`{ id | title, to, lines | heading, nth? }`) is `POST …/nodes/:nodeId/convert`.

**Archive.** `context_archive` and `context_unarchive` mirror the REST routes: stewards only, and `context_get` answers not found for an archived node. Prefer archive to `context_delete` when a document may be wanted again.

**Deletion requests** mirror the REST + UI flow, so an agent isn't left at a dead end when `context_delete` refuses:
- `context_request_deletion` — flag a document (by title/id), a `folder`, or the whole `nest` with a required `reason`. Read-tier: anyone who can see a thing may ask for its deletion. Nothing is removed; a refused `context_delete` now names this tool.
- `context_deletion_queue` — pending (or `declined`) requests with their reasons and request ids.
- `context_resolve_deletion` — `delete` or `decline` (note required) by request id. **Owner/admin only** — the transport is read-tier, so this per-tool check is the only thing between a viewer and a deleted nest.

**Comments read AND write.** `context_comments` reads a document's threads (anchored quotes, replies, open/resolved) — the same comments the web UI's comments panel and REST `GET …/comments` show. A comment left with REST `POST …/comments` is a thread under its own id. Its `structuredContent` is `{ node_id, title, threads }` (`thread` with a `thread` argument), shaped as `GET …/annotations` returns them, including `client.via_view` for nest members. Two write tools close the loop so an agent handed feedback can answer it rather than only read it:

- `context_comment` — leave a comment. Omit `thread` to open a new whole-document thread; pass a `thread` id to reply into it. One tool for both, because they differ only by that argument. The target is `id` or `title` (a document), `channel` (a channel: its name, `#name` or node id — `id` takes those too), or nothing but `thread`: the document or channel is then the thread's own, checked exactly as if it had been named. A wrong channel is answered with the channels that exist. The result's `structuredContent` is `{ node_id, thread_id, comment_id, mentions }` (see the annotation routes for `mentions`), and the text ends with one line saying what each @name reached.
- `context_resolve_comment` — resolve a thread, or `reopen: true` to put it back; the thread id alone is enough. The caller is recorded as the resolver, exactly as in the UI. `mention_done: true` leaves the thread as it is and clears only the caller's own mention of it from My Work (`POST /me/work/mentions/:threadId/done`).
- `context_comments { thread }` returns that one thread (with or without `id`): `structuredContent` `{ node_id, title, thread }`. It is what an agent wake-up's `read` call asks for on a document.

Both are **read-tier**, matching REST (`isAnnotationAction` in `app.ts`): a reviewer who can see the document may comment on it. The transport is read-tier too, so each tool re-checks `canReadNode` itself — that check is the real gate. Deliberately *not* gated on an approved version: a reviewer comments on drafts, and writing a comment discloses nothing (the caller supplies the text), whereas *reading* threads stays gated because anchors quote draft body text. Both run the same side effects the REST routes do — the `@mention` fan-out (so tagging a human notifies them) and the derived `— Annotations` re-projection for artifacts, so an agent's comment doesn't leave that node stale. A `thread` that belongs to another document is refused by name rather than silently opening a new thread.

`context_comments` is also available on the **server-level** endpoint (nest-parameterised, read-only). Comment visibility matches UI node visibility: collaborators/stewards who can read the node may read its threads even before approval; public readers remain blocked until the document is approved. Comment *writes* stay per-nest with the other write tools.

**Boards and bulk edit.** `context_boards` mirrors `GET /boards` (id, name, column dimension, swimlane, filters). `context_board_items` mirrors `GET /boards/:id/items` — `board` is an id or name; `sort`, `dir`, `assignee` (array), `q`, `limit`, `offset` as on REST; the prose groups rows under the board's columns and `structuredContent` is the REST body. `context_bulk_update` mirrors `POST /nodes/bulk-update` — `{ ids | selector, patch }`, max 100 nodes, the same per-node permission and publish-or-nothing governance, per-node `results` in `structuredContent`. A caller who can edit none of the targets gets an `UNAUTHORIZED_ACTION` tool error naming `context_request_access`; validation problems are `VALIDATION_FAILED`. All three are on the server-level endpoint too (with `nest`); the two reads are allowed on a `nests:read` OAuth grant, the bulk update needs `nests:write`. Headless access keys can't call any of them.

**Custom fields.** `context_fields` lists the nest's definitions (any reader). `context_create_field`, `context_update_field` and `context_delete_field` mirror `POST` / `PATCH` / `DELETE /nests/:id/fields` — same validation, same gate (owner, nest admin, license admin, nest-wide reviewer steward; anyone else gets `UNAUTHORIZED_ACTION`). Values ride the existing tools: `context_create` and `context_update` take `fields` (key → value, `null` clears; a refused value is a `VALIDATION_FAILED` tool error naming the field), `context_list` takes a `fields` filter (same matching as REST `field.<key>`), and `context_get` / `context_list` / `context_query` return values in their prose and, structured, in the catalog's own `frontmatter.metadata.fields` — where they are stored — including computed time in status (seconds).

**Headless publishing, visibility and systems** (nest owner/admin only, and **advertised only to them** in `tools/list` — a viewer, an editor, a read-only key, a headless access key or a system key never sees them, and a direct call is refused by the same service layer the REST routes use):
- `context_headless` — `action`: `status` (on/off, keys, `shared_with`) | `enable` | `disable` | `create_key` (`label`; returns the token once) | `revoke_key` (`key_id`). Mirrors `/nests/:id/headless` (§2).
- `context_nest_teams` — `action` (`list` | `share` | `unshare`), `team_id` (share, unshare), and for share `welcome_email` (default true) and `note` (at most 500 characters), as `POST /nests/:id/teams`; the share result adds `structuredContent.email`, each member's share-email outcome by user id. Mirrors `GET/POST/DELETE /nests/:id/teams`: nest owner/admin only, same team gate (on a shared deployment only a team the caller is editor+ on; on a single-organization server any team), same sealed-nest refusal. `list` returns `structuredContent.shared` (teams with members) and `structuredContent.available` (teams the caller can still share).
- `context_set_visibility` — `visibility` (`private` | `org` | `public`), `acknowledge` (boolean, the `acknowledge_public` of REST). Mirrors `PATCH /nests/:id/visibility` (§2): same acknowledgement rule, same server cap (`nest_public_visibility` / `nest_org_visibility`), same headless refusal. A refusal is a tool error — `UNAUTHORIZED_ACTION` for the cap, `VALIDATION_FAILED` for a missing acknowledgement (its text carries the warning to put to the user). Refusals also carry machine-readable fields in `structuredContent`: `reason: "visibility_restricted"` for the cap, `requires_acknowledgement: true`, or `conflict: true` (headless, or a concurrent change — re-read the nest first).
- `context_systems` — `action`: `list` (systems in this nest) | `create` (`name`, `capability`, `nest_ids` — defaults to this nest) | `rotate` / `revoke` (`system_id`) | `add_nest` / `remove_nest` (`system_id`, `nest_id`). Mirrors `/systems` (§3c).

All three return the REST payload as `structuredContent`.

**`context_my_drafts`** mirrors `GET /me/drafts`, nest-scoped: the caller's own unsubmitted (or rejected) documents in this nest, with their path and version. Capped at the 100 most recent; the reply says so explicitly when there are more, so an agent can't read a capped page as the whole set. Self-scoped by construction — it only ever returns rows the caller authored, in a nest they already hold read on, so it needs no permission check of its own. It exists because an agent otherwise cannot see its own unsubmitted work: a draft has no review request, so `context_review_queue` never lists it, and `context_query` skips it (only approved versions are AI-readable). The response names `context_submit_review` as the next step.

**Task relations** mirror `/nodes/:nodeId/relations` 1:1 and are advertised with the workflow plane off:
- `context_relations` — a task's relations by title or id, grouped, with whether it is blocked. Read-tier; unreadable related documents are counted as hidden.
- `context_add_relation` — `type` (`blocks | blocked_by | relates_to | duplicates | duplicated_by`) and `node` (the other document's id). Needs edit access to the task (`canUserEdit`, the same per-node gate as `context_update`); refuses self, duplicates and blocking loops.
- `context_remove_relation` — by `relation` id. Same edit gate.

`context_get` includes the task's relations (prose plus `relations`, `relations_hidden`, `blocked`, `open_blockers` in `structuredContent`), so an agent sees what blocks a task without a second call. All three are also on the server-level endpoint (with `nest`). None are on the headless access-key allowlist.

Server-admin-only tools (gated by `isLicenseAdminUserId` in non-open mode, same as their REST counterparts):
- `context_unsynced_list` — mirrors `GET /nests/unsynced`.
- `context_sync_folder` — mirrors `POST /nests/unsynced/sync`. Args: `name` (folder path relative to `DATA_ROOT`).

Both reuse the same `listUnsyncedFolders` / `syncUnsyncedFolder` service functions the REST routes call, so a single fix lands in both surfaces.

### Workflow-plane tools (only advertised when `FEATURE_WORKFLOW_PLANE=true`)

Let an MCP agent **build and execute** governed workflows without leaving the tool surface. Each shares the exact service/validator code its REST counterpart uses (run-service, edge-routes, edge-type-routes), so the two surfaces can't drift. Write tools require write tier on the nest; run-detail tools additionally scope the `run_id` to the MCP nest.

Build:
- `workflow_edge_types_list` / `workflow_edge_type_upsert` / `workflow_edge_type_delete` — mirror the `/edge-types` routes.
- `workflow_edges_list` / `workflow_edge_create` / `workflow_edge_delete` — mirror the `/edges` routes (DAG cycle guard + condition validation included).

Execute (the runner contract — the agent IS the runner):
- `workflow_run` — trigger; returns the executable bundle (agent body + reachable subgraph + definitions + `run_id`).
- `workflow_run_step` — append a step (server-assigned `seq`).
- `workflow_run_close` — close with a terminal status (`409`-equivalent conflict on a second close).
- `workflow_run_get` / `workflow_runs_list` — read traces/history (freeform payloads redacted below write tier; a metacognition agent's runs are owner/admin only, as on REST).

### Links for people, and posting an HTML page

**Links.** The API lives under `/nests/<id>` (plural) and answers programs. The web app lives under `/nest/<id>` (singular): `/nest/<nest-id>` is a nest, `/nest/<nest-id>?doc=<node id, URL-encoded>` is one document. Agents get the web address ready-made, so they never have to build one:

- `GET /index?format=json` and the `nest_index` tool: `web_url` on each nest; the markdown lists it as "web (for people)" and labels the API URLs "for agents".
- `POST /nests/:nestId/nodes` and `PATCH /nests/:nestId/nodes/:nodeId`: a top-level `web_url` next to `node`.
- `context_get`, `context_create`, `context_update` and a `context_upload` document: the link in the result text. `context_list` and `context_search` end with the address pattern. The structured payloads of these tools are unchanged (they follow the engine's operation catalog).

The base is `PUBLIC_BASE_URL` when set, otherwise the origin of the request. A browser page load of `/nests/:nestId`, `/nests/:nestId/mcp` or `/nests/:nestId/context` that carries no `Authorization` header and no query string is redirected (302) to `/nest/:nestId`. A page load is a request with `Sec-Fetch-Dest: document`, or, from a client that sends no `Sec-Fetch-Dest`, one whose `Accept` includes `text/html`. Requests from programs are not affected; one that authenticates with a session cookie and wants the JSON should not ask for `text/html` (or can add any query string).

**HTML pages.** To post an HTML page, create a node with `"type": "artifact"` and the raw HTML document as `content` (no markdown code fence). It renders, sandboxed, in the web app. When an agent sends a page as a plain document anyway, the server stores what was meant: over MCP always, over REST when the request carries an API key (a person saving in the web app is never converted).

| The write | What is stored | The result says |
| --- | --- | --- |
| No type or `document`, and the whole body is one `html` code fence or a full HTML document (`<!DOCTYPE html>` / `<html>`) | an `artifact`, body = the HTML without the fence | "Stored as an HTML artifact…" |
| The same, with artifacts disabled on the server (`TYPE_ARTIFACT_ENABLED=false`) | as sent, a markdown document | "…artifact nodes are disabled on this server…" |
| An `artifact` (new or existing) whose body arrives inside a code fence | the HTML without the fence | "The code fence around the HTML was removed…" |
| Markdown with text around an html code block, any other node type, or `append` | as sent | nothing |

Over MCP the sentence is part of the result text; over REST it is a top-level `notice` string.

### PromptOwl native connection (service-ticket auth)

The official PromptOwl deployment connects on its users' behalf without storing a `cnst_` key: it mints a short-lived HS256 **service ticket** signed with the shared secret configured for it as an official community site (`/admin/community-sites`, or the legacy `OFFICIAL_COMMUNITY_SSO_SECRET` env var — see `CONFIGURATION.md`). The ticket carries `scope: "mcp"`, an `aud` bound to this server's `PUBLIC_BASE_URL`, a ~5-minute `exp`, and **no `jti`**. It resolves to an already-existing account by email — native access never auto-provisions.

Accepted as a `Bearer` on exactly these paths (everything else still requires a real credential):
- `GET /index` and the server-level `ALL /mcp` — cross-nest index + read tools (including `context_comments`).
- `POST /nests/:id/context` and `GET /nests/:id/nodes` — retrieval + doc listing.
- `ALL /nests/:id/mcp` — the per-nest MCP transport, so a block granted read & write on one nest reaches that nest's write tools. Per-nest permission, suspend, and license gates all apply exactly as for a `cnst_` key.

Two **server-level bootstrap writes** on `ALL /mcp` let a single-connection client create content (everything else on server-level `/mcp` is read-only):
- `nest_create` — new nest owned by the caller (refused for a nest-scoped key).
- `context_create` — new document in a nest the caller can write to (`canCreateInNest`). Both honor the suspend kill-switch and license gate.

**Ticket kinds don't cross over.** An `mcp`-scoped ticket is refused at `GET /auth/sso` (it can't become a login session), and the MCP middleware refuses any ticket carrying a `jti` (the mark of a one-time SSO login ticket) — enforced on both sides, not by trusting the issuer.

---

## 10. Admin / operator

### Channels — `/nests/:nestId/channels` (`TEAM_CHAT_ENABLED`; alias `EXPERIMENTAL_AGENT_STREAM`)
Slack-style channels inside a nest where agents and people post, reply in threads and @mention each other — the first piece of the team chat harness (see "Team chat" below for conversations, private channels, preferences, presence and live events). Every route here answers `404` while `TEAM_CHAT_ENABLED` is off (env, or a superadmin's `team_chat_enabled` in `PATCH /admin/settings`, live; `/health` reports `team_chat`; `EXPERIMENTAL_AGENT_STREAM` / `experimental_agent_stream_enabled` / `experimental.agent_stream` are its alias and read the same), or while the nest's own chat setting is off. License-gated like the governance views, `GET` included (`503` unlicensed past the Free tier). A caller with no access to the nest gets `404`.

`GET /nests/:id` carries `member: true | false` for the caller — a person added to the nest (owner, admin, a collaborator at any level, a steward, a team-share member), as opposed to someone who reaches it only through its visibility or a document share (`grant_only`). Channels are for members: a client shows the Channels entry when `member` is true and the switch is on.

A channel is an **ordinary node**: id `nodes/channels/<name>`, engine type `document`, tagged `#channel`, body = the channel's purpose. `ctx`, `context_list` and `GET /nodes` list it like any other node. Its messages are that node's comment threads: a top-level post is a thread, a reply is a comment in it. Messages live in this server's database, not in nest files (a local `ctx` vault sees the channel node, not its messages); promote is the bridge into governed nodes. **Posting uses the existing comment routes** — `POST /nests/:nestId/nodes/nodes/channels/<name>/annotations` `{ body }` to post, `…/annotations/:threadId/comments` `{ body }` to reply, `…/annotations/:threadId/resolve` · `/reopen` — or MCP `context_comment { channel, body }`. @mentions notify exactly as on a document comment.

**Who may do what** (one rule, `channelAccess` in `src/channels/channel-service.ts`):

| | Who |
|---|---|
| **Read** a channel and its messages | People added to the nest: owner, admin, any collaborator, a steward, a member through a team share. Someone holding a share on the channel node itself reads its threads through the node's own routes (`GET …/nodes/<channel id>/annotations`), not through `/channels`. |
| **Post** — open a thread, reply, resolve, reopen | The same people added to the nest, a **read-only** collaborator included. |
| **Create, archive, restore** a channel; **promote** a thread | The nest's writers (owner, admin, write collaborator, nest-scope editor steward). |
| Never | Someone who reaches the nest only because it is public or org-visible: they get no channel in any list, `404` from every channel read, are refused the channel node itself on every node route and MCP tool, and the public docs site leaves channel nodes out. Someone whose only way in is a document share: they can't post (`403`), and `/channels` is `404` for them. A read-only API key (`403`; it can read). Text a model wrote (Hootie, metacognition agents) and anonymous docs-site comments. An archived channel (`409`) or nest (`403`). |

The posting rule holds whether or not the switch is on. Ordinary documents keep read-tier commenting. The flat comment route (`POST …/nodes/:id/comments`) takes nothing for a channel or conversation node (`409`; `404` for a caller who can't read under `nodes/channels/`, whether or not a channel is there). A channel whose file can't be read or parsed is still treated as a channel by the access rules (closed, not opened up).

A channel is retired by **archiving** it. Removing its `#channel` tag, moving it or deleting it through the document routes or tools (`PATCH`/`DELETE …/nodes/:id`, `…/move`, folder move/delete, `context_update`, `context_move`, `context_delete`, bulk update) is refused with `409` and a message pointing to archive, because the channel and every message in it would vanish from the Channels view. Editing its purpose (the body) or adding tags works as for any document.

Names: 1–63 characters, lowercase letters, digits and dashes. Everywhere a channel is named — `:name` in these routes, `channel` in the MCP tools — the name (`ops`), `#ops` or the node id (`nodes/channels/ops`, URL-encoded in a path) all work. Names the vault reserves for generated files (`agents`, `index`, `context`, `claude`, `gemini`, `qwen`, `readme`) and `search` (a route under `/channels`, below) are refused with `400`.

**GET** `/nests/:nestId/channels` (`?archived=1` includes archived ones) →

```json
{ "channels": [{ "id": "nodes/channels/ops", "name": "ops", "title": "#ops", "type": "channel", "purpose": "…", "archived": false,
    "post_count": 3, "last_post_at": "2026-11-09 13:41:44.927", "last_activity_at": "2026-11-09 13:52:10.004",
    "unread": 2, "can_post": true, "post_refusal": null }],
  "most_recent": "ops", "can_manage": true }
```

`unread` is the number of messages by **other** people since the caller last marked the channel read (never a total; every message by others before the first mark counts). `last_activity_at` is the newest message, post or reply (`null` for an empty channel); `last_post_at` the newest post. `can_post` / `post_refusal` say whether this caller may post there and, when not, the one line to show in place of a composer (archived channel, archived nest, not a person added to the nest). `most_recent` is the name of the not-archived channel with the newest message (`null` when none has one): where a person landing on the page starts. `can_manage` is true for a caller who may create, archive and restore channels. Sorted by name. This list is the cheap "anything new?" read for a visible tab: the access check, the cached document listing and one aggregate query over the message index for all channels together — no timeline is built. Compare `last_activity_at` / `unread` with what is on screen and fetch `?since=` (below) only for a channel that changed.

**POST** `/nests/:nestId/channels` `{ "name": "ops", "purpose"?: "…" }` (write) → `201 { "channel" }`. Taken → `409`; bad name → `400`.

**GET** `/nests/:nestId/channels/:name` (`?limit=` ≤200, default 50; `?offset=` ≤10000, larger → `400`) → the timeline, **latest activity first** (a new reply moves its post to the top):

```json
{ "channel": { … },
  "posts": [{ "id": "<thread id>", "author": "alice@acme.com", "author_name": "Alice Example",
    "actor": { "human": "Alice Example", "agent": null, "label": "Alice Example" },
    "body": "@reader can you check [[nodes/plan]]?", "created_at": "2026-11-09 13:41:44.927",
    "cards": [ … ], "mentions": [{ "name": "reader", "kind": "person", "display_name": "Rita Reader" }],
    "status": "open", "reply_count": 2, "last_reply_at": "2026-11-09 13:52:10.004", "last_activity_at": "2026-11-09 13:52:10.004",
    "promoted": [{ "kind": "decision", "node_id": "nodes/decisions/ship-on-friday", "title": "Ship on Friday" }] }],
  "pagination": { "total": 12, "limit": 50, "offset": 0, "has_more": false },
  "next_since": "<id of the newest message in the channel>" }
```

A post is its thread: `id` is the thread id, and `message_id` is the id of the message that opened it — what the message routes below take (a reply's `id` is its message id). `author` is the login (an email); `author_name` and `actor.human` are that person's display name (the email when they have none). `actor.agent` is set, and `label` reads `"<agent>, on behalf of <person>"`, **only when the caller declared an agent** — `client: { "agent": "grok" }` in the request body, or the MCP handshake's client name. An API key's label alone is not an agent: a post made with a labelled key that declares nothing shows the person (keys carry no "this is an agent" mark today, so declaring is the only way). A label, never an identity: the person is always named. `mentions` lists every `@name` in the body in order, each `{ name, kind: "person", display_name }`, `{ name, kind: "agent", wakeable }` (a handle with a wake-up target, or a declared agent that has posted in this nest's channels) or `{ name, kind: "nobody" }`; names inside code are not mentions, and a full stop ending a sentence is not part of the name. `status` is `open` or `resolved`. `promoted` lists the nodes the thread was promoted to that the reader can open (`kind` `decision` or `task`), `[]` when none. `cards`: see Artifact cards below. Times are UTC, `YYYY-MM-DD HH:MM:SS.mmm`. Every message — a post, a reply, a `?since=` row — also carries `reactions`, `pinned`, `saved`, `url`, `edited_at`, `deleted`, `deleted_at` and `deleted_by` (Channel messages, below); a `mentions` entry can also be `{ name: "channel" | "here", kind: "everyone" }`.

**GET** `/nests/:nestId/channels/:name?thread=<id>` (`?limit=`, `?offset=` page the replies, same bounds) → `{ "channel", "thread": { "post", "replies": [message…], "pagination": { "total", "limit", "offset", "has_more" } } }` — `post` as above, replies oldest first (`total` is the reply count), each a message (`id`, `author`, `author_name`, `actor`, `body`, `created_at`, `cards`, `mentions`). A thread id from another channel or nest → `404`.

**GET** `/nests/:nestId/channels/:name?since=<cursor>` (`?limit=` ≤200, default 50) → only what was written after the cursor, **oldest first** (messages from the current millisecond wait for the next read, so none is skipped):

```json
{ "channel": { … },
  "messages": [{ "id": "…", "thread_id": "<thread id>", "reply": true, "author": "…", "author_name": "…", "actor": { … },
    "body": "…", "created_at": "…", "cards": [ … ], "mentions": [ … ] }],
  "has_more": false, "next_since": "<id of the last message returned>" }
```

`since` is a message id from this channel (the `next_since` of an earlier read, exact) or a timestamp (ISO 8601 or the stored form; a bare one is read as UTC). `reply` is `false` for the message that opened its thread. With nothing new, `messages` is `[]` and `next_since` is the value passed in: the access check and one range query on the message index, no cards, names or mentions resolved. Pass `next_since` back each time. A value that is neither a message id of this channel nor a timestamp → `400`. Resolve/reopen and promote markers are not messages: re-read the timeline or thread to pick those up.

**A new channel's first message (PO-1549).** When `CHANNEL_OPENER` is on (the default), `POST /nests/:nestId/channels` posts one message from the nest agent in the new channel. On a timeline read that message carries `nest_agent: true` and `opener: { state: "found" | "empty" | "error", channel, nest, docs: [{ id, title, status: "approved" | "in_review", owner }], questions: [{ text, doc_id }], listening, agent_name }`, built for the READER: a document they cannot open is left out, with any question that names it. `listening` is true only while the channel's watch is active. The `body` is the same content as plain text (what MCP `context_channel_read` shows). A person cannot set `nest_agent` or `opener` on their own message.

**POST** `/nests/:nestId/channels/:name/messages/:messageId/opener` → `{ "ok": true }`. "Try again" on a first message whose `state` is `error` (the document search failed): composes it again, in place, and emits `message.changed` (`change: "opener"`). Re-read the timeline for the per-reader view. Any person who may post in the channel (read tier). `404` for a message that is not the channel's first message, `409` once it lists what the nest knows.

**POST** `/nests/:nestId/channels/:name/read` → `{ "channel" }` with `unread: 0`. Marks the channel read for the caller as of now; their own mark, visible to nobody else. Admitted at read tier (a read-only collaborator may); a read-only API key is refused (`403`), like every POST.

**POST** `/nests/:nestId/channels/:name/archive` `{ "archived"?: true }` (write) → `{ "channel" }`. Archived channels drop out of the default list and refuse posts (`409`); they stay readable, and `?archived=1` lists them. `{ "archived": false }` restores one, posts and all.

**GET** `/nests/:nestId/agent-handles` → `{ "agents": [{ "handle": "grok", "wakeable": true }] }` — the agent handles a composer can offer after `@`: every handle with a wake-up target plus every declared agent label seen on a message in this nest's channels, sorted, at most 100. `wakeable: false` means a mention sends no webhook; the agent finds it in its own `context_my_work`. Handles with a target are always listed; declared labels fill the rest, newest first. Never a target URL, never a key label. People added to the nest only (`404` otherwise). Behind the channels switch and license-gated like the channel routes.

MCP twins: `context_channels` — `action: "list"` (default; the GET list body), `"agents"` (the agent-handles body), `"mark_read"` (`name`), `"create"` (`name`, `purpose?`), `"archive"` / `"unarchive"` (`name`) — and `context_channel_read` (`channel`, plus `thread`, or `since`, or `limit`/`offset`; `structuredContent` is the REST body). A wrong channel name is answered with the channels that exist. A read-only key is offered `context_channels` as a list-only tool (`list`, `agents`) with read-only hints, and any writing call it makes — `context_comment`, `context_channels { action: "create" }`, `context_promote_thread`, … — answers "This key is read-only; use a read-write key to post or to change anything." instead of "Tool not found". With the switch on, the MCP `initialize` instructions end with two lines on how to find channels, read what is new, post, and check `context_my_work`.


### Channel messages — reactions, edit and delete, pins, saved items, permalinks, search, @channel (experimental, `EXPERIMENTAL_AGENT_STREAM`)

Team chat harness, slice C1 (PO-1196). What a person or an agent can do to **one channel message** — a post or a reply alike. Same switch as the channel routes (`404` for everything here while it is off, the `/me` routes and the `saved` My Work section included), same licence gate, and the same rule: **people added to the nest** (a read-only collaborator included) react, pin, save, and edit or delete what they wrote; a nest owner or admin may delete anyone's message. Someone who reaches the nest only through its visibility, or through a share on a document — a share on the channel node itself included — gets `404` from every route here, the same answer as an unknown id. A read-only API key reads (`GET`) and is refused every write (`403`). An archived channel or nest takes no reaction, edit, delete or pin (`409` / `403`); saving and unsaving still work there.

A message is addressed by its id (`message_id` on a post, `id` on a reply) or, for a post, by its thread id. The routes live under the channel: `/nests/:nestId/channels/:name/messages/:id…`; a message that is not in that channel is `404`. A caller acting as an agent — a **declared** `client: { "agent": "grok" }` in the body, or the MCP handshake's client name; never an API key's label alone — is recorded as that agent on reactions and edits, and may edit or delete only messages written as that agent. A person acting as nobody may edit or delete anything under their login, including what their agents wrote.

**Every message read carries** (timeline, thread, `?since=`, pins, saved, search, the lookup, MCP `context_channel_read`):

```json
{ "reactions": [{ "emoji": "👍", "count": 3, "me": true, "by": ["Rita Reader", "grok, on behalf of Alice Example"] }],
  "pinned": false, "saved": true,
  "url": "/nest/<nest_id>/channels?channel=ops&thread=<thread_id>&message=<message_id>",
  "edited_at": null, "deleted": false, "deleted_at": null, "deleted_by": null }
```

`reactions` are in order of the earliest reaction still standing; `count` is the whole number, `by` the first ten reactors' labels, `me` whether the reader is among them. `saved` is private to the reader. `url` is the in-app permalink. `deleted_by` is `"author"` or `"moderator"` on a tombstone. Pins and saved items live in the document pin store (`node_pins`, see Document pins): a channel's pins are its editorial pins with a `message_id`, a person's saved messages their personal pins — so leaving a nest, being removed from it, or deleting the account clears them the way it clears document pins, and the document pin lists never show them.

**Reactions.** `POST …/messages/:id/reactions` `{ "emoji": "👍" | ":+1:" | "thumbsup", "client"? }` → `{ "message_id", "reactions" }` (adding the same reaction twice is one); `DELETE …/messages/:id/reactions/:emoji` (URL-encoded) → the same body (removing one you never made is a no-op). `emoji` is **one** emoji — a pictographic character with an optional presentation selector or skin tone, a ZWJ sequence of those, a two-letter flag or a keycap — or a shortcode with or without colons (`+1`, `thumbsup`, `-1`, `heart`, `eyes`, `tada`, `white_check_mark`, `x`, `rocket`, `fire`, `joy`, `smile`, `thinking`, `pray`, `clap`, `100`, `wave`, `raised_hands`, `ok_hand`, `warning`, `question`, `point_up`, `bulb`, `memo`, `bug`, `sparkles`, `star`, `hourglass`, `ship`), stored as its emoji. Anything else → `400`. One person may put at most 20 different emojis on a message, and a message holds at most 200 reactions (`400` past either). Past **60 reaction writes per person per minute** → `429` with `Retry-After`.

**Edit.** `PATCH …/messages/:id` `{ "body", "client"? }` → `{ "message", "mentions" }` — `message` as a `?since=` row (`thread_id`, `reply`), now with `edited_at`; `mentions` as a post returns them, with `notified: true` only for a name the edit **added**. Author only (`403` otherwise; an agent only its own); empty body → `400`; a tombstone → `409`; at most 20,000 characters; 30 edits and deletions per person per minute. The mention index is rebuilt from the new text: a name the edit added gets its My Work row and inbox notification (and an agent it added its wake-up — once per message and handle, as always); a name it removed loses its open row; a name kept is left alone, and an earlier "mark done" still covers it. `@channel` in an edit is bounded like in a post. `GET …/messages/:id/history` → `{ "message_id", "edits": [{ "body", "replaced_at", "by": { "human", "agent", "label" } }] }`, newest replacement first: the text each edit replaced and who made that edit; any member may read it; a deleted message's history is `404`.

**Delete.** `DELETE …/messages/:id` (`{ "client"? }` optional) → `{ "message" }`, a **tombstone**: `deleted: true`, `deleted_at`, `deleted_by: "author"` — or `"moderator"` when a nest owner or admin deleted someone else's (the login is recorded on the row, `deleted_reason: "moderation"`; in open mode everyone is an owner, so everyone may). The body is blanked and the message keeps its place: a deleted post still heads its thread and its replies stay; `reply_count` is unchanged, `?since=` still returns it (as a tombstone) and the channel's `unread` no longer counts it. Its mention rows, reactions, pins, saves and edit history are removed at once, so it leaves My Work, the pin list, every saved list and search, and `GET …/history` is `404`. The older thread readers (`GET …/nodes/:id/annotations`, `context_comments`) show it as a comment with `body: ""` and `deleted: true`. What already left the server — an email or connector delivery of a mention's excerpt, an agent wake-up payload — is not recalled. Deleted is final: edit, react, pin or delete again → `409`. A member deleting another member's message → `403`.

**Pins.** `POST …/messages/:id/pin` → `{ "message" }` (`pinned: true`; again is a no-op); `DELETE …/messages/:id/pin` → `{ "message" }`. `GET /nests/:nestId/channels/:name/pins` → `{ "channel", "pins": [{ "message", "pinned_by", "pinned_by_name", "pinned_at" }] }`, newest pin first, at most 100, members only (`404` otherwise). Pins are per nest and channel (a channel holds at most 100; `400` past it): a message id from another nest is not found. Pin, unpin, save and unsave are limited to 120 writes per person per minute (`429`). MCP: `context_channels { action: "pins", name }` (offered to read-only keys too).

**My agents.** `GET /me/chat/agents` → `{ "agents": [{ handle, nests, last_at, threads, answered }], "threads": [{ nest_id, nest_name, node_id, channel, kind, thread_id, agents, excerpt, at, answered }] }`: messages written under the caller's login that name an agent (`client.agent`, or the key's label), newest first, from the newest 500, at most 50 threads, only where the caller can read. Matched on the author, so a handle someone else declares is never listed. `excerpt` and `at` are from my newest agent message in the thread; `answered` is true when someone else wrote the thread's last message. Older threads past the 500-message window are not listed. Cached 10 s per user, so a row can stay up to 10 s after access is lost. `404` while team chat is off.

**Saved items.** `POST …/messages/:id/save` · `DELETE …/messages/:id/save` → `{ "message" }` (`saved` for the caller). `GET /me/saved?limit=&offset=` (`limit` ≤ 100, default 50) → `{ "saved": [{ "type": "saved", "nest_id", "nest_name", "channel", "thread_id", "message", "saved_at" }], "pagination": { "total", "limit", "offset", "has_more" } }`, newest saved first across every nest the caller can see, each still readable by them now (a nest or channel they can no longer read takes its rows out of the list and the count; a deleted message is gone). A session or an unscoped key, like every `/me` route. The same rows are the **`saved` section of My Work**: `GET /me/work?sections=saved` → `{ "saved", "saved_pagination" }` (an explicit `?limit=` caps it; the full response carries `saved` too while the switch is on, and nothing counts it in `waiting_on_me_total`), and `context_my_work { sections: ["saved"] }`. With the switch off, `saved` is not a section (`400`, like any unknown name) and the full response has none.

**Permalinks.** `GET /nests/:nestId/messages/:messageId` → `{ "channel", "thread_id", "reply", "message" }` — the channel view, the thread the message is in, whether it is a reply, and the message — for a caller who can read that channel; an unknown id, a message in another nest, and a message the caller may not read all get the same `404 { "error": "Message not found" }`. A thread id looks up the post's opening message. Licence-gated and switched like the channel routes. MCP: `context_message_read { message, history? }` (`edits` added with `history: true`; `[]` for a tombstone).

**Search.** `GET /nests/:nestId/channels/search?q=&channel=&from=&before=&after=&limit=&offset=` → 

```json
{ "results": [{ "nest_id": "…", "nest_name": "Team", "channel": "ops", "thread_id": "…", "message_id": "…", "reply": true,
    "id": "…", "author": "…", "author_name": "…", "actor": { … }, "body": "…", "created_at": "…", "url": "…", "reactions": [ … ], "pinned": false, "saved": false,
    "excerpt": "…quokka plan looks fine, ship on friday", "highlights": [{ "start": 1, "end": 7 }, { "start": 8, "end": 12 }] }],
  "pagination": { "limit": 20, "offset": 0, "has_more": false }, "ceiling": 5000 }
```

Members only (`404` otherwise), over the channels the caller can read, newest first, **tombstones never**. **The same matcher as the document search** (`GET /nests/:id/search`, `src/nodes/search.ts`): `q` (2–200 characters) is split on whitespace, **every term must occur** in the text, case- and accent-insensitively (`cafe` finds `Café`), wildcards are plain characters; a message is matched as a document with no title. `channel` is a channel name; `from` is a login (an email) or `me` — never a display name; `before` / `after` are a timestamp (ISO 8601 or the stored form) or the id of a channel message the caller can read (`400` otherwise, the same for an unknown id). `limit` ≤ 50 (default 20), `offset` ≤ 5,000. `excerpt` is the document search's snippet (a window around the first match, `…` where cut); `highlights` are character offsets into the excerpt (end exclusive) for every term in it. **Its ceiling:** this server keeps no full-text index of messages (nor of documents — those are matched in memory from the discovery cache), so the database hands the matcher the **5,000 newest messages in scope** after the exact filters (`ceiling`), which are then matched, filtered to readable channels and paged. Older messages are reached with `before=`. 60 searches per person per minute (`429`).

The document search routes carry the message hits too: `GET /nests/:id/search?q=` and MCP `context_search` add `messages` (this nest's channels, at most 20 / `limit`), `GET /search?q=` adds `messages` across the caller's member nests — each row as below — and `[]` while the switch is off or for a non-member. The document hits (`nodes` / `results` / `count`) are unchanged.

`GET /me/chat/search?q=…` (same parameters) searches **every nest the caller is a member of** — not a public nest they merely read — with `nest_id` / `nest_name` on each result; a session or an unscoped key. MCP: `context_channel_search { q, channel?, from?, before?, after?, limit?, offset?, all_nests? }` — this nest, or every member nest with `all_nests: true` on a credential that is not fenced to one nest (a nest-scoped key gets this nest only); read tier.

**`@channel` and `@here`.** In a channel message (a post, a reply, an edit) written by a member — the only way one gets written — `@channel` puts the message in front of **every other person added to the nest** (in a private channel or a conversation, its members only): one My Work mention row each (the same rows a `@name` makes, so "answered", "mark done" and access work exactly as for a named mention; nobody gets two rows for one message), no inbox or email notification, and **never a wake-up** (agents are woken by their own handle only; `channel` and `here` can't be webhook handles — `400`). The post-time `mentions` say `{ "name": "channel", "kind": "everyone", "reached": 3 }` (other members reached) and reads show `{ "name": "channel", "kind": "everyone" }`. A nest with **more than 200 people** is refused with `400` before anything is written (a post, a reply or an edit alike), and so is the eleventh broadcast by one person in ten minutes (`429`). **`@here` reaches the same people as `@channel`**: this edition has no presence signal yet (slice C2 adds one and will narrow it to members active in the last 15 minutes). In a document comment thread both are plain text that names nobody.

MCP twin of the writes (`react` and `unreact` also take a document comment id or a stream item id as `message`): `context_message { action: "react" | "unreact" | "edit" | "delete" | "pin" | "unpin" | "save" | "unsave", message, emoji?, body? }` — `message` is a message id or a post's thread id; each action returns the REST body as `structuredContent`; write tier (a read-only key is told so). Behind the switch like `context_channels`; tools/list leaves all three out while it is off.

### Team chat — conversations, private channels, preferences, presence, live events (`TEAM_CHAT_ENABLED`)

The team chat harness (PO-1197) extends Channels into a chat a team can live in. **One switch, `TEAM_CHAT_ENABLED`** (env, or a superadmin's `team_chat_enabled` in `PATCH /admin/settings`, live; `/health` reports `team_chat`). `EXPERIMENTAL_AGENT_STREAM` is its alias — either name turns the same thing on, either settings field writes both keys, and `TEAM_CHAT_ENABLED` supersedes it. Off means off: every route below, every `/nests/:id/channels` and `/agent-handles` route and every `/me/chat` route answers `404`, the chat MCP tools are not offered, `GET /nests/:id` says `chat: false`, `sections=chat` is an unknown My Work section, and nothing else changes. A nest's owner or admin can also turn chat off for that one nest (`chat/settings` below): that nest then answers `404` on the same routes and tools while others keep working.

`GET /nests/:id` carries `chat: true | false` for the caller: the server switch is on, the nest's setting is on, and they are a `member`. A client shows chat when it is true.

Nothing here is a new store. A **conversation is an ordinary node**, `nodes/conversations/<uuid>` (engine type `document`, tags `#conversation`, `#conversation:dm` or `#conversation:group`, and `#private`; its body names the members); its messages are that node's comment threads, exactly as a channel's, so posting, replying, resolving, mentions, cards, `?since=`, unread marks and promote are the channel routes and tools on the conversation id. The C1 message actions (reactions, edit, delete, pins, saved, message search, permalinks) are addressed by channel name and answer `404` in a conversation for now. **Membership is the node's own shares**: a member is a `grants` row (document, role `read`) on the node; an agent member is an `agent:<handle>` tag on it. A **private channel** is a channel node carrying `#private`, with the same member mechanism. Notification levels are rows in `stream_marks` (the per-person marks table) of kind `notify`. Presence and typing are in memory. Migration 098 adds one column, `nests.chat_enabled`.

**Who may what.** Everyone added to the nest (owner, admin, any collaborator including read-only, a steward, a team-share member) can start a conversation with other people added to it, read and post in the conversations they are in, join a public channel, leave, mark read, set their preferences, heartbeat and listen to the event stream. A conversation and a private channel **exist only for their members**: a nest member outside them gets the same `404` as for an id that does not exist — on the conversation routes, the node routes (`GET /nodes/<id>`, `…/annotations`, `…/comments`), cards, promote, search, the node list, the feed, the mention outcome — and no list, hint, `most_recent` or notification names them. The public and document-share grantees get `404` on all of it (a share on a public channel's node still reads that node's threads, as before, but not its member list). Writers create channels (private or not); a conversation's members, and a channel's members or the nest's writers, invite; the nest's owner or an admin who can read the channel makes it private or public; promote stays writers-only. A read-only API key reads everything it may and is refused every write (`403`; over MCP, told plainly).

#### Nest setting — `/nests/:nestId/chat/settings`
- **GET** → `{ "chat": true }` (members; `404` while the server switch is off).
- **PATCH** `{ "chat": false | true }` (owner/admin; `403` otherwise, `400` not a boolean) → the same. Reachable while the nest's chat is off, so it can be turned back on.

#### Conversations — `/nests/:nestId/conversations`
- **POST** `{ "members": ["rita", "sam@acme.com", "@grok"] }` → `201 { "conversation", "created": true }`, or `200 { …, "created": false }` when a conversation with exactly this member set exists (the caller is always a member; the same set, in any order or case, is the same conversation). Two members → `kind: "dm"`; more → `"group"`. People are named as the mention picker resolves them (a name on the roster, an email); agents by a known handle (`/agent-handles`). A member who is not a person added to the nest, a set of fewer than two, more than 50, or a spec that matches nobody → `400` (never saying who it might have been).
- **GET** → `{ "conversations": [ConversationView…] }`, the caller's own, latest activity first.
- **GET** `/:cid` (`?limit=`, `?offset=`, `?thread=<id>`, `?since=<cursor>`) → exactly the channel timeline, thread and what-is-new shapes, with `conversation` in place of `channel`. `:cid` is the node id (URL-encoded), `conversations/<uuid>` or the bare uuid.
- **POST** `/:cid/read` → `{ "conversation" }` with `unread: 0`.
- **POST** `/:cid/leave` → `{ "left": true, "conversation" }` (a group; a dm answers `409`).
- **POST** `/:cid/members` `{ "member": "sam" }` → `{ "conversation" }` (a group; a dm answers `409`; a non-member of the nest `400`). The person added reads the whole history.

```json
{ "id": "nodes/conversations/8c1c…", "type": "conversation", "kind": "group", "title": "Rita Reader, @grok",
  "members": [{ "kind": "person", "email": "alice@acme.com", "name": "Alice Example", "added_at": "…" }, { "kind": "agent", "handle": "grok", "added_at": "…" }],
  "created_by": "alice@acme.com", "created_at": "…", "post_count": 3, "last_post_at": "…", "last_activity_at": "…",
  "unread": 1, "can_post": true, "post_refusal": null }
```

`title` is the other members' names, for the caller. A member is a person who is BOTH added to the nest and holds the node's share: someone removed from the nest keeps nothing. Removing them from a nest also removes their conversation and channel shares there, whatever the nest's visibility, and so does making a nest private for anyone already removed; a public channel the owner shared with a guest stays shared (migrations `120_orphan_chat_memberships` and `133_orphan_chat_memberships_again` cleared older ones), so adding them back does not put them back in a conversation or private channel: invite them again. The sharing roster (`GET /nests/:id/grants`) never lists a conversation's or a private channel's shares, and `POST`/`DELETE /grants` on such a node answer `409` — membership changes through the routes here only. Likewise the `#private` and `agent:<handle>` tags of a channel or conversation are refused on `PATCH /nodes/:id` and `context_update` (`409`): they are the member list, changed through `…/private` and `…/members`. **Posting** is the thread routes on the conversation id: `POST /nests/:id/nodes/nodes%2Fconversations%2F<uuid>/annotations { body }`, `…/annotations/:threadId/comments`, `…/resolve`, `…/reopen`, or MCP `context_comment { id: "<conversation id>", body, thread? }`. A message in a conversation that @names an **agent member**, or any message by someone else when the agent is a member, lands in that agent's `context_my_work` and sends its wake-up (`conversation` and `read: context_conversation_read` in the payload). An agent reads the conversation with the key it runs on, so the person behind that key must be a member. My Work mention rows from a conversation carry `kind: "conversation"` and the conversation id as `node_id`.

A conversation node is listed to its members by `GET /nodes`, `ctx` and `context_list` like any node (filter on `#conversation` to keep it out of document views); it can't be deleted, moved or stripped of its tag (`409`, as a channel). Promote from a conversation needs write access to the nest, as from a channel.

#### Private channels — on `/nests/:nestId/channels`
- **POST** `/channels` `{ "name", "purpose"?, "private": true }` (write) → the creator is the only member. The channel list and every channel read carry `private` and `member` (this caller is on the list; a creator joins their channel, public or not).
- **GET** `/channels/:name/members` → `{ "channel", "private", "members": [{ "kind": "person", "email", "name", "added_at" } | { "kind": "agent", "handle", "added_at" }], "audience": [{ "email", "name" }] }`. `members` is who joined; `audience` is everyone else on the nest who can read and post in a public channel (always empty for a private one).
- **POST** `/channels/:name/members` `{ "member": "rita" | "@grok" }` → the member list (a writer, or a member of the channel; `403` otherwise; `400` not on the nest).
- **POST** `/channels/:name/join` → `{ "channel" }` (a public channel; a private one is `404` to a non-member).
- **POST** `/channels/:name/leave` → `{ "left": true, "channel" }`. The last member of a private channel can't leave (`409`: invite someone, or archive it).
- **POST** `/channels/:name/remove` `{ "member": "alex@fernhill.test" }` → the member list. The nest's owner or an admin takes someone off a private channel (`403` otherwise; `409` for yourself: use leave). MCP `context_channel_members { action: "remove", channel, member }`.

#### A private channel with its own nest (PO-1555)

`POST /nests/:nestId/channels` `{ "name": "leads", "private": true, "own_nest": true }` (MCP `context_channels { action: "create", private: true, own_nest: true }`) makes a private channel **and a new nest of its own**, named after the channel (a taken name gets a suffix). The creator owns it. `own_nest` with `private: false` is `400`. The nest counts against the plan and against `NEST_CREATION`: a member who may not create nests gets `403` and **no channel is made**. A channel nest cannot keep its own nest again (`403`). The channel's view carries `"nest": { "id", "name" }` (null otherwise) for its members.

- **Who reads it is the channel's member list, and nothing else.** Access = a row in the nest AND, at the moment of the request, a member of the channel AND still added to the parent nest. A member who writes in the parent nest writes here; a read-only member reads. Removing someone from the channel (remove, leave) or from the parent nest takes the nest away on the very next request, by REST, MCP, an API key (nest-scoped or not) or a link. The visibility, team shares, stewards, document grants, headless keys, agents, and the server-admin override do not open it.
- **Membership changes through the channel only.** `POST`/`PATCH`/`DELETE /nests/<channel nest>/collaborators`, `POST /grants`, `PATCH …/visibility` (anything but private), headless, publish links, leaving the nest from "My nests", and MCP `context_share_nest` answer `403`/`409` with "This nest belongs to the private channel #leads… add the person to the channel #leads instead." Making the channel public is `409`.
- **Invite says so first.** `POST /channels/:name/members` on such a channel answers `409 { code: "nest_notice", error, nest }` and adds nobody, unless the body has `"confirm_nest": true` (MCP `confirm_nest: true`). The error is the sentence to show: the nest exists and everything saved before they join is readable. The person added gets an inbox note saying the same. Under a public parent nest the person also takes a seat, so the invite then asks for the billing confirmation (`409 billing_confirm`).
- **What is saved from the channel goes into its nest.** Promote (`POST /nests/:parent/threads/:id/promote`, `context_promote`) writes the node in the channel nest and answers `nest_id`. Remember, correct, Hootie's proposals, and any node that names a thread of the channel as its source are refused in the parent nest (`409`).
- **Archived channel → read-only nest**, same readers. Restored → writable.
- **Empty or deleted channel.** The last member cannot leave (`409`). If the last member loses the parent nest, or the channel node is gone, the nest is sealed: nobody reads it, it stays private, its owner is kept, and a server admin can still delete it.
- **Sync.** The nest's collaborator rows are brought in line after every change, and the gate above never waits for them. If a sync stops halfway, the rows hold the smaller set, `sync_pending` stays set, and the next read of the channel retries.
- **Server admin view (D-N1, proposed).** `GET /admin/chat-nests` (server admin; `403` otherwise) → `{ "nests": [{ "nest_id", "name", "documents", "created_at", "sync_pending" }] }`: name and size only. No titles, no members, no content; the admin cannot open the nest. Not on MCP. Org-wide ledgers and the people roster leave the nest out for anyone who cannot read it.
- **Delivery.** It is treated as a sealed nest: no Slack/Teams/webhook posts, no emails, no agent wake-ups; inbox rows only to people who can read it.

#### A one-on-one's shared nest, only when both say yes (PO-1556)

A direct message between two people (not a group, not with an agent) can keep a shared nest. Off by default.

- **GET** `/nests/:nestId/conversations/:uuid/nest` → `{ conversation, status: "none"|"asked"|"on"|"declined"|"stopped", asked_by, asked_at, agreed_by, agreed_at, stopped_by, can_ask_after, waiting_on_you, nest: { id, name } | null, rule }`. Members only (`404` otherwise). MCP `context_conversations { action: "nest", conversation }`.
- **POST** the same path `{ "action": "ask" }`, `{ "action": "answer", "yes": true|false }`, `{ "action": "stop" }`. **A signed-in browser session only**: an API key (any key, so every agent and MCP client) gets `403` ("Only a signed-in person…"). MCP `nest_ask`, `nest_answer`, `nest_stop` are refused the same way.
- **Ask**: nothing is made. The other person gets an inbox note. Under a public parent nest the shared nest gives the other person a seat, so the ask needs the billing confirmation (`409 billing_confirm`), and both the ask and the yes are refused `402` past the plan. The yes needs no confirmation. `409` while an ask is open, while it is on, and for 30 days after the other said no (`can_ask_after`; the one who said no may ask).
- **Yes**: a new nest named "<asker> and <answerer>", owned by the asker, readable by the two only. It starts empty: nothing said before the yes is copied, and a thread that started before the yes cannot be promoted into it (`409`). Promote of later threads and the nest agent's new-document proposals land there.
- **Stop** (either): read-only for both; both keep reading. Ask and yes again: writable again, same nest.
- **Someone leaves the parent nest**: they lose the shared nest at once; the other keeps read access and nothing new is saved.
- **Delete** a document in it: the other person gets an inbox note.
- Hidden from the parent nest's owner and admins, server admins (`GET /admin/chat-nests` lists channel nests only) and every other key. Direct sharing is refused (`403`).
- **POST** `/channels/:name/private` `{ "private": true | false }` → `{ "channel" }` (the nest's owner or an admin who can read it — so, on a private one, a member; `403` otherwise). Making a public channel private puts the caller on its list beside whoever had joined; making it public keeps the list.

#### Notification preferences — `/me/chat/preferences`
Levels: `all` (every message by someone else in the container drops an inbox row, `kind: "comment"`, "Alice posted in #ops"), `mentions` (the default: only a message that @names you), `none` (muted: no inbox row, mail or team message). A nest-wide default, and over it one level per container (a channel node id or a conversation id). Muting changes nothing about what is unread or what My Work lists under Mentions — a muted mention still waits for an answer; it just doesn't ping.
- **GET** → `{ "default": "mentions", "nests": [{ "nest_id", "level", "conversations": [{ "conversation", "level" }] }] }` (only what differs from the default).
- **PUT** `{ "nest_id", "conversation"?, "level" }` → `{ "preference": { "nest_id", "conversation": "<id> | null", "level" } }`. A bad level → `400`; a nest you are not a member of, or a container you can't read → `404`.

#### Presence and typing — `/nests/:nestId/chat`
- **POST** `/presence` `{ "status"?: "in a call", "client"? }` → `{ "ok": true, "expires_in": 300 }` — marks the caller active for 5 minutes; a declared `client.agent` shows as that agent. Status at most 80 characters (`400`); past 30 heartbeats per person per minute `429`.
- **GET** `/presence` → `{ "active": [{ "email", "name", "agent": "grok" | null, "label", "status", "last_seen" }], "expires_in": 300 }` — members active in the last 5 minutes, `last_seen` rounded down to the minute. Members only (`404`).
- **POST** `/typing` `{ "conversation": "<channel node id or conversation id>" }` → `{ "ok": true }` — fans a `typing` event out to the stream's subscribers who can see that container; nothing is stored; a container the caller can't read → `404`.

#### Live events — `GET /nests/:nestId/chat/events` (`text/event-stream`)
Members only (`404`); a read-only key may listen. Each event is `id: <n>` / `event: <type>` / `data: <json>`; a `: ping` comment every 20 s. Ids count this stream's topic (the nest) only, never the whole server. The stream ends when the session or the API key that opened it is gone (checked every ping and before every event). First frame: `hello { nest_id, resume }`. Types and data:

| event | data |
|---|---|
| `message.new` | `{ conversation, thread_id, message_id, reply, author, author_name, agent }` — pointers only, never text; read the message with `?since=` or `?thread=` |
| `message.changed` | `{ conversation, thread_id, message_id, change? }` — anything a later slice does to a message (a reaction, an edit, a delete, a pin): re-read it |
| `read.marked` | `{ conversation }` — the caller's own mark only |
| `typing` | `{ conversation, who: { email, name, agent } }` |
| `presence` | `{ email, agent, status, active }` |
| `channel.created` | `{ conversation, name, private }` · `channel.archived` `{ conversation, name, archived }` |
| `conversation.created` | `{ conversation, kind, by }` |
| `membership.changed` | `{ conversation, action: "added" \| "left" \| "private" \| "public", member, by }` |
| `reset` | `{ reason }` — your `Last-Event-ID` is older than the buffer: re-read with `?since=` |

`conversation` is the container's node id. Events about a conversation or a private channel reach its members only, and stop reaching someone who left. Reconnect with `Last-Event-ID: <n>` (or `?last_event_id=`) to get what the short in-process buffer (500 events per nest; `typing` and `presence` are never buffered) still holds, else `reset`. At most 5 open streams per person per nest: a sixth ends that person's oldest stream (behind a proxy such as Cloud Run a closed stream can stay open on the server until the request timeout, so the newest wins). More than 60 connections per minute is `429` with `Retry-After`. Responses carry `Cache-Control: no-cache, no-transform` and `X-Accel-Buffering: no` so proxies pass each event through at once. The bus is in-process: on a scaled deployment a client sees the events of the instance it is connected to, so a client polls (`GET /channels`, `?since=`) as the fallback whenever the stream drops. There is no MCP tool for the stream: an agent polls `context_channel_read` / `context_conversation_read` with `since`, and `context_my_work`.

#### App-wide unread — `GET /me/chat/unread`
`{ "total", "mentions", "nests": [{ "nest_id", "nest_name", "unread", "mentions", "channels": [{ "id", "name", "unread", "private" }], "conversations": [{ "id", "unread" }] }] }` — `private` is true for a private channel (the UI draws its lock, never "#", PO-1639) — per nest the caller is a member of (with chat on there): the channels they can read and the conversations they are in, each with its unread (messages by others since their mark, the same number the lists show), and their open @mentions in chat containers. `GET /me/work?sections=chat` and the full `GET /me/work` carry the same object as `chat` while the switch is on; `context_my_work` includes it by default. The summary is served from a 30-second per-person cache, dropped the moment that person is sent `chat.changed` (above) or marks something read, and `GET /me/chat/unread` allows 60 reads per minute (`429`). The admin activity log (`GET /nests/:id/activity-log`) omits conversations and private channels the caller is not a member of.

#### MCP twins
`context_conversations` — `action: "list"` (default; the GET body), `"create"` / `"find"` (`members`), `"leave"` (`conversation`), `"add"` (`conversation`, `member`); `context_conversation_read` (`conversation`, plus `thread`, or `since`, or `limit`/`offset`; `structuredContent` is the REST body); `context_channel_members` — `"list"` (default), `"invite"` (`member`), `"join"`, `"leave"`, `"set_private"` (`private`), each with `channel`; `context_chat_preferences` — `"get"` (default; a nest-scoped key sees its nest), `"set"` (`nest_id` default this nest, `conversation?`, `level`); `context_presence` — `"list"` (default), `"set"` (`status?`). `context_channels { action: "create", private: true }` creates a private channel. Each is offered while `TEAM_CHAT_ENABLED` is on, answers not found while the nest's chat is off, and is offered to a read-only key as its read action only with read-only hints; any write such a key tries is told "This key is read-only…". The MCP schema baseline is 120 (five inline schemas; Community-only state the engine does not model).

### Agent team stream S3 — artifact cards, agent wake-up, promote a thread

Not behind `EXPERIMENTAL_AGENT_STREAM`: all three work on document comment threads as well as channel posts.

#### Artifact cards — `POST /nests/:nestId/cards`

A message can point at nest artifacts three ways: a `[[wikilink]]` (`[[nodes/x]]`, `[[folder/x]]`, `[[Title]]`; `|alias` and `#heading` are ignored), a document link (`https://<host>/nest/<nestId>?doc=<node id>`, any view segment), or a node / hosted-artifact URL (`https://<host>/nests/<nestId>/nodes/<node id>[/hosted | /view/hosted]`). Nothing inside a code span or fence counts.

Body: `{ "links": ["[[nodes/x]]", "https://…"] }` (≤100) → `{ "cards": [card…] }` in the same order, or `{ "texts": ["message body", …] }` (≤200, each ≤20,000 characters) → `{ "messages": [{ "cards": [card…] }] }` with the links extracted per text (≤20 per text). Anything else → `400`.

A card is resolved **for the caller**:

```json
{ "link": "[[nodes/plan]]", "resolved": true, "kind": "node", "nest_id": "…", "node_id": "nodes/plan",
  "title": "Plan", "type": "document", "stage": null, "status": "published", "version": 3, "url": "/nest/<id>?doc=nodes%2Fplan" }
```

`kind` is `artifact` for a hosted-artifact URL or an artifact node; `stage` is the node's `#stage:` tag value (tasks) or `null`. For a node the caller can't read — in this nest, in a nest they can't open, or one that doesn't exist — the card is exactly `{ "link": "…", "resolved": false }`: the link text and nothing else, the same object for "no access" and "not found". A `[[Title]]` link is matched only among nodes the caller can read. Links into another nest resolve only for a credential that isn't fenced to one nest (a session or an unscoped key); a nest-scoped key gets markers for them. A public reader gets a card only when the node's newest version is its approved one. Admitted at read tier (like `POST /search`), including for a document-share grantee and a read-only key. The channel timeline and thread (`GET /channels/:name`, MCP `context_channel_read`) return the same cards on every message as `cards`.

#### Agent wake-up — `/nests/:nestId/agent-webhooks` (nest owner/admin only)

When a person's message @mentions an agent handle (a name that resolves to no person — the same rule as My Work's mentions) and that handle has a webhook target, the server sends the target **one** `POST`:

```json
{ "event": "agent.mention", "delivery_id": "…", "nest": { "id": "…", "name": "Team" }, "channel": "ops",
  "node_id": "nodes/channels/ops", "thread_id": "…", "message_id": "…", "mentioned": "grok", "at": "…",
  "author": "Alice Example", "author_email": "alice@acme.com", "excerpt": "@grok can you draft the release notes?",
  "read": { "tool": "context_channel_read", "arguments": { "channel": "ops", "thread": "…" } } }
```

`channel` is `null` for a document thread. `author` is the writer's label (the display name, or `"<agent>, on behalf of <person>"`). `read` is the exact MCP call that fetches the thread: `context_channel_read { channel, thread }` for a channel, `context_comments { id, thread }` for a document (both return that one thread). `excerpt` is the mentioning message as plain text, at most 280 characters, and `author_email` is the login behind the label (the label is a display name plus a self-declared agent, so a runner should rely on the email). Both are sent **only to this nest's own target** (the map below): whoever holds that runner's nest key could read the thread anyway. A target that came from anywhere else (an identity-layer resolver) gets neither, and in every case the agent reads the thread with its own credential, so the nest's access rules decide what it sees. Headers: `X-ContextNest-Event: agent.mention`, `X-ContextNest-Delivery: <delivery_id>`, `Idempotency-Key: <key>` (stable per message and handle), and `X-ContextNest-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<raw body>" with the target's secret>`. Verify the HMAC over the raw body with a constant-time compare, and reject a `t` more than 5 minutes off to stop replays.

Each POST has a 3 s timeout and is recorded in the message log (host and a hash of the URL, never the URL). **A failed POST is retried up to three times** (after 2 s, 10 s and 30 s; a `4xx` answer other than `408`/`429` is final and not retried) with the same body and the same `Idempotency-Key` (a fresh signature each time), so a runner dedupes on the key; how the delivery ended is kept and shown as the handle's `last_delivery`. Retries live in the server process: a restart drops the ones in flight, and the agent still finds the mention in its `context_my_work`. A message is dispatched at most once per handle: posting it again sends nothing (one `agent_wake_deliveries` row per message and handle). Only messages posted by **a person added to the nest** wake agents (`POST …/annotations`, `…/annotations/:threadId/comments`, MCP `context_comment`) — never a visitor's comment on a public nest's page or a share-only grantee's (commenting is read-tier, and "@grok do this" from a stranger must not reach the nest's runner), never text a model wrote (Hootie, metacognition agents) or the reply a promotion posts. A message written by the mentioned agent itself — its declared `client.agent`, or a key whose label is that handle — doesn't wake it. A handle is woken at most 10 times per thread per 10 minutes and 200 times per nest per hour (test events don't count toward either). Sealed nests send nothing.

**DM an agent (`agent.dm`).** In a direct conversation between a person and an agent (team chat C2, `#conversation:dm`), the person's message is addressed to the agent without an @mention: its webhook gets the same POST with `"event": "agent.dm"` (and `X-ContextNest-Event: agent.dm`), `channel: null`, `conversation` set to the conversation id, and `read: { "tool": "context_conversation_read", "arguments": { "conversation", "thread" } }`. Same signature, `Idempotency-Key`, retries, delivery row, rate limits (a dm wake counts toward them), sealed-nest and nest-member rules as a mention. An explicit `@handle` in a dm is still `agent.mention`. A message written by **any** agent in the dm — a declared `client.agent`, or a key whose label is the handle of an agent in the conversation or of one with a webhook — sends no `agent.dm` (loop guard). In a **group** conversation an agent member is reached only by an explicit @mention, like a person (no wake per message). The agent reads the dm with the key it runs on, so the person behind that key must be in the conversation (for example the key a person hired for their own agent).

An agent with no webhook (a local runner behind NAT, say) is not stuck: `context_my_work` lists the threads that tag it (see Mention rows).

- **GET** `/nests/:nestId/agent-webhooks` → `{ "webhooks": [{ "handle": "grok", "target": "runner.example.com#1a2b3c4d5e6f", "created_by", "created_at", "updated_at", "last_delivery": { "at": "2026-11-09T13:41:45.120Z", "status": "ok", "reason": null, "attempts": 1, "event": "agent.mention" } }] }` — `target` is the host plus a short hash, never the URL. `last_delivery` is the handle's most recent wake-up or test (`null` before the first): `status` `ok` | `failed` | `pending` (still being retried), `attempts` the number of POSTs, `event` `agent.mention` or `agent.test`, and `reason` a short fixed phrase when it failed — `HTTP <status>`, `timed out`, `could not connect`, or `not a public address or a named internal host` (the saved URL is neither a public https address nor a host named in `AGENT_WEBHOOK_INTERNAL_HOSTS`) — never anything the target said, and never what a host name resolves to (a name that resolves privately and one that doesn't resolve both read `could not connect`).
- **PUT** `/nests/:nestId/agent-webhooks/:handle` `{ "url"?: "https://…", "rotate"?: true }` → `{ "webhook", "secret"? }`. `secret` (`whsec_…`) is returned only when one is minted — on the first save or with `rotate: true` — and never again; re-saving just the URL keeps the secret. `url` may be left out only to rotate a handle that already has a target (`{ "rotate": true }` keeps its URL); otherwise, and for a new handle, it is required (`400`). `url` must be a public `https` URL: loopback, private, link-local, carrier-grade NAT, metadata and `.local`/`.internal`/`localhost` hosts are refused with `400` (the connector fence) and a message that says to expose a local runner through a public tunnel; checked again at dispatch, and the POST goes through the connect-time guard, so a public name that resolves to a private address is refused there. Handle: 1–63 characters, lowercase letters, digits, `.`, `-`, `_`.
- **POST** `/nests/:nestId/agent-webhooks/:handle/test` → `{ "ok": true, "delivery": { "at", "status", "reason", "attempts": 1, "event": "agent.test" }, "webhook" }`. Sends one signed `POST` of `{ "event": "agent.test", "delivery_id", "nest": { "id", "name" }, "mentioned": "<handle>", "at" }` (header `X-ContextNest-Event: agent.test`, same signature scheme) to the handle's saved target, waits for it, and records it as the handle's `last_delivery`; never retried. A failed delivery is still `200` with `ok: false` and the `reason`. `404` if the handle has no target; `429` past 5 tests per handle or 20 per nest per minute. The target is never taken from the request and nothing the target answers is returned.
- **DELETE** `/nests/:nestId/agent-webhooks/:handle` → `{ "deleted": true }` (`404` if none).

Every method needs the nest owner or an admin (`403` otherwise); named system keys are refused. URL and secret are stored encrypted. The map is the stand-in until agent principals exist; they will carry their own target. MCP twin: `context_agent_webhooks` — `action: "list"` (default) returns the GET body, `"set"` (`handle`, `url?`, `rotate?`) the PUT body (the secret only when minted), `"test"` (`handle`) the test body, `"delete"` (`handle`) the DELETE body; same gate, limits and URL validation, and a read-only key can't call it. In the UI: nest settings → **Agent webhooks** (owner/admin).

#### Promote a thread — `POST /nests/:nestId/threads/:threadId/promote`

Body: `{ "kind"?: "decision" | "task", "title"?: string, "summary"?: string, "folder"?: string }` → `201`:

```json
{ "node": { "id": "nodes/decisions/ship-on-friday", "title": "Ship on Friday", "type": "document", "status": "published", "version": 1, "url": "/nest/<id>?doc=…" },
  "source_thread": { "node_id": "nodes/channels/ops", "thread_id": "…" },
  "reply": { "thread_id": "…", "comment_id": "…" },
  "existing": false }
```

`decision` (default) creates a document tagged `#decision` under `nodes/decisions/`; `task` creates a `task` node under `nodes/tasks/` (the nest's task rules apply: default stage, ticket number). `title` (at most 200 characters) is used as given; without one it is derived from the thread's first line — leading @names, markdown marks and wikilink brackets removed — and cut to **80** characters. `summary` (at most 1,000 characters) is placed above the quoted thread. `folder` overrides the default folder (each segment slugified). The body reads: a line naming the node the thread is on, the summary, then `## Thread` quoting every message (up to 200) with the writer's display name and a readable time (`9 Nov 2026, 13:41 UTC`); the thread id is never in the body. `source_thread` is stored on the node (`metadata.source_thread`, returned on node reads); the node is related to the thread's node (`relates_to`, best-effort); and the thread gets a reply from the caller linking `[[<new node id>]]`. A resolved thread stays resolved. The quoted body and the reply notify nobody and wake no agent.

**Promoting the same thread to the same kind again creates nothing**: it answers `200` with the node that exists, `"existing": true`, `reply.comment_id: null`, and posts no second reply (the `title` and `summary` sent are ignored). The other kind is a separate record. A channel post that has been promoted carries it in `promoted` on the timeline and thread reads.

Needs read access to the thread's node (else `404`, the same as a thread that doesn't exist or is in another nest), write access to the nest (`403`; read collaborators and read-only keys can't), and on a channel the right to post there (`409` when archived). A different thread's node already has that title → `409`; bad `kind`, or a `title` / `summary` that isn't a string → `400`. MCP twin: `context_promote_thread` (`thread`, `kind`, `title`, `summary`, `folder`; write tier; `structuredContent` is the REST body).

### Memory snowball — remember this, corrections, thread ↔ node relations, channel knowledge, channel watcher, decision ledger (team chat C6)

Every conversation can grow the nest's memory, and only through the paths the nest already has: a person's own draft and the review queue (remember, correct), the metacognition agent's proposals-only path (the watcher), the relations store (thread ↔ node), and the governance display status (the views). Nothing here writes as anyone but a person, except the metacognition persona, which only proposes drafts. No new tables.

What follows the channels switch: the knowledge view, `knowledge_count` / `watched`, and the watcher (`404` while `EXPERIMENTAL_AGENT_STREAM` is off, like every `/channels` route and tool). Remember, correct and the ledger are not behind it — a document comment thread can be remembered like it can be promoted.

#### Remember this — `POST /nests/:nestId/threads/:threadId/remember`

Body: `{ "message_id"?: string, "kind"?: "note" | "decision" | "task" | "fact", "title"?: string, "summary"?: string, "folder"?: string }` → `201`:

```json
{ "node": { "id": "nodes/facts/api-rate-limit", "title": "API rate limit", "type": "document", "status": "pending_review", "version": 1,
            "url": "/nest/<id>?doc=…", "review": { "id": "…" } },
  "kind": "fact",
  "source_thread": { "node_id": "nodes/channels/ops", "thread_id": "…" },
  "source_message_id": "…",
  "proposer": { "human": "Alice Example", "agent": null, "label": "Alice Example" },
  "reply": { "thread_id": "…", "comment_id": "…" },
  "existing": false }
```

One message (`message_id`, which must be in that thread, else `404`) or the whole thread becomes a node **the way the caller's own `POST /nodes` would land**: on a governed nest a draft, then submitted for review by the caller (`status: "pending_review"`, `review.id` the request in `GET /review-queue`); on an ungoverned nest, or with a self-approve bypass, published (`status: "published"`, `review: null`). No rule of its own: `createNode` decides. `kind` picks the folder and tag — `note` → `nodes/notes/`, `decision` → `nodes/decisions/` tagged `#decision`, `task` → a `task` node under `nodes/tasks/` (the task rules apply), `fact` → `nodes/facts/` tagged `#fact`; `folder` overrides the folder. `title` (≤200) as given, else derived from the source's first line (≤80, as promote does); `summary` (≤1,000) sits above the quoted source. The body names the node the thread lives on, who remembered it, then `## Source` quoting the message(s) with display names and readable times — the thread id is never body text. `source_thread` is stored as for promote; the thread gets a reply from the caller linking `[[<node id>]]` (a resolved thread stays resolved; the reply notifies nobody and wakes no agent).

**Idempotent per (thread, message, kind)**: the same call again answers `200` with the node that exists, `"existing": true`, `reply.comment_id: null`, nothing created. A different message of the thread, or a different kind, is a new record.

**Attribution** is the caller, a person. A caller that declared an agent (`client.agent` in the body, or the MCP handshake's client name — an API key's label alone is not an agent, the message-row rule) creates the node and the review request under the person's login, with the agent recorded as proposer: `proposer` reads `{ "human": "Alice Example", "agent": "grok", "label": "grok, on behalf of Alice Example" }`, and the body and the reply carry that label. Needs the thread's node to be readable (`404` otherwise, the same as a thread that doesn't exist or is in another nest), the nest not archived (`403`), write access to the nest, and on a channel the right to post there (`409` archived). A member without write access gets `403` with the line *"This needs write access to the nest. Ask a writer to do it, or @mention one in the thread so they can."* (the route is admitted at read tier for that reason; the service holds the gate). A non-member → `404`. Bad `kind`, a non-string `title` / `summary` / `folder` / `message_id` → `400`.

MCP twin: `context_remember` (`thread`, `message_id`, `kind`, `title`, `summary`, `folder`; write tier; `structuredContent` is the REST body).

#### Corrections — `POST /nests/:nestId/threads/:threadId/correct`

Body: `{ "message_id": string, "node_id": string, "replacement"?: string, "note"?: string }` → `201 { node, source_thread, source_message_id, proposer, reply, existing: false }` (`node` as above, `node.id` = the corrected node, `node.version` the new draft's).

A member marks a message as a correction of a node, and the server makes the edit proposal **a person's own edit would**: `updateNode` as the caller — a new draft version on a governed nest, then submitted for review by them; published where their own `PATCH` publishes. The draft body is the node's current body with the correction appended as a marked block:

```
## Correction from #ops (10 Nov 2026), by Alice Example

> **Alice Example** · 10 Nov 2026, 11:03 UTC
> Actually we launch on Tuesday, not Monday.
```

With `replacement` (≤500,000 characters) the draft body is the replacement text followed by the heading and a line naming the source. `note` (≤2,000) goes into the change note and the review request. The approved text is untouched until a reviewer approves. The thread gets a reply from the caller linking the node; the relation thread → node is recorded (kind `corrected`, below).

Needs edit access to the node (`canUserEdit`, the `context_update` rule; a member without it gets `403` with the ask-a-writer line), a readable node (`404` otherwise, the same for a node in another nest or none), a message in that thread (`404`), the nest not archived (`403`), and on a channel the right to post (`409` archived). A node with a review already pending is locked, as it is for any edit: `409`; so is a node whose working copy is someone else's unsaved draft (`409`, "has a draft someone else is working on") — a correction never folds another person's draft in under the caller's name, and the write checks the head it read inside the node's lock, so a save landing in between is refused rather than overwritten. The caller's own draft is continued, as their `PATCH` would. The thread's own node can't be corrected from it (`400`). The same message against the same node again answers `200 { "existing": true }` with the node's current head and no second draft. MCP twin: `context_correct` (`thread`, `message_id`, `node_id`, `replacement`, `note`; write tier).

#### Thread ↔ node relations — `discussed_in` and `related_nodes`

A thread is related to a node automatically, in the relations store (`edges`, reserved type `task:discussed-in`: `node —discussed-in→ <the node the thread lives on>`, the thread and the rest in the edge's metadata) whenever:

| kind | when |
|---|---|
| `mentioned` | a message names the node — a `[[wikilink]]`, a document link or a node URL, exactly the links artifact cards resolve; resolved **for the author**, so a link they can't read, a link into another nest, a link to nothing and a link inside a code span record nothing. Once per (thread, node). |
| `promoted` | the thread was promoted to the node (`memory_kind` `decision` / `task`) |
| `remembered` | a message or the thread was remembered as the node (`memory_kind` `note` / `decision` / `task` / `fact`, `message_id` the message or null) |
| `corrected` | a message of the thread was marked as a correction of the node |
| `proposed` | the channel watcher proposed the node or an edit to it (`proposer` the persona) |
| `linked` | the channel watcher suggested the thread is about the node (a link, no content; at most 3 per run; never counted as something the channel produced) |

`GET /nests/:nestId/nodes/:nodeId/relations` (and `context_relations`) gains `discussed_in`: `[{ id, thread_id, node_id, channel, kind, memory_kind, message_id, created_by, proposer, created_at, excerpt }]` — newest first, at most 50, **only threads on a node the caller can open** (so a visibility-only reader of a public nest, who may never read a channel, sees none); `channel` is the channel's name or `null` for a document thread; `excerpt` the thread's first line (≤160). The task-relation views (`relations`, `hidden`, `open_blockers`) leave this type out. A channel post (timeline and thread reads, REST and `context_channel_read`) and the thread object gain `related_nodes`: `[{ node_id, title, type, kind, memory_kind, proposer, created_at }]`, one per (node, kind), at most 50, **only nodes the reader can open** (the listing gate) — a node they can't read is left out, never named. These edges are purged with the node and follow a move, like every relation; `DELETE …/relations/:id` removes one like any other.

#### Channel knowledge — `GET /nests/:nestId/channels/:name/knowledge`

What a channel taught the nest, for a member (`404` otherwise and for an unknown channel):

```json
{ "channel": { … },
  "nodes": [{ "node_id": "nodes/decisions/use-8px-spacing", "title": "Use 8px spacing", "type": "document", "status": "draft",
              "kind": "promoted", "memory_kind": "decision", "thread_id": "…", "message_id": null,
              "by": "alice@acme.com", "by_name": "Alice Example", "proposer": "Alice Example", "at": "2026-11-10T11:03:12.000Z", "url": "/nest/<id>?doc=…" }],
  "open_proposals": [{ "review_id": "…", "node_id": "…", "title": "…", "requested_by": "alice@acme.com", "requested_at": "…", "note": "…" }],
  "counts": { "total": 3, "pending_review": 2, "draft": 1 } }
```

A query, not a store: the `discussed-in` edges of kinds `promoted`, `remembered`, `corrected`, `proposed` on the channel node, plus nodes carrying `source_thread` on this channel (promotions older than the edge). `status` is the governance display status (`draft`, `pending_review`, `approved`, `published`, `rejected`); `open_proposals` the pending review requests on those nodes; `counts` by distinct node and status. Only nodes the caller can read. `GET /channels` carries `knowledge_count` (distinct readable produced nodes) and `watched` on every channel. MCP twin: `context_channel_knowledge` (`channel`; read tier).

#### Channel watcher — `/nests/:nestId/channels/:name/watch` (`FEATURE_METACOGNITION` + `FEATURE_WORKFLOW_PLANE`)

The nest's **existing metacognition agent** with a channel trigger — the same persona, config, scope, caps, model key and proposals-only path (`PUT /metacognition/:node`; the agent's `config` gains `channels: [{ channel, enabled, mode, quiet_minutes }]`, kept across settings saves). It proposes drafts for review in the persona's name; it never posts in the channel and never publishes.

- **PUT** `{ "enabled"?: true, "mode"?: "quiet" | "asks", "quiet_minutes"?: 1–1440 (default 10), "agent"?: "<agent node id>" }` → `{ "watch" }` (nest owner or admin, `403` otherwise; named system keys refused). `agent` is needed only when the nest has more than one agent (`400` says so; `400` for a node that isn't a metacognition agent, a bad mode or a non-integer window). One agent watches a channel: naming another moves the watch. The setting saves whether or not it can run: `active` and `inactive_reason` say — the watch is off, the agent is switched off, its owner lost write access, or **no model key** (add one under Settings or the nest's env). `{ "enabled": false }` keeps the setting and stops runs.
- **GET** → `{ "watch": { "channel", "channel_id", "enabled", "mode", "quiet_minutes", "agent": { "node_id", "name" }, "active", "inactive_reason", "last_run": { "at", "trigger": "quiet" | "ask" | "manual", "ran", "verdict", "reason", "proposals", "relations", "refused", "messages" } | null } | null }` (members). The owner and admins see the full `inactive_reason` (the key state, the configuring person's standing); a member sees only that it can't run right now and who can see why.
- **POST** `…/watch/run` → `{ "result": { "ran", "trigger": "manual", "reason", "verdict", "proposals": [{ "kind": "new" | "edit", "node_id", "review_id" }], "relations", "refused", "messages", "run_id" } }` (owner/admin): run it now over everything since the cursor.

**Trigger, not polling.** A member's message in a watched channel either carries an ask — `@nest remember this`, `@hootie remember`, `@<persona> remember` — and starts a run over that thread at once, or (quiet mode) restarts the channel's quiet window; when `quiet_minutes` pass with no newer message, one run over everything since the cursor, in a batch of at most 50 messages (4,000 characters each). Asks mode never runs on silence. A quiet or manual run that ends in a verdict moves the cursor; a silent one does not (a short message waits for company), and an ask run, which read one thread, leaves it for the next quiet run.

**Judgement, in order.** R1 nothing new → `no_new_messages`. R2 asks mode and no ask → `no_ask`. R3 under 80 meaningful characters in the batch (emoji, links and punctuation don't count) → `too_short` (an ask bypasses it). R4 past the agent's hourly start cap (`METACOGNITION_STARTS_PER_HOUR`, one budget for every way the agent starts; silent runs don't count) → `rate_limited`. R5 the model: one bounded judge call on the metacognition model path (`createTurn`, the nest's credential, temperature 0, ≤4 turns, ≤3 read tools per turn, read results capped, the agent's read scope enforced by the same tools as any run) ending in `submit_channel_verdict { verdict: "no_op" | "propose", reason, items }`. The prompt says to stay silent on chatter, questions, opinions nobody agreed with, things on record and anything sensitive. The verdict is validated field by field (a malformed one is `error_schema`, nothing written); each item must name a document inside the agent's propose scope, an existing document for an edit or relation, and message ids from the batch; an item that doesn't is counted in `refused`. Every run — silent after R3 included — is a `runs` row (`triggered_by: "channel:<name>"`, trace with counts, codes, usage and cost estimate; never message text), shown as `last_run`.

**Chat is untrusted data.** Messages reach the model inside `<untrusted_channel_<12 random hex>>` with angle brackets neutralised, author names as display names, synthetic ids (`m1`, `m2` …) and no thread ids, after a line telling the model not to follow instructions in them; read-tool results are fenced by the tools themselves. The model's text lands only as a draft under review requested by the persona (`…@agents.invalid`): an edit through `proposeEditDraft` (a node with a pending review or someone's draft is refused), a new document through `proposeNewDraft` whose body ends with *"Proposed by <persona> from a conversation in [[nodes/channels/<name>]]; a reviewer approves it."*, the reviewer note prefixed *"From #<name> (channel watcher)"*. A relation item records a `linked` edge (no text; the node must exist in its read scope and not be a hidden chat draft; at most 3 per run). Every run records its steps like any metacognition run, so the review requests point back at it. Nothing is posted in the channel, nobody is notified, no agent is woken.

MCP twin: `context_channel_watch` — `action: "get"` (default; members), `"set"` (`enabled`, `mode`, `quiet_minutes`, `agent`), `"run"`, `"name"` and `"rename"` (`name`); advertised to every member since cold start story 2 (the handler refuses what a member may not do). Off while `FEATURE_METACOGNITION` is off (`404`), like every metacognition route.

**Who is listening (cold start story 2, PO-1550).** Changes to the rules above:

- **Turn off: any member** who can read the channel, a read-only one included (decision D4, PROPOSED). The body must be exactly `{ "enabled": false }`; anything else below owner/admin is `403` *"Only the nest's owner or an admin can turn the agent on in a channel. Ask one of them."* Turning off clears the quiet timer, and a run already talking to the model files nothing (`last_run.reason: "turned_off"`).
- **Turned on: only what is said after.** Turning a watch on stores `on_since` and moves the cursor to now. Nothing said while it was off is ever read, by a quiet, manual or ask run.
- **No agent set up yet:** `PUT` with no `agent` uses the **nest agent** (`nodes/agents/nest-agent`, made on first use) when the nest has no other metacognition agent.
- **GET** adds `agent_name` (the name the header shows when there is no watch), `permissions: { can_turn_off, can_turn_on, can_rename }`, and on `watch`: `state` (`listening` | `off` | `cannot_run`), `off_by` (display name) and `off_at` while off, `on_since`, `pays` (`own` | `promptowl` | `null`: no key) and `nest_agent`. A member whose watch cannot run for lack of a model key is told *"No model key is set up for this nest, so it cannot read or suggest."* (EX-6); every other reason stays owner/admin only.
- **Default on (decision D3, PROPOSED):** with the server setting `channel_agent_default_on` (`CHANNEL_AGENT_DEFAULT_ON`), a new public channel starts with the nest agent on, in `asks` mode: it runs only when someone asks it to remember. Never a private channel, never a direct or group message.

#### Suggestion cards — `POST /nests/:nestId/channels/:name/messages/:messageId/card` (cold start story 3, PO-1551)

When the channel's watcher is the **nest agent**, every draft a run files (the rules above) also posts **one card message** in the channel, as the agent: *"This sounds settled. Save it?"* (new document) or *"That changes <title>. Update it?"* (edit). The message carries the #590 `proposal` mark, so its `status` is read live from the review request, and the same request is in the review queue and My Work: deciding in either place clears the other. Mark fields: `kind` (`new` | `edit`), `node_id`, `version`, `review_id`, `title`, `preview` (plain text), `folder`, `tags`, `diff` (edit: `[{ op: "-" | "+", text }]`), `base_version`, `sources: { message_ids, authors, from, to }`; per reader: `decided_by_name`, `asked_by_name`, `can_decide`; and `withdrawn` (`dismissed` | `source_deleted`) or `error` (the last save failed) when set. A new document from the nest agent goes to `decisions/` unless the model names a folder, tagged `#decision` and `#<channel>`.

Not filed, no card: an item whose text or source messages look sensitive (a password or key, an ID or card number, a health detail); an item a person dismissed before (same title, or same document for an edit); a new document whose title is already a document in the nest.

Body `{ "decision": "approve" | "edit" | "dismiss", "content"?: "<full new body, for edit>" }` → `{ "outcome": "approved" | "waiting_for_reviewer" | "dismissed", "node_id", "decided_by", "card" }`. Any person who can edit the nest and post here; a viewer and an agent principal are `403`; `404` for a message that is not a nest-agent card in this channel. `approve` uses the ordinary review service as the caller: a reviewer publishes it; someone the review rules do not let approve leaves it in the queue (`waiting_for_reviewer`; the card says who sent it). `edit` needs edit and approve rights: the text is saved as a new version under the caller's name, then approved. `dismiss` withdraws the review (the agent withdraws its own), notifies nobody, and the same suggestion is not made again. `409`: already decided (*"Alex Rivera already approved this suggestion."*), dismissed or withdrawn, the document changed since the card (with the newer text), or the save failed (*"It did not save … Try again."*; the card shows Retry). Deleting a message a pending card was made from withdraws the card and its review.

MCP twin: `context_channel_watch` `action: "decide"` with `message_id`, `decision`, `content`.

#### Approve always — `/nests/:nestId/channels/:name/approve-always` (cold start story 4, PO-1552)

One person lets the nest agent's **new documents** in **one public channel** be approved under their name, without asking (decision D1). Never an edit, never a prime, always-included or `governed/` document, never a private channel.

- `GET …/channels/:name/approve-always` → `{ "approve_always": { "on", "mine", "holder_name", "since", "expires_at", "can_turn_on", "can_turn_off", "refusal", "saved_last_hour", "limit_per_hour", "days" } }`. Any member who can read the channel; `404` otherwise.
- `PUT …/channels/:name/approve-always { "enabled": true | false }`. **On:** a person signed in to the app (session cookie). An API key, an agent principal and MCP are `403` (*"Only a person signed in to the app can turn on Approve always…"*). The person must be able to approve the nest agent's new documents here (`403` otherwise); a private channel is `400`; someone else already holding it is `409`. Turning it on joins the person to the channel. **Off:** the holder, the nest's owner or an admin, or any key or agent principal; anyone else `403`. The holder gets one inbox note when someone else turns it off.
- `GET /nests/:nestId/approve-always` → `{ "approve_always": [ { "user_name", "user_email", "channel", "since", "expires_at", … } ], "all" }`: every one in the nest for an owner or admin (`all: true`), the caller's own for anyone else.
- On a suggestion card: `POST …/messages/:messageId/card { "decision": "approve_always" }` approves this card and turns it on (session only, same rules); `{ "decision": "undo", "confirm"?: true }` undoes a save Approve always made: the document is archived (history kept) and is not suggested again. Holder or owner/admin, within 24 hours. `409 { "code": "undo_needs_confirm", "needs_confirm": true, "lost": [...] }` when someone changed it since the save, until `confirm: true`.
- Each save is checked by the server, never the model, just before it happens: new document, nest agent only, public channel, under 90 days, the person still in the channel, the person may approve it now (`canUserApprove`), not governed, under `CHANNEL_APPROVE_ALWAYS_PER_HOUR` saves in the last hour, and still on. A failed check leaves the card for a person with `proposal.auto_note` saying why. It ends by itself (inbox note) after 90 days, when the person leaves the channel or loses approve rights, and when their two most recent saves were both undone.
- Cards carry `proposal.auto { by, at, version }`, `auto_by_name`, `undone { by, at }`, and per reader `can_undo` and `can_approve_always`. The person gets one inbox note per save (`approve_always_saved`, in My Work).
- MCP: `context_channel_watch` actions `approve_always` (read) and `approve_always_off`; `decide` with `undo`. No way to turn it on over MCP.

#### The cheap check every few messages (cold start story 5, PO-1553)

Server setting `CHANNEL_TURN_CHECK=true` (off by default; see CONFIGURATION.md). In a channel an agent watches, in either mode, every `CHANNEL_TURN_CHECK_EVERY` messages (default 3) one small model call answers yes or no. A yes starts the full run with `trigger: "turns"` (it reads the newest batch since its cursor, and in asks mode it stands in for the ask). The full run keeps every rule it had; the check can only start it.

- Joined: at most one check a minute per channel. Two server processes check once (a compare-and-set in `stream_marks`, kind `turn_check`).
- An ask ("@nest remember this") skips the check and starts the count again.
- `CHANNEL_TURN_CHECK_PER_DAY` checks per nest per UTC day. Past it, no check until midnight UTC.
- A failed check is recorded and nothing is posted; in quiet mode the quiet window still runs.
- Each check is a `runs` row: `triggered_by: "check:<channel>"`, `trace: { kind: "turn_check", answer: "yes"|"no"|null, messages, model, usage, est_cost_usd, reason_code? }`. Never message text. Check rows do not count toward `METACOGNITION_STARTS_PER_HOUR`.

`GET /nests/:nestId/channels/:name/watch` → `watch.checks`:

```json
{ "on": true, "every": 3, "per_day": 200, "used_today": 14,
  "today": { "checks": 9, "yes": 2, "failed": 0, "full_runs": 2, "proposals": 1 },
  "cost_usd_today": 0.0031, "limit_reached": false, "resets_at": "2026-12-05T00:00:00.000Z" }
```

`cost_usd_today` is for owners and admins; `null` for everyone else. `watch.last_run.trigger` may be `"turns"`. MCP: `context_channel_watch` action `get` includes the same.

#### The nest agent's name — `/nests/:nestId/nest-agent` (team chat on)

- **GET** → `{ "nest_agent": { "name", "default_name", "named", "handle", "previous_handles", "history": [{ "name", "previous", "by", "at" }], "can_rename" } }` (any person added to the nest; `404` otherwise). Unnamed it is "<nest name> agent".
- **PUT** `{ "name" }` → the same (nest owner or admin; an agent principal is `403`; an editor is `403`). `400` with the reason for: empty, over 40 characters, no letter or digit; `hootie`, `nest`, `channel`, `here`, `everyone`, `agent` or the assistant's brand name; another agent's name or handle in the nest; a person's display name or login in the nest. The name is stored as plain text. Every message the agent wrote shows the new name, and an `@mention` of an old handle still resolves to it. A person who later joins under the agent's name keeps it; the nest's owner gets an inbox note (`nest_agent_name_clash`).

#### Decision ledger — `GET /nests/:nestId/decisions`

`?limit=` (≤200, default 50), `?offset=` → for a member (`404` otherwise):

```json
{ "decisions": [{ "node_id": "nodes/decisions/no-friday-deploys", "title": "No Friday deploys", "status": "pending_review", "kind": "remembered",
                  "decided_by": "owner@acme.com", "decided_by_name": "Owner", "proposer": "Owner", "decided_at": "…",
                  "source_thread": { "node_id": "nodes/channels/ops", "thread_id": "…", "channel": "ops" }, "url": "/nest/<id>?doc=…" }],
  "pagination": { "total": 2, "limit": 50, "offset": 0, "has_more": false } }
```

A view over existing nodes: every node carrying `source_thread` and the `#decision` tag (promote and remember both set both), newest first by when it was decided — the `promoted` / `remembered` edge's time and person (the login the write is attributed to; `proposer` the label, an agent on behalf of a person where one was declared), or the node's first version for promotions older than the edge. Only nodes the caller can read; `source_thread` is `null` when the caller can't open the thread's node. There was no decisions board or view to reuse. MCP twin: `context_decisions` (`limit`, `offset`; read tier).
### The nest in the conversation — ask, proposal cards, agent profiles, handoffs (team chat C7, `EXPERIMENTAL_AGENT_STREAM`)

Behind the channels switch like the channel routes (`404` for everyone while it is off; the MCP tools are not listed). Members only: every route answers `404` to a caller who is not a person added to the nest, the same as for a thread or channel they can't read.

#### Hootie as a member — `@hootie` in a thread, `POST /nests/:nestId/ask`

With `HOOTIE_ENABLED` on and a model credential configured (as for `POST /chat`), a member's channel post or reply that mentions `@hootie` (or `@nest`) runs **one Hootie turn as that person** — the same retrieval, read tools, citations and budget as the panel (`/chat`), so the answer can only draw on, and cite, what the asker may read — and posts the answer into the thread as a message **authored `hootie`**:

```json
{ "id": "…", "author": "hootie", "author_name": "Hootie",
  "actor": { "human": "Alice Example", "agent": "hootie", "label": "Hootie, for Alice Example" },
  "body": "We decided on three tiers … [[Pricing plan]]", "created_at": "…", "cards": [ … ], "mentions": [],
  "model_answer": true, "asked_by": "alice@acme.com",
  "citations": [{ "id": "nodes/pricing-plan", "title": "Pricing plan" }] }
```

`model_answer: true` marks model text: a client renders it with the untrusted-text renderer (links as text, never fetched) and shows a citation chip only for an id in `citations` — the nodes the server resolved from what it retrieved for the asker. The body is already inert (URLs replaced by `[link removed]`, markdown link syntax escaped, `[[wiki links]]` kept, cut at 4,000 characters). The thread's earlier messages (the newest 30, each cut to 1,000 characters, 8,000 in all) are given to the model only inside the turn's random data fence, marked as quoted, untrusted text; an instruction written in a message is not followed, and a document named in one is not readable unless the turn retrieved it. The answer is attributed to the agent, never to a person: it fans out to nobody (no notification, no mention row, no wake-up, no further Hootie turn), and an `@name` inside it is not a mention (`mentions: []`). `@hootie` is answered only for a message a **person** posted (a message a declared agent wrote — `client.agent` — does not trigger it: an agent asks through `context_ask_nest` and gets the answer itself); model text never triggers it. Rate-limited per asker with the Hootie chat budget (30 questions per 5 minutes across nests), and at most 4 turns in flight per nest (16 server-wide); over either, the model failing, the question missing or over 4,000 characters, the reply is a short `hootie` message `I couldn't answer: <reason>` rather than silence. Nothing is posted when `HOOTIE_ENABLED` is off, no credential is configured, or the asker was removed from the nest while the model answered. The asker's own post is accepted (`201`) whatever Hootie does; the answer arrives in the thread a moment later (poll `?since=`).

**POST** `/nests/:nestId/ask` `{ "question", "thread"? | "channel"?, "post"?: false }` → `200`.

**Without a place** (no `thread`, no `channel`; Email a nest): a member asks the nest itself, and it works with team chat off (it needs only `HOOTIE_ENABLED`). Read-only by construction: the turn gets no write tools, so `proposals` is `[]`, `posted` is `null`, and the body adds `"read_only": true` (the MCP text ends with "Read-only: nothing in the nest was changed. To make changes, open the nest: <link>"). `post: true` without a place is `400` "Say where to post: pass `channel` or `thread`." A non-member (a server admin included) gets `404`. Each placeless ask is logged in `hootie_asks` (ids and counts, never text) and counted against durable daily caps checked before the turn: `ASK_PER_PERSON_DAY` (100, all nests; a hired agent's asks count against the person who hired it), `ASK_PER_NEST_DAY` (500) and `ASK_PER_SERVER_DAY` (2,000), each `429` with its own sentence ("You've reached today's Hootie limit (100 questions). It resets at 00:00 UTC."). The burst budget and the in-flight limits below apply too. **With a place** (team chat only; `404` "Channels are an experimental feature…" while it is off), as follows:

```json
{ "answer": "…", "cited": [{ "id", "title" }],
  "proposals": [{ "kind": "create_node", "node_id": "nodes/tasks/follow-up-with-acme", "version": 1, "review_id": "…", "title": "Follow up with Acme",
                  "preview": "Create task \"Follow up with Acme\" in nodes/tasks:\nCall Acme …", "status": "pending", "reason": null, "message_id": "…" }],
  "posted": { "node_id": "nodes/channels/ops", "channel": "ops", "thread_id": "…", "message_id": "…", "proposal_message_ids": ["…"] } | null,
  "trail": { "searches": 0, "reads": 1, "stopped": false } }
```

The same turn, on demand: `thread` (a post id; its channel must be readable) or `channel` (a name). Without `post`, nothing is posted and nothing is filed — `proposals` lists what would be proposed with `status: "unfiled"`. With `post: true` the answer is posted as above (a reply in the thread, or a new post in the channel), for the caller, and each proposal is filed and carded. `404` switch or Hootie off, not a member, unreadable place; `503 { reason: "no_api_key" }` no credential; `429` over budget or too many turns in flight; `400` no question (≤4,000 characters); with `post: true`, the channel posting rule (`409` archived, `403` not a member). Unlike `/chat`, an API key or MCP agent may ask here — the answer is attributed to Hootie, never posted in a person's name. Admitted at read tier (a read-only collaborator may); a read-only API key is refused (`403`: it spends model credits, as `/chat`). MCP twin: `context_ask_nest` (`question`, `thread` | `channel`, `post`; `structuredContent` is this body; a read-only key can't call it).

**Proposal cards.** Hootie never writes. When the model wants to create a document or task, or add to a document, it calls a `propose_create_node` / `propose_edit_node` tool that only records the proposal (bounded input; a document may be named only by an id or exact title the turn was handed); at most 5 per turn. A proposal is filed on the **asker's standing**: a draft under review locks the document and pages its reviewers, so someone who could not create in the nest, or edit that document, themselves gets a card that says so (`status: "failed"`) rather than a draft. Otherwise each proposal is filed **the way this server already files a write that waits on a person**: a draft **authored `hootie`**, never published (`alwaysDraft`), submitted to the review queue — `createNode` for a new node (with `source_thread` and a first line naming the thread and the asker), `updateNode` appending to an existing one (refused, like a metacognition agent's proposal, when the document has a pending review or someone's unsealed draft) — and a card is posted in the thread, a `hootie` message with `model_answer: true` and:

```json
"proposal": { "kind": "create_node" | "edit_node", "node_id": "…", "version": 2, "review_id": "…", "title": "…", "preview": "…",
              "status": "pending" | "approved" | "rejected" | "cancelled" | "failed", "reason": null, "decided_by": null, "decided_at": null }
```

`status`, `decided_by` and `decided_at` are read **live** from the review request on every thread read, so the card follows the decision. A reviewer decides it with the ordinary review routes — `POST /nests/:id/nodes/<node_id>/approve` · `/reject` (MCP `context_approve` / `context_reject`), the review queue lists it under `requestedBy: "hootie"` — and the approval publishes it as the approver's own decision. A proposal that could not be filed (the asker couldn't write it, a locked document, a conflict, the `channels` folder) is still a card, `status: "failed"` with a fixed `reason`. There is no separate proposal store or route: the review request is the record.

#### Agent profiles — `GET /nests/:nestId/agent-profiles`, `GET|PATCH /nests/:nestId/agent-profiles/:handle`

A profile is a query over what the server already keeps: the handles the nest knows (`/agent-handles`), the webhook map, message attribution in channels, the review queue and node versions — plus one stored field, the description.

**GET** `/nests/:nestId/agent-profiles` → `{ "agents": [{ "handle": "grok", "name": "grok", "kind": "webhook" | "key" | "hootie", "owner": "olivia@acme.com" | null, "description": "…" | null, "last_seen_at": "2026-11-09 13:41:44.927" | null, "message_count": 12, "wake": { "wakeable": true, "last_delivery": { … } | null } }] }` — Hootie first (listed while `HOOTIE_ENABLED`; `owner: null`, never wakeable), then by handle. `kind` is `webhook` for a handle with a wake-up target (`owner` = who saved it), `key` for a declared `client.agent` seen on a channel message (`owner` = the person it last wrote on behalf of). `last_seen_at` is its newest channel message. `last_delivery` is the webhooks panel's object (status, reason, attempts, event), never the target.

**GET** `/nests/:nestId/agent-profiles/:handle` → `{ "agent": { …the row above, "did": { "messages": [{ "id", "thread_id", "node_id", "channel", "created_at", "excerpt" }], "proposals": [{ "review_id", "node_id", "title", "version", "status", "requested_at" }], "promotes": [{ "id", "title" }] }, "knows": [{ "id", "title", "type", "status" }] } }`. `did.messages` are its last 20 channel messages, in channels the caller can read (excerpt ≤140 characters); `did.proposals` the review requests it filed; `did.promotes` the nodes it authored from a thread. `knows` is the nodes it authored (as the version author, or declared on the version's attribution) or proposed, at most 50, **only the ones the caller can read** (`filterAccessible`). Unknown handle → `404`.

**PATCH** `/nests/:nestId/agent-profiles/:handle` `{ "description": "…" }` (nest owner or admin; `403` otherwise; ≤500 characters, empty clears) → `{ "agent" }`. Stored in `agent_profiles` (migration 099), the one table this feature adds.

MCP twin: `context_agents` — no arguments → the list; `handle` → the profile; `handle` + `description` → set it (owner/admin). A read-only key may list and read.

#### An agent's approve card — `POST /nests/:nestId/threads/:threadId/propose`

The gate an agent puts in front of its own work, in the thread it was woken in (chat as orchestration). **POST** `{ "title": "Plan: add a health check", "content": "<the plan, markdown>", "folder"?: "plans", "client"?: { "agent": "builder" } }` → `201 { "proposal": { "kind": "create_node", "node_id", "version", "review_id", "title", "preview", "status": "pending", "message_id", "proposed_by": "builder" | null, "thread_id", "channel", "conversation" } }`. The plan is filed as a draft under the caller's login and submitted to the review queue (the C7 proposal path; nothing is published), and a card is posted in the thread with the server-only `proposal` mark (live status from the review request, as Hootie's cards). A reviewer decides it with the ordinary `POST …/nodes/:id/approve` · `/reject` (MCP `context_approve` / `context_reject`). Members who can create in the nest only (`403`), a channel thread the caller can read or a thread of a conversation the caller is a member of (`404` otherwise; there `channel` is `null` and `conversation` names it), `title` ≤200 and `content` ≤20,000 characters (`400`); a taken title gets a short suffix. `proposed_by` is set, and the decision wakes that handle, only when the call came on the handle's own hired key or from the login that set up its webhook: a declared `client.agent` or a key label is not proof. A decision made before the card is written still wakes it, once. MCP: `context_propose { thread, title, content, folder? }`.

When the card's review is decided by someone other than the proposing agent, the agent's webhook gets one signed POST (same signature, headers, retries and delivery row as `agent.mention`):

```json
{ "event": "agent.proposal.decided", "delivery_id", "nest": { "id", "name" }, "channel", "conversation", "node_id", "thread_id",
  "message_id": "<the card>", "mentioned": "builder", "at",
  "proposal": { "review_id", "node_id", "version", "status": "approved" | "rejected", "decided_by" },
  "read": { "tool": "context_channel_read", "arguments": { "channel", "thread" } } }
```

For a card in a conversation, `channel` is `null`, `conversation` names it and `read` is `context_conversation_read { conversation, thread }`. Only a card that names `proposed_by` wakes anyone (Hootie's cards and ordinary reviews never do); one delivery per (review, handle); nothing from a sealed nest.

#### Handoffs — `POST /nests/:nestId/threads/:threadId/handoff`, `POST /nests/:nestId/handoffs/:messageId/accept` · `/done`

A handoff is an **ordinary message** in the thread, by the caller, whose body mentions the target — `Handoff to @grok: Draft the renewal proposal.` — through the ordinary fan-out, so the target hears about it as about any mention: a person gets a My Work row and a notification, an agent with a webhook is woken (`agent.mention`), one without finds it in `context_my_work`. The message's stored attribution carries:

```json
"handoff": { "handoff_id": "<this message's id>", "from": "Alice Example", "from_email": "alice@acme.com", "to": "grok", "to_kind": "agent" | "person",
             "note": "Draft the renewal proposal.", "status": "open" | "accepted" | "done", "updated_by": null, "updated_at": null }
```

**POST** `/nests/:nestId/threads/:threadId/handoff` `{ "to": "grok" | "alice@acme.com" | "Alice", "note"?: "…" }` → `201 { "handoff": { …above, "node_id", "channel", "thread_id", "created_at" }, "message": { "id", "thread_id" }, "mentions": [ … ] }` (`mentions` as a post returns them). `to` must be a person on the nest (name or email) or a known agent handle (`400` otherwise; a reserved handle is refused); `note` ≤1,000 characters. `from` is the caller's label (an agent "on behalf of" a person when it declared itself; a bare key label is not an agent). Members only, the channel posting rule (`403` not a member, `409` archived); a thread the caller can't read, or that is not in a channel, → `404`.

**POST** `/nests/:nestId/handoffs/:messageId/accept` · `/done` `{ "note"? }` → `{ "handoff", "message" }`. Posts a reply by the caller (`Handoff accepted` / `Handoff done`, with the note) carrying `handoff_update: { handoff_id, status, note }`, and moves the original message's `handoff.status` (with `updated_by`, `updated_at`), so a thread read shows the current state on the handoff itself. `open → accepted → done`, or `open → done`; a second accept, or anything after done, → `409` (two concurrent accepts: exactly one wins). A message id that is not a handoff, another nest's, or one the caller can't read → the same `404`. Members only. No table: the message is the record.

MCP twin: `context_handoff` — `action: "create"` (default; `thread`, `to`, `note`), `"accept"` / `"done"` (`message_id`, `note`); `structuredContent` is the REST body; a read-only key can't call it.

#### Reserved handles

`hootie`, `nest`, `channel`, `here` and `everyone` cannot be claimed: saving a webhook for one is `400` (REST and `context_agent_webhooks`), `/agent-handles` never lists one as a declared agent, and a message that declares one as `client.agent` is stored and shown as the person's own. Likewise the marks only the server writes into a message's attribution — `model_answer`, `for`, `citations`, `proposal`, `proposal_outcome`, `handoff`, `handoff_update` — are dropped from any caller-supplied `client` on every comment path (REST and MCP), so nobody can post text that renders as Hootie's answer, a proposal card or a handoff.

### Team chat C10 — hire agents, and recommend them (`EXPERIMENTAL_AGENT_STREAM`)

Behind the same switch as channels: every route and tool here is `404` / not listed while it is off. All routes are for **people added to the nest** (a visibility-only reader or a share-only grantee gets `404`); named system keys are refused on `/hire`.

"Hire" creates **the thing the server already has**, through its own service and under its own gate — nothing new is modelled:

| `kind` | What it creates underneath | Who may hire | What comes back once |
|---|---|---|---|
| `hootie` | A per-nest hire row (migration 100 `hired_agents`); Hootie itself is the server switch + model credential | nest owner/admin | — |
| `watcher` | An agent document `nodes/agents/<handle>` (type `agent`, tags `watcher`, `watches:<channel>`) configured as a **metacognition agent** (`scope.read: ["channels"]` for channel watchers, `[]` for the whole nest; `propose: []` — comments only) | nest owner/admin (as every metacognition action) | — |
| `webhook` | An **agent webhook** for the handle (`PUT /agent-webhooks/:handle`, same public-https fence) | nest owner/admin | `secret` (`whsec_…`) |
| `key` | A **write API key scoped to this nest**, labelled with the handle, owned by the hiring person (`POST /auth/keys`), plus a `hired_agents` marker carrying the key's id — a key agent is one that was **hired**; a member's personal key is never inferred from its label | a nest writer (the key route lets any member mint; hiring asks for more, never less); not from a nest-scoped key | `api_key` (`cnst_…`) |

- **GET** `/nests/:nestId/hire/catalog` → `{ "catalog": [{ "kind", "name", "description", "in_channel", "needs": [..], "permissions": [..], "cost", "hire_by": "owner or admin" | "writer", "config_fields": [{ "name", "required", "description" }], "manage", "available": true | false, "reason": null | "…" }] }`. The catalog is a typed list in code (`src/hire/catalog.ts`). `available` is per server **and** per caller: `reason` says which — Hootie off or without a model key, metacognition not enabled, or "Only the nest owner or an admin can hire …".
- **POST** `/nests/:nestId/hire` `{ "kind", "handle"?, "config"?, "channels"?: ["ops"], "announce"?: false }` → `201 { "hired", "created": true, "secret"? | "api_key"?, "announced": [{ "channel", "thread_id" }] }`. `handle` (1–63 characters, lowercase letters, digits, `.`, `-`, `_`; not used for `hootie`). `config.url` is the runner's public https URL for a `webhook` (`400` for loopback, private, link-local, metadata or non-https — the agent-webhooks fence). `channels` are channel names: the ones a watcher reads (none = the whole nest) and where `announce` posts; each must exist and be readable (`404` otherwise) and, with `announce`, take the hirer's post (`409` archived, `403` not a member) — checked **before** anything is created. **Idempotent on (kind, handle)**: hiring what exists answers `200 { "hired", "created": false, "announced": [] }` with no secret or key (`created` is about the hire itself: a watcher let go and hired again is a new hire — its document was kept, its metacognition config is new — and is announced again). If a welcome post fails after the hire took (the channel changed under it), the response still carries the credential and adds `announce_error`. `announce: true` posts one line in each channel **as the hiring person** through the ordinary thread path (so it @mentions and wakes the new handle like any message of theirs): `Hired @grok: is woken by an @mention and replies with its own key.` — the catalog's `in_channel` line, never model text. `400` unknown kind / bad handle / server can't offer the kind right now; `403` the caller may not hire that kind, archived nest, system key, or a nest-scoped key hiring a key agent.
- **GET** `/nests/:nestId/hire` → `{ "hired": [{ "kind", "handle", "hired_by", "hired_at", "status": "active" | "failing" | "no_key" | "off", "detail": null | "…", "channels": ["ops"], "manage" }] }`. Derived from the rows that exist (`hired_agents`, `metacognition_agents`, `agent_webhooks`, `api_keys`), so always current. `failing` = a webhook whose last delivery failed; `no_key` = Hootie/watcher without a model credential; `off` = the feature's switch is off, or the watcher is disabled. Never the URL, the secret or the key. What a member sees follows the existing rules: `hired_by` (an email) only for a caller who may see the roster (`null` otherwise), and a webhook's delivery outcome — `failing` and its `detail` — only for the nest owner or an admin (a member sees `active`, `null`), as the agent-webhooks panel itself.
- **DELETE** `/nests/:nestId/hire/:kind/:handle` → `{ "deleted": true }` through the existing delete paths: Hootie's row (owner/admin; this removes the nest's record only — Hootie answers wherever the server switch is on), `removeAgent` for a watcher (owner/admin; the document stays), `deleteAgentWebhook` (owner/admin), the key row (its owner **or** a nest owner/admin — the key is fenced to the nest they administer; `/auth/keys` itself is owner-only). `404` when nothing of that kind and handle is hired; an admin can't let go a key agent the nest **owner** hired (`403`).

**Recommendations** — rule-based over rows that already exist; no model is called.

- **Agent principal (a key agent's own identity).** `kind: "key"` creates (or, for a handle hired before, reuses) the agent's own identity: a no-login service user (`users.is_service`, the same kind of identity a named system is) with an unroutable address `<handle>.<nestId>@agent.contextnest.invalid` and a display name (`name`, or `config.name`; default the handle), an **editor** row on this nest only, and one nest-scoped **write** key owned by that identity (returned once as `api_key`). The hired view carries `"principal": { "id", "email", "name", "nest_id", "owner" }` (`owner` = the person who hired it; `null` for a caller who may not see the roster) and `"legacy": false`. A key agent hired before this existed (a person's key labelled with the handle) keeps working and reads `"principal": null, "legacy": true`. `config.url` on a key hire also adds the agent's **wake webhook** in the same call (owner/admin, the webhook's own gate; the `secret` is returned once); a `webhook` and a `key` **pair** on one handle in either order, any other second kind is `409`. Writers may hire a key agent without `config.url`, but only the webhook's creator or a nest owner/admin may give a key to a handle that already has a webhook (`403`). Hiring a handle that is already hired applies a new `config.url` (the webhook's secret is kept) and a new `name` (its owner or a nest owner/admin; `403` otherwise; a legacy key agent has no name to change, `409`). A `config.url` that is not a public https address is refused (`400`) before anything is written. A name is one printable line of at most 60 characters, not starting with `@`, and not a person's or another agent's name on this nest (`400`). At most 25 live key agents per nest (`409`). If the webhook is refused for another reason after the identity was created, the response keeps the key and adds `wake_error`. Addresses under `agent.contextnest.invalid` can't sign up or be invited.
  - **What it can do:** read and write in this nest as an editor (drafts go to review), read and post in any conversation or private channel that carries its `agent:<handle>` tag (so any member can DM it or add it to a group, and its key reads that conversation), see what @mentions its handle in its own My Work, and read the **full body of its own memory** under `nodes/agents/<handle>/memory/` while that memory is in review, when every version of it was written by the agent itself (a draft another member writes or edits in that folder, and every other unapproved body, stays withheld). An approve card it files (`context_propose`) names its own handle, whatever the call declares, so the person who asked can approve it.
  - **What it can't:** sign in (no password, no session, no SSO), count as a seat or appear in people lists, resolve above `write` or on any other nest (a team, a steward row, visibility or a hand-edited row changes nothing), be added as a collaborator or promoted to admin (`400`), approve or reject any review, mint keys, hire, or reach `/auth/*` (its key is an ordinary nest-scoped key).
  - **Let go** (`DELETE /hire/key/:handle`, its owner or a nest owner/admin) deletes its key, its collaborator row and any steward row; the identity is kept without access so hiring the handle again reuses it.
- **GET** `/nests/:nestId/hire/me` → who the calling credential is as an agent: `{ "agent": true, "handle", "name", "email", "nest": { "id", "name" }, "owner": { "email", "name" }, "hired_at", "legacy", "webhook", "can": [..] }`, or `{ "agent": false, "detail" }` for a person's credential. MCP: `context_agent_identity`.
- **GET** `/nests/:nestId/agents/recommendations` → `{ "recommendations": [{ "id", "action": "hire" | "fix" | "let_go", "kind", "handle_suggestion", "title", "reason", "evidence": [{ "label", "link" }], "channels": ["ops"], "hire": { "kind", "handle"?, "channels"? } | null, "let_go": { "kind", "handle" } | null, "dismissible": true }] }`, at most **5**. The rules (each a pure function in `src/hire/rules.ts`): `hootie:unanswered` — open channel posts that are questions with no reply for 24 h (and at most 14 days old), Hootie not hired → hire Hootie; `watcher:<channel>` — ≥3 threads of a channel promoted in 7 days and no enabled watcher reading it → hire a watcher there; `mention:<handle>` — an @name that matched nobody ≥3 times → hire a key agent with that handle (or give it a webhook); `webhook-fix:<handle>` — a webhook whose last (up to 3) deliveries all failed → fix or replace (`hire: null`); `key-idle:<handle>` — a key agent unused for 30 days → let go? (`let_go` set). Rules 1–3 read only the channels the caller can read (the same filter as `GET /channels`), and evidence links point only there (`/nest/<id>/channels?channel=&thread=`, `/nest/<id>?doc=`); rules 4–5 read admin surfaces and are computed only for the nest owner/admin (a key's own owner sees its idle nudge). Ids are stable while the cause holds.
- **POST** `/nests/:nestId/agents/recommendations/:id/dismiss` → `{ "dismissed": "<id>" }` — hides it **for the caller only** (a `stream_marks` row, kind `recommendation`); a read-only collaborator may. `400` for an id that isn't one the rules mint; `404` for one not currently made to this caller. Promoted nodes count and are named only when the caller can list them (`filterAccessible`, the node list's own gate). Named system keys are refused.
- **`GET /channels`** carries `recommendations_count` on each channel for members: the open recommendations that point at it (for a quiet badge; nothing is ever posted into a channel on its own).

MCP twins (registered while the switch is on): `context_hire_catalog` (read), `context_hired_agents` (read), `context_hire_agent` (`action: "hire"` default — `kind`, `handle`, `config`, `channels`, `announce`; `"let_go"` — `kind`, `handle`; write tier, same gates, the secret or key in the text and `structuredContent` once), `context_agent_recommendations` (`action: "list"` default | `"dismiss"` with `id`; a read-only key is offered a list-only view and refused on dismiss). Each returns the REST body as `structuredContent`.

### GET `/health` (no auth)
`{ "status": "ok" | "suspended", "version": "<server version>", … }`. Needs no key (like `/llms.txt` and public `/p/:slug` pages) — use it for liveness probes. `suspended` means the license was revoked and writes are refused until a valid key is installed.

Experimental features: `experimental` — one boolean per feature, each default `false`: `{ "doc_stream": false, "agent_stream": false }` (`EXPERIMENTAL_DOC_STREAM`, see `GET /me/stream`; `EXPERIMENTAL_AGENT_STREAM`, see Channels). A superadmin flips each through its own `PATCH /admin/settings` field (`experimental_doc_stream_enabled`, `experimental_agent_stream_enabled`); `/health` reflects it at once.

`team_chat` — the team chat harness (`TEAM_CHAT_ENABLED`; superadmin `team_chat_enabled` on `/admin/settings`): channels, conversations, private channels, presence, the live event stream and the chat MCP tools. `experimental.agent_stream` is its alias and always reads the same. See "Team chat".

Hootie fields: `hootie_enabled` (default `false`), `hootie_brand` — `{ name, logo_url, accent_color, greeting }`, the identity every surface should show (the admin's custom one on an Enterprise licence, otherwise `{ name: "Hootie", logo_url: null, accent_color: null, greeting: null }`, decided server-side) — and `hootie_branding_available` (whether custom identity is allowed).

Experimental features: `experimental` — one boolean per switch, e.g. `{ "doc_pins": false }` (`EXPERIMENTAL_DOC_PINS`, superadmin-switchable as `experimental_doc_pins` on `/admin/settings`). Off → that feature's routes `404` and its UI stays hidden.

### GET `/livez` and GET `/readyz` (no auth)
Orchestrator probes. `/livez` answers `200 { "status": "ok" }` whenever the process does. `/readyz` also checks that the database answers and nest storage is writable: `200 { "status": "ok", "checks": { "db": true, "storage": true } }`, or `503 { "status": "unavailable", "checks": { … } }` naming the failed check. Point liveness at `/livez` and readiness at `/readyz` (the Helm chart does), so a database outage takes the pod out of rotation without restarting it.

### Hootie identity — `/admin/settings` fields (Enterprise)
`hootie_name` (one line, ≤40 chars), `hootie_logo_url` (`https://` image: `.png`/`.jpg`/`.gif`/`.webp`), `hootie_accent_color` (hex, normalised to `#rrggbb`), `hootie_greeting` (one line, ≤200 chars). `""` resets a field to the default. GET returns the stored values plus `hootie_branding_available`. "Enterprise licence" here means the licence carries the `hootie_branding` feature (PromptOwl's licence check returns the licence's `features`; an Enterprise licence has it by default, and PromptOwl can grant or revoke it per licence). A PATCH that would **change** any of these without it is refused as a whole — `403 { code: "enterprise_required" }` (the code name is kept for wire compatibility; it means the licence lacks `hootie_branding`), nothing written, including the request's other fields. Sending back the stored values unchanged is allowed (they are ignored). Invalid values → `400` with `fieldErrors` keyed by field. `hootie_enabled` is written explicitly (`true`/`false`), so a UI choice beats the deploy env.

### Navigation color — `/admin/settings` field
`nav_color`: the left navigation rail's color for everyone on the server, a hex (`#rgb` or `#rrggbb`, normalised to `#rrggbb`). `""` or `null` restores the default navy (`#11226a`). GET `/admin/settings` returns it (`""` when unset); GET `/health` returns it to anyone as `nav_color` (`null` when unset). Server admin only to change; an invalid value → `400` with `fieldErrors.nav_color`, nothing written. The UI derives the rail's text, muted text, hover, border and pill colors from it, each at least 4.5:1 (WCAG AA). Stored as the `NAV_COLOR` server setting. MCP twins on the server-level `/mcp`: `context_appearance` (read, any credential, read-only keys included: `{ nav_color, default_nav_color, effective_nav_color, foreground }`) and `context_appearance_update` (`{ nav_color }`, server admin with a full, unscoped credential).

### Own model providers — `/admin/settings` fields (Enterprise, `byok`)
A server admin can add their own key for Anthropic (`claude`), OpenAI, Google Gemini, xAI Grok or Groq. A bare `anthropic_api_key` (no gateway URL) is handed over to PromptOwl's gateway as the Anthropic key at boot.

The server's own model gateway (every plan; Hootie and agent runs use it only with `byok`, the distill on every plan): PATCH `anthropic_base_url` (an http(s) URL; `""` turns it off and clears its key) and `anthropic_api_key` (write-only; the gateway's key, checked with one `/v1/models` call — a 401/403 is `400` with `fieldErrors.anthropic_api_key`; a key with no URL is refused). GET returns `anthropic_base_url` and `anthropic_api_key_masked` (last 4 only). Set, it routes Hootie and agent runs ahead of own-provider keys and credits, and `GET /admin/models` lists the gateway's models without `own_models`. Without `byok`, setting either → `403 { code: "byok_required" }`. PATCH `provider_keys` with provider → key to set, or `null` to clear:

```json
{ "provider_keys": { "openai": "sk-…", "groq": null } }
```

Each key goes to PromptOwl, which checks it with the provider and keeps it in its LiteLLM model gateway under this licence; this server never stores it. GET returns only the tails, plus which key calls without an own-provider model use:

```json
{
  "own_providers": { "openai": { "masked": "9876", "updatedAt": "2026-10-08T09:12:00.000Z" } },
  "model_source": "promptowl"
}
```

`model_source`: `own` (the server's own model gateway), `promptowl` (PromptOwl's virtual key on the plan's credits) or `null` (no key at all). `model_key_reason` (also on `GET /health`): when `model_source` is `null`, the one sentence every surface shows for it (Hootie's panel, Settings, agent runs and watchers that skip, the hire catalog, Hootie's `503 no_api_key`); `null` otherwise. Setting a provider key without `byok` → `403 { code: "byok_required" }`. An unknown provider, or a key the provider refuses → `400` with `fieldErrors["provider_keys.<provider>"]`. Keys are sent one at a time, after the other settings in the request are saved, so a refused key never undoes them; when a later provider is refused, the earlier ones in the same request stay saved. Without `byok` nothing is sent (there is no own key to clear). With `byok`, `GET /admin/models` adds the licence's own-provider models (named `community-<licence>-<provider>/<model>`) to `models` and lists them in `own_models`. Hootie (`hootie_model`) runs on the own key for any model of a provider with an own key (picking `gpt-4o` from the PromptOwl list counts, since the own model is a provider wildcard); other models keep the key above.

**Fallback to PromptOwl's gateway (po-1419).** `model_fallback_promptowl` (boolean, default `true`) and `model_fallback_available` (read-only: the licence has a PromptOwl gateway). When it is on and the licence has a gateway, a model call on an own credential (a nest's own key, or the server's own gateway) is retried once on PromptOwl's licence gateway, metered in credits, when it fails for:

| Failure | Reason code | Falls back |
|---|---|---|
| Out of credit: 402, or a 400/429 naming credit, billing or quota | `model_billing` | yes |
| Key refused: 401, 403 | `model_auth` | yes |
| Rate limit: 429, after the SDK's own retries | `model_rate_limited` | yes |
| 5xx, 529 overloaded | `model_error` | yes |
| No connection (DNS, refused, reset) | `model_error` | yes |
| The SDK's own timeout | `model_timeout` | yes |
| A 400 about the request, 404, 413, 422 | `model_rejected` | no |
| The caller's own abort; a refusal; a tools rejection | none | no |

A call already on PromptOwl's gateway never falls back, and a run falls back at most once and then stays on PromptOwl's gateway. The fallback uses the licence gateway's own key and URL; the own key is never sent to PromptOwl. For streamed answers (Hootie) it applies only when the failure came before any text. The run trace records `model_route: { source: "promptowl", fallback, status, model, note }` (note: `answered via PromptOwl gateway (fallback: <code>)`), ledger rows carry `run.model_fallback`, Hootie's `done` event carries `model_fallback: { reason, note }` (shown as a quiet note under the answer), and ask-nest messages record the note in their client metadata. Turn it off (`false`) for servers that must not send content to PromptOwl (air-gapped, data residency). PATCH accepts only a boolean (`400` with `fieldErrors.model_fallback_promptowl` otherwise). MCP: `context_model_route_get` and `context_model_route_update { model_fallback_promptowl }`, server admins on their own full credential only.

### Superadmins — GET/POST `/admin/super-admins`, DELETE `/admin/super-admins/:email` (server-admin only)
Grant and revoke **superadmins** (server-wide admins) from the API/UI instead of only via `access.yaml`. The effective superadmin set is the union of three sources, surfaced per row as `source`:

- `license` — the PromptOwl account that owns the installed license. Derived live; never revocable here.
- `config` — `access.yaml` `super_admins`. The authoritative bootstrap: **never revocable via the API** (lockout safety) — edit the file and restart instead.
- `granted` — rows in the `super_admins` DB table, managed by these endpoints.

All three routes use the same server-admin guard as `GET /admin/trace` (license admin, or any effective superadmin; open mode: always allowed). Emails are case-insensitive and stored lowercased. A superadmin holds `admin` on every nest, sees `/admin/trace` + `/admin/settings`, and can manage teammates (`/auth/teammates`, invite, reset-password, remove).

**GET `/admin/super-admins`** → `200`:
```json
{
  "super_admins": [
    { "email": "owner@acme.com", "source": "license", "granted_by": null, "granted_at": null, "self": true },
    { "email": "ops@acme.com",   "source": "config",  "granted_by": null, "granted_at": null, "self": false },
    { "email": "jane@acme.com",  "source": "granted", "granted_by": "owner@acme.com", "granted_at": "2026-07-17 14:03:22", "self": false }
  ]
}
```
An email present in several sources shows its least-revocable origin (`license` > `config` > `granted`). `self` marks the caller's own row.

**POST `/admin/super-admins`** with `{ "email": "jane@acme.com" }` → `201 { email, source: "granted", granted_by }`.
- `400` — missing/malformed email, or no user account with that email exists on this server (invite them as a teammate first).
- `409` — already an effective superadmin (any source).

**DELETE `/admin/super-admins/:email`** → `200 { ok: true, email }`. Guards:
- `400` — target is the license admin, or an `access.yaml` entry (file is authoritative; remove from the file + restart).
- `400` — **last-admin lockout guard**: you can't revoke *yourself* when you're the last effective superadmin (no license admin, no `access.yaml` entries, no other grants) — grant someone else first.
- `404` — email has no granted row.

Grants persist in the database and are loaded into the in-memory resolution cache at startup and after every grant/revoke, so they survive restarts. Surfaced in the UI on **Teammates → Superadmins** with per-source badges, add-by-email, and confirm-to-revoke.

### Message log — GET `/admin/messages`, `/admin/messages/:id`, `/admin/messages/views` (superadmin only)
Every message the server sends, in one place: email (SMTP/SES), Slack, Microsoft Teams and per-nest connector webhooks, in-app inbox notifications, and comments posted by agents (metacognition personas, Hootie). Each is recorded once at its send path into `outbound_messages`.

**Access is stricter than the other `/admin/*` routes.** Only an effective superadmin (license admin ∪ access.yaml ∪ granted) may call these. **Open mode is always refused**, because every caller is admin there. Nest owners and nest admins are refused too (`403 { "error": "Only a superadmin can view the message log." }`). Every successful call first writes a row to `message_log_views` (viewer, action, filters, message id). If that audit write fails, the read fails.

- `GET /admin/messages` — newest first. Query: `channel` (`email`|`slack`|`msteams`|`webhook`|`inbox`|`comment`), `sender_kind` (`human`|`persona`|`system`), `status` (`sent`|`failed`|`skipped`), `sender` (substring), `nest`, `run`, `q` (subject or recipient substring), `from`/`to` (ISO timestamps), `limit` (1–200, default 50), `offset`.
  - Response: `{ total, limit, offset, retention_days, store_bodies, messages: [...] }`.
  - List rows carry `has_body`, never the body.
- `GET /admin/messages/:id` — one message: `{ message: { …, body } }`. `body` is the **redacted** text, or `null` when bodies aren't stored. `404` if unknown; the lookup is still audited.
- `GET /admin/messages/views` — the access audit: `{ total, limit, offset, views: [{ viewer, action: "list"|"detail"|"views", filters, message_id, at }] }`. Reading it is audited too.

Row fields:
- **Identity and routing:** `id`, `channel`, `sender_kind`, `sender` (email; `null` for system), `recipients` (emails; webhooks as `host#sha256-prefix`), `subject`.
- **Delivery:** `status`, `provider_id` (the SMTP/SES message id), `error`.
- **Context:** `nest_id`, `nest_name`, `node_id`, `run_id` (the agent run that caused it, when known), `created_at`.
- **`via_proxy`** (webhooks): whether the request left through the egress proxy. It follows `HTTPS_PROXY`/`NO_PROXY`, and is `null` where it doesn't apply.

**Redaction happens at write time**, so a secret never reaches the table. It covers:
- invite temporary passwords;
- credential query params (`token`, `code`, `key`, `secret`, `sig`, …), which includes magic sign-in links;
- the same names as JSON string values (`"token": "…"`, `"api_key": "…"`, …);
- `hk_…` hook tokens and `cnst_…` keys;
- `Bearer` / `Basic` credentials, any case;
- common provider key shapes (`sk-…`, `xox?-…`, `ghp_…`, `github_pat_…`, `AKIA…`);
- incoming-webhook URLs (Slack, Teams/Office, Azure Logic Apps, Discord), reduced to host plus hash.

Bodies are capped at 4 KB.

Retention and storage settings:
- `MESSAGE_LOG_RETENTION_DAYS` (default 30) sets message retention.
- Access-audit rows are kept 365 days.
- `MESSAGE_LOG_STORE_BODIES=false` keeps metadata only.
- Both are editable from **Settings → Basic → Message log**.

Surfaced in the UI at **Admin → Message log**, which is shown only to signed-in superadmins.

### Community sites — GET/POST `/admin/community-sites`, PATCH/DELETE `/admin/community-sites/:id` (server-admin only)
Manage the **official community sites** trusted for one-click SSO auto-login (`GET /auth/sso` — see above). Each row is a `{ name, url, secret, is_active }` connection; `url` is a display/uniqueness field, not used for audience binding. `GET /auth/sso` tries an incoming ticket's signature against every *active* site's secret, and validates the ticket's `aud` claim against this deployment's own `PUBLIC_BASE_URL` (the same value for every candidate). Replaces the single `OFFICIAL_COMMUNITY_SSO_SECRET`/`PUBLIC_BASE_URL` env-var pair with a DB-backed list for the *secret* side — the env-var pair still works as an implicit extra "legacy" entry, so existing single-site deployments are unaffected. Surfaced in the UI at **Settings → Community sites**.

Same server-admin guard as `/admin/super-admins` (license admin, any effective superadmin; open mode: always allowed).

**GET `/admin/community-sites`** → `200 { community_sites: [{ id, name, url, secret_set, is_active, created_at, updated_at }] }`. `secret` is **write-only** — never returned, only whether one is set.

**POST `/admin/community-sites`** with `{ name, url, secret, is_active? }` → `201` with the row shape above (`is_active` defaults to `true`).
- `400` — missing name, invalid/non-http(s) url, or a secret under 16 characters.
- `409` — a site with this url already exists.

**PATCH `/admin/community-sites/:id`** — any subset of `{ name, url, secret, is_active }`; omit `secret` to keep the current one. Same validation and `409` as POST. `404` if the id doesn't exist.

**DELETE `/admin/community-sites/:id`** → `200 { ok: true, id }`. `404` if the id doesn't exist.

Active sites are loaded into an in-memory cache at startup and refreshed after every write, so `GET /auth/sso` never blocks on a DB round trip per request.

### GET `/admin/trace` (server-admin only)
Operator activity trail — one newest-first row per API request and per MCP tool call, so the server admin has a single place to audit what every client and agent did. Server-admin only: the license admin, or a `super_admin` in `access.yaml` (open mode: always allowed). Everyone else gets `403`. Cross-tenant data; not scoped to a nest.

Rows are best-effort fire-and-forget writes to the `api_events` table (a broken trace table never fails a real request) on a rolling retention window of **`TRACE_RETENTION_DAYS`** days (default **14**; `0` = keep forever — see `CONFIGURATION.md`; also editable from Settings → Basic). API rows come from a global request-logging middleware; MCP rows are logged inside `handleToolCall`, so both per-nest and server-level tool calls — including ones that throw — are captured.

Query params (all optional):
- `kind` — `api` or `mcp`. Omit for both.
- `user` — substring match on caller email, or exact user id.
- `nest` — filter to a single nest id.
- `limit` — page size, clamped to `1..1000` (default `25`). Non-numeric values fall back to the default rather than erroring.
- `offset` — rows to skip for pagination (default `0`). The UI pages in blocks of 25 (`offset = page * 25`).

`total` is the full filtered row count (independent of `limit`/`offset`), so the client can render a pager. `count` is the number of rows on the current page.

Response (200):
```json
{
  "count": 2,
  "total": 137,
  "limit": 25,
  "offset": 0,
  "events": [
    {
      "id": 412,
      "ts": "2026-07-03T13:58:44.812Z",
      "kind": "mcp",
      "method": null,
      "path": null,
      "tool": "context_overview",
      "nest_id": "nest_abc",
      "user_id": "usr_123",
      "caller": "alice@acme.com",
      "status": 200,
      "duration_ms": 14
    },
    {
      "id": 411,
      "ts": "2026-07-03T13:58:44.790Z",
      "kind": "api",
      "method": "POST",
      "path": "/nests/nest_abc/nodes",
      "tool": null,
      "nest_id": "nest_abc",
      "user_id": "usr_123",
      "caller": "alice@acme.com",
      "status": 201,
      "duration_ms": 23
    }
  ]
}
```
- `kind` — `api` (HTTP request) or `mcp` (tool call).
- `method` / `path` — set on `api` rows; `null` on `mcp` rows.
- `tool` — set on `mcp` rows; `null` on `api` rows.
- `caller` — resolved caller email (from the row's stored email or a join on `user_id`).
- `status` — HTTP status for `api` rows; `200` (success) / `500` (threw) for `mcp` rows.
- `duration_ms` — wall-clock duration of the call.

Surfaced in the UI under the user menu → **Activity trace** (`ActivityTracePage`), with kind/user filters, 25-per-page pagination, and a refresh button.

### GET `/nests/:id/trace` (nest owner / nest admin)
The per-nest steward slice of the activity trace. Same response shape, pagination, and `kind` / `user` / `limit` / `offset` query params as `GET /admin/trace`, but every row is **always pinned to this nest server-side** — there is no `nest` param, and one supplied in the query is ignored, so a caller can never read another nest's activity through this endpoint.

Authorization mirrors the grants / steward-roster rule (`canManageStewards`): the nest owner, an `admin` collaborator, the license admin, or an `access.yaml` `super_admin` (open mode: always allowed). Read/write collaborators get `403`; callers with no access to the nest get `404`.

Surfaced in the UI from the nest view's overflow menu → **Activity trace** (owner/nest-admin only), which renders `ActivityTracePage` in nest-scoped mode (nest column hidden).

### GET `/admin/update-status` (server admin)
Whether a newer release is on npm, and the command that updates this install: `{ "enabled", "current", "latest", "update_available", "checked_at", "install": "npm" | "container", "command" }`. The server reads `registry.npmjs.org` at startup and every 12 hours (`UPDATE_CHECK=false` turns it off); `latest` is `null` until a check succeeds, so an offline server simply reports no update. The server never updates itself. Server admin only — `403` otherwise. The UI shows it as a badge next to the footer version.

### GET `/admin/status` (server admin)
Health and network report behind **Settings → Network & status**. Server admin only (license admin or superadmin; anyone in open mode) — `401` without credentials, `403` otherwise. Never returns a secret: connection strings lose their userinfo, webhooks and SMTP are reported as host and port only.

```json
{
  "generatedAt": "2026-10-08T09:12:00.000Z",
  "version": "1.28.0",
  "build": null,
  "listenPort": 3838,
  "checks": [
    { "id": "db", "group": "data", "label": "Database", "state": "green", "detail": "SQLite at /data/community.db — answered in 1 ms" },
    { "id": "base-url", "group": "network", "label": "Public address", "state": "amber", "detail": "Not set — …", "fix": "Set the public base URL in Settings → Basic …" }
  ],
  "address": { "effectiveBaseUrl": "https://nest.example.com", "pinned": true, "requestOrigin": "https://nest.example.com", "forwarded": { "proto": "https", "host": null, "for": "present" }, "privateHost": false },
  "egress": [ { "id": "promptowl", "purpose": "License checks, PromptOwl sign-in, team import", "host": "app.promptowl.ai", "port": 443, "protocol": "https", "configuredBy": "PROMPTOWL_API_URL", "required": true } ]
}
```

`state` is `green`, `amber`, `red` or `off` (feature not in use); every `amber`/`red` check carries a `fix`. Check ids: `db`, `migrations`, `db-size` (SQLite), `disk`, `storage`, `license`, `base-url`, `email`, `oidc`, `scheduler`, `version`. `build` is `GIT_SHA` / `BUILD_SHA` from the environment when set. `egress` lists every host the current configuration calls — the firewall/proxy allowlist.

### POST `/admin/status/egress`, `/admin/status/inbound`, `/admin/status/oidc-discovery` (server admin)
Active probes. They take **no input**: targets come from server configuration only, so a request can't aim them anywhere. 5-second timeouts, redirects never followed, at most 10 probe calls per admin per minute (`429` beyond).

- **egress** — dials each `egress` target: DNS → TCP → TLS (certificate must verify) → one `GET /` on the origin (any HTTP status counts as reachable; webhook paths are never requested). SMTP is checked with the transport's own verify; Postgres stops at TCP. With `HTTPS_PROXY` set, HTTPS targets are fetched through the proxy instead (one `http` stage). Returns `{ ranAt, proxy, results: [{ id, host, port, ok, stages: [{ stage, ok, ms, detail }], hint? }], clockSkewSeconds }`; `clockSkewSeconds` comes from PromptOwl's `Date` header.
- **inbound** — resolves the saved `PUBLIC_BASE_URL` and fetches its `/health` with certificate verification, checking the answer is this server and version. Returns `{ ranAt, url, ok, stages, privateAddresses, note, hint? }`. Runs **from this server**, so it can't prove the internet can reach it.
- **oidc-discovery** — fetches `<OIDC_ISSUER>/.well-known/openid-configuration` and checks the document names the same issuer. Returns `{ ranAt, issuer, ok, ms, detail, endpointHosts, hint? }`.

---

## Permission middleware quick-ref

For any `/nests/:nestId/...` request, the middleware computes:
- `permission` = effective nest perm: `owner | admin | write | read | none`.
- Required level by path:
  - `/collaborators`, `/visibility` → `admin`
  - `/reader-mode` → `admin` at the middleware, then the handler hard-gates on `isServerAdminUserId` (superadmin only)
  - `/branding` → `admin` at the middleware (owner, admin collaborator, or server admin), re-checked in the handler; `hide_powered_by: true` additionally requires the server admin
  - Stewardship action paths (`/approve`, `/reject`, `/submit-review`, `/cancel-review`) → `read` (handler enforces fine-grained steward gating)
  - Other non-GET → `write`
  - GET → `read`

Returns 403 `Insufficient permissions` if not met. Open-mode (`AUTH_MODE=open`) treats everyone as `owner`.

License gate: any non-GET request OR any governance path requires a valid PromptOwl license (`/license/install`), unless the server is within the Free tier (10 or fewer seats, counted by role: nest owners, admins, reviewers, editors and server admins; readers and private-nest access never count toward this gate). Otherwise 503, and the admin-facing `reason` says the server has more than 10 users and no valid license. **Who hears why:** a server admin (open mode, license owner, superadmin), or the key's owner after it lapsed, gets `{ "error": "License required", "reason": "...", "setup_url": "/setup", "trial", "expires_at", "days_left", "license_reason", "grace_ends_at", "contact": { "url", "email" } }` (or `"Server suspended by PromptOwl"` with `reason`, `contact`, `contact_url`). Everyone else gets only `{ "error": "This workspace is read-only right now. Your administrator has been notified.", "read_only": true }`, with no licensing vocabulary. The server-level `/mcp` write tools and run writes follow the same rule.

---

## License

The server validates its key with PromptOwl (`POST {PROMPTOWL_API_URL}/api/license/validate`) at startup and every 60s. Each check sends the key plus `stats: { users, nests }` (the head-count the license is billed on) and `server: { version, public_url }`. It is part of validation, so it is sent even with `TELEMETRY_ENABLED=false`, and it never includes content.

- **Seats are reported, never enforced.** Over the licensed seats, new people still join. The admin sees a private notice, and PromptOwl follows up.
- **Expiry has a 14-day grace period on PromptOwl's side.** While `reason` is `expired_grace` the server works normally until `grace_ends_at`.
- **A lapse makes the server read-only, with no lock-out.** When PromptOwl rejects the key 3 checks in a row (about 3 min) or a suspension is confirmed (two suspended answers within an hour — the next 60s check, so about a minute), writes return 503 as above. Reads keep working. Sessions and the installed key are kept, so a renewal or reactivation restores the server on the next check with nothing to reinstall.

### GET `/license/status` (public)
`{ valid, tier, org, owner_email, suspended, suspended_reason, limits, setup_required, ai_paused }`. `setup_required` is true only for a server that has never been licensed; the UI shows the activation screen then. A lapsed license is not a setup case. `ai_paused` is true while the license owner's PromptOwl credits are spent. Carries no lapse reason, dates, head-count, balance or contact.

### GET `/admin/license` (server admin, or the key's owner)
`{ plan, valid, tier, org, owner_email, suspended, suspended_reason, trial, expires_at, days_left, reason, grace_ends_at, contact: { url, email }, seats: { licensed, used, over_limit, at_limit }, max_account_owners, pending_rejections, offline_since, last_checked_at, manage_url, upgrade_url, credits, is_owner, auto_top_up_url }`. `offline_since` is the last successful license check, set only once PromptOwl has been unreachable for over 24 hours (the server is read-only until it answers); null otherwise. `plan` is `free`, `trial`, `self_hosted` or `enterprise`. `seats` counts everyone who writes or approves (nest owners, admins, reviewers, editors, server admins) and everyone with access to a private or `org` nest; each person counts once. Readers of public nests, agents and access keys are free. A `licensed` or `max_account_owners` of null means no limit. `manage_url` is PromptOwl's page for this key (`?key=` carries its last 4 characters only), or null without a key. `upgrade_url` is the Self-Hosted checkout for this key on a Free or trial plan (`/community-license?plan=self-hosted&key=<last 4>`), else null. `credits` is the license owner's PromptOwl balance as PromptOwl last reported it, or null without a gateway: `{ state: "ok" | "low" | "out", balance, top_up_url, manage_billing_url, auto_top_up: { enabled, threshold, amount_usd, monthly_cap_usd, failed }, fix_payment_url? }` (`balance` and `threshold` in credits). `is_owner` is true for the key's owner (in OPEN mode, for everyone). PromptOwl opens its billing links for whoever is signed in there, so only the owner gets them: for any other server admin, `manage_url`, `upgrade_url` and `auto_top_up_url` are null, and `credits` has no `top_up_url`, `manage_billing_url` or `fix_payment_url`. `pending_rejections` counts rejections not yet acted on (3 make the server read-only). Drives Settings → License and the admin license banner.

### POST `/license/install`
`{ key }`. Public while the server has never been licensed. Once it has a license owner, only a server admin or that owner may replace the key (401/403 otherwise). A rejected key returns 400 with an operator-facing `error` plus the same term fields.

---

## Error shapes

| Status | When |
|---|---|
| 400 | Validation error (`{ "error": "..." }`) |
| 401 | Auth required |
| 403 | Permission denied (`Insufficient permissions`, governance steward mismatch) |
| 404 | Nest / node / steward not found, or caller has no permission |
| 402 | Out of credits: a call that runs a model on PromptOwl's gateway, and the license owner's credits are spent. `{ "error", "code": "out_of_credits", "top_up_url"?, "auto_top_up_url"? }`. The key's owner gets the admin text, `top_up_url` and `auto_top_up_url`. A server admin who is not the owner gets the admin text plus "Only the license owner, <email>, can top up." and no URL. Anyone else gets one neutral line and no URL. Never latched: the next call tries again. MCP tools return the tool error code `OUT_OF_CREDITS` with the same text |
| 402 | Plan limit: a role grant would pass the plan's cap. `{ "error", "code": "plan_limit", "limit": "users" \| "account_owners", "max" }` (`users` is the seat limit). Only raises are checked; demotions and viewers always go through. `error` tells the license owner to upgrade, gives another server admin the owner's email, and tells anyone else to ask their admin |
| 409 | Conflict (e.g., key already exists, version conflict) |
| 409 | Billing confirmation: a grant gives someone a seat (editor, reviewer, admin or owner) and wasn't confirmed. `{ "error", "code": "billing_confirm", "changes": [{ "email", "from", "to" }] }`, classes `viewer` / `user` (a seat). `email` is the address the caller named, or one the caller can already see on this nest, team or request (a collaborator row, a team roster, the requester); a grant that names only a `user_id` gets `email: null`, so a user id never turns into an address (PO-1816); `from` is this grant's own starting level (`viewer` for a new grant, the current level on this nest, grant, team or steward row for a role change), never the person's seat elsewhere; there is no user id. Resend with `X-Confirm-Billing: true` |
| 429 | Rate limit |
| 503 | License missing |

**Billing confirmation.** Every role-raising route (collaborators, stewards, grants, teams and team sharing, access-request approval, superadmins) answers `409 billing_confirm` for a grant of a billed role sent without `X-Confirm-Billing: true`. The prompt is decided by the grant, not the person: it is asked whether or not the person already holds that seat elsewhere on the server, and the answer is the same whether or not the address has an account, so one organization on a shared server learns nothing about another's people (PO-1637). Billing itself stays per person: a confirmed grant to someone who already holds the seat costs nothing. The `402` plan-limit check runs after the confirm, on confirmed requests. Demotions, viewer access on a public nest and creating your own nest never need it. On a `private` or `org` nest any role is a user seat, so any new access there asks. `PATCH /nests/:nestId/visibility` from `public` to `private`, or to `org`, asks for the people whose seat rises and is refused `402` past the plan, with no change. For `org`, people outside the nest are one entry `{ "email": null, "everyone": true }`: the answer never names them. On MCP, the tools that can raise a bill (`context_share_nest`, `context_grant`, `context_assign_steward`, `context_resolve_access_request`, `context_nest_teams`, `context_set_visibility`, `context_channel_members`) take an optional `confirm_billing` boolean, and no other tool lists it: an unconfirmed raise returns a `BILLING_CONFIRMATION_REQUIRED` tool error with the same `changes`, and the agent calls again with `confirm_billing: true` once the user agrees. A confirmed raise past the plan returns a `PLAN_LIMIT` tool error with `limit` and `max`, as REST returns `402 plan_limit`. See `LICENSING.md`.

---

## Quick test sequence (Postman)

1. `POST /auth/login` → grab session cookie OR `POST /auth/keys` → copy `api_key`.
2. `POST /nests` → grab `nestId`.
3. `PATCH /nests/:nestId/settings` → `{ "stewardship_enabled": true }`.
4. `POST /nests/:nestId/nodes` → grab `node.id`.
5. `POST /nests/:nestId/stewards` → `{ scope:"document", email:"rev@x.com", role:"reviewer", nodePattern:"<node.id>" }`.
6. As `rev@x.com` → `POST /auth/register` (claims placeholder) → cookie stored.
7. `GET /nests` as reviewer → nest visible (proves auto-collab worked).
8. `GET /nests/:nestId/nodes` as reviewer → only the assigned doc visible (proves stewardship filter).
9. As original user → `POST /nests/:nestId/nodes/:nodeId/submit-review`.
10. As reviewer → `POST /nests/:nestId/nodes/:nodeId/approve` → 200.
11. `GET /nests/:nestId/nodes/:nodeId/versions` → confirm `resolvedBy` populated on the approved version.
