# Licensing, plans and models

This guide is for the person installing and running a ContextNest Community server. It covers:

- which plan your server is on and what that plan includes;
- who counts as a seat;
- what happens when you reach a limit;
- how models and credits work;
- how the server keeps its license up to date.

Setting the key up for the first time is covered in [README.md → License setup](README.md#license-setup). Every endpoint mentioned here is listed in [API.md → License](API.md#license).

---

## The short version

- Every server runs on a **PromptOwl Community License key** (`pk_...`). The key decides the **plan**. A server with no key behaves like **Free**: it accepts writes while it has 10 or fewer users, and goes read-only past that until a key is installed.
- **$10 a seat for everyone with access to your private nests. AI agents and public nests are free.** Anyone with access to a private nest is a **user**; on a public nest, readers are not counted and writers are editors.
- The plan sets how many **users**, **editors** and **Account Owners** the server may have.
- Each person is counted **once**, at their **highest role on any nest**.
- When a change would take the server past its plan, that change is refused. **Nothing you already have is ever taken away.**
- **AI models** (Hootie, agents, workflow runs) run on **PromptOwl credits**: one credit balance that belongs to the license owner. When it runs out, AI pauses until the owner tops up; everything else keeps working. BYOK (your own model key) is Enterprise only.
- The server re-checks its license with PromptOwl **every minute**. A plan change made at PromptOwl reaches the server on its own, with no restart.

---

## Plans

| | **Free** | **Self-Hosted** | **Enterprise** |
|---|---|---|---|
| Price | $0, no card | $10 a seat, bought on PromptOwl | Talk to us |
| **Users** (everyone with access to a private nest, nest owners, admins, reviewers, Account Owners) | 10 | The number you bought (30 by default) | Unlimited |
| **Account Owners** (license owner + server admins) | 1 | Unlimited | Unlimited |
| **Editors** (write access on a public nest) | None | Billed per person | Unlimited |
| **Readers of public nests** | Not counted | Not counted | Not counted |
| **Model credits** | The license owner's PromptOwl credit balance | Same | Same |
| **Your own model key** (BYOK) | No | No | Yes |
| **Sign-in** with email or Google | Yes | Yes | Yes |
| **Enterprise single sign-on** (Entra ID, Okta, any OIDC provider; licence feature `sso`) | No | No | Yes |
| **Custom assistant name and branding** (licence feature `hootie_branding`) | No | No | Yes |
| Storage | Your own servers, no limit | Same | Same |

Enterprise features (`byok`, `sso`, `hootie_branding`) are **on by default** with an Enterprise key: nothing to enable on the server or in the license console. PromptOwl can still grant one to, or remove one from, a single license. A server picks up a change on its next license check (about a minute).

A server that already signs in through an enterprise provider keeps working without `sso`; only switching providers or turning SSO back on needs Enterprise.

A **trial** key behaves like Self-Hosted until it ends, but nobody is billed during the trial.

### Getting a key and changing plan

1. Sign in at <https://app.promptowl.ai>, open **Overview → Community License**, and create a key. A new key is **Free**. It never expires and never asks for a card.
2. To buy Self-Hosted, use **Upgrade to Self-Hosted** in your server's **Settings → License** (on a paid server the same button reads **Manage billing**). It opens PromptOwl's page for your key (`<PROMPTOWL_API_URL>/community-license?plan=self-hosted&key=<last 4 of the key>`), where you buy seats yourself. For Enterprise, talk to PromptOwl.
3. **The upgrade happens in place.** You keep the same key. PromptOwl changes the plan on its side, and your server picks it up within a minute. There is nothing to reinstall.

### When a trial or paid plan ends

- **Trial ends:** the key carries on as a **Free** key. The server keeps working within the Free limits.
- **Paid plan ends:** the server gets a **14-day grace period**, and Settings → License shows the date it ends. If the plan isn't renewed by then, the server becomes **read-only** (see [When the license stops being valid](#when-the-license-stops-being-valid)).
- **Small servers fall back to Free.** If the license ends, is revoked, or can't be validated, a server with **10 or fewer users** keeps writing as Free. Read-only applies past 10 users. Only a suspension by PromptOwl blocks writes at any size.

---

## Who counts as a seat

$10 a seat for everyone with access to your private nests. AI agents and public nests are free.

A **private nest** is any nest whose visibility is not public (**private** or **organization**). Each person is counted **once**, at the highest role they hold on **any** nest or on the server:

| Counts as | Roles |
|---|---|
| **User** | Any access to a **private nest** (read or write collaborator, a document or folder grant, a steward of any role, a member of a team shared onto it); owns a nest, nest admin, steward **reviewer** or **admin**, server admin (superadmin), license owner |
| **Editor** (subscriber) | On a **public nest**: collaborator with **write**, steward **editor**, a **write** grant |
| **Not counted** | Read access on a **public nest**, or no role at all |

On **Self-Hosted**, editors have no limit, but each one is counted and billed per person. PromptOwl bills from the counts your server sends on each [license check](#what-each-check-sends).

Some examples:

- Someone who reviews on three nests is **one** user.
- Someone who edits on one nest and reviews on another is **one user**, since reviewer is higher.
- A team role counts only once the team is **shared onto a nest**. Until then it reaches no nest, so it costs nothing.
- When you write a document, the server makes you its reviewer automatically. That row does **not** take a seat. A reviewer role that someone else gives you does.
- Someone who reads two private nests is **one** user.
- **AI agents** and **access keys** (headless, API-only identities) never take a seat.
- **Signing up never takes a seat.** Neither does reading a public nest, signed in or not.

To see the live counts, open **Settings → License**. The **Users** and **Editors** rows show *used of allowed*, and the info icon next to each explains what is counted.

---

## Reaching a limit

Limits are checked **when a role is raised**, never at sign-up. These actions are checked:

- making someone a nest owner (creating a nest), nest admin, steward reviewer or steward admin;
- giving someone **any** access to a private nest (read or write collaborator, document or folder grant, any steward role);
- making someone an editor on a public nest (write collaborator, steward editor, write grant);
- adding someone to a team that is shared onto a nest, or sharing a team onto a nest;
- making a **public nest private** (or organization-wide): everyone with access there becomes a user;
- adding a server admin (superadmin). This uses both the **Account Owner** limit and the **user** limit, because a server admin is also a user.

If the change would go past the plan, it is refused and the person sees why:

- **A server admin** reads that the plan is full, with a pointer to **Settings → License** to upgrade.
- **Anyone else** reads that the plan is full and that they should ask their server admin.

Apps and scripts receive `402` with `{ "code": "plan_limit", "limit": "users" | "subscribers" | "account_owners", "max": <n> }`. For a server admin the body also carries `upgrade_url`, the Buy Self-Hosted page, and the app offers **Buy seats**. Nobody else gets the link. MCP agents get a `PLAN_LIMIT` tool error.

**Never refused:**

- signing up, and inviting people;
- giving read access on a **public** nest;
- **lowering** someone's role. This frees their seat right away.
- anything a server already has. A server that is over its plan (for example, after moving to a smaller plan) keeps every person and role it has. Only *new* raises are refused until the count is back under the limit.

> The check is best-effort. If two people grant the very last seat at the same moment, both may go through. Nothing breaks; the server is simply one over, and the next raise is refused.

---

## Confirming a price increase

A change that gives someone a priced role asks first, even when the plan has room (and on unlimited plans). Making someone an **Editor** or a **User**, including giving them read access to a private nest, opens a confirmation that names each person with the role this change starts from and the new one. Nothing is saved until you choose **Confirm**. Cancel leaves everything as it was.

Making a public nest private (or organization-wide) asks the same way: one change per person with access there (`viewer` → `user`, or `subscriber` → `user`), and the confirmation says how many seats it adds. Past the plan it is refused and the nest stays public. Making a nest public, or moving between private and organization, never asks.

The confirmation is about this change, not about the person: it asks even when the person already holds that role somewhere else on the server, and it looks the same whether or not they have an account yet. A server can host several organizations, and a prompt that changed with someone's role elsewhere would tell one organization about another's people. Billing does not change: each person is billed once, at their highest role, so confirming a role someone already pays for costs nothing.

This covers every action listed under [Reaching a limit](#reaching-a-limit) except **creating your own nest**, which only checks the plan limit. Giving read access on a public nest and lowering a role never ask. The plan limit is checked once you confirm, so a change the plan can't fit is refused after the confirmation.

Apps and scripts receive `409` with `{ "code": "billing_confirm", "changes": [{ "email", "from", "to" }] }`, where `from` / `to` are `viewer`, `subscriber` (Editor) or `user`, and `from` is where this grant starts (`viewer` for a new one). Send the same request again with the header `X-Confirm-Billing: true` to confirm. MCP agents get a `BILLING_CONFIRMATION_REQUIRED` tool error naming the people, and confirm by calling the tool again with `confirm_billing: true` once the user has agreed. The header and the flag are a safeguard against raising someone's price by accident, not proof that a person agreed: the server can't tell whether an app or agent asked before setting them.

---

## AI models and credits

Hootie (the in-nest assistant) and workflow agent runs need an AI model. The server picks the credential like this:

```
Does the license include "byok" (Enterprise)?
├── yes → does the nest have its own model key?
│         ├── yes → use the nest's key (and the nest's base URL, if it set one)
│         └── no  → has the server set its own model gateway (URL + key)?
│                   ├── yes → use it, for every model (Hootie and agent runs)
│                   └── no  → Hootie: is there an own key for the model's provider?
│                             ├── yes → use that key (kept in PromptOwl's model gateway)
│                             └── no  → use PromptOwl credits (agent runs always do)
└── no  → use PromptOwl credits (any own key is kept but ignored)
```

**Distill is different.** It never uses PromptOwl credits, on any plan. It uses the nest's own model key, then the server's model gateway (Settings → Hootie → Model gateway). With neither, it gives a prompt for your own agent, and a private repository cannot be distilled. On the PromptOwl-hosted server (`DISTILL_SERVER_KEY_ONLY=true`), it uses only the server's model gateway.

### PromptOwl credits (every plan)

- With the license, PromptOwl gives your server its own **model gateway key**. The server stores it **encrypted** and never shows it in any API response. If the license stops being valid, the key is dropped.
- Every call made with that key draws on **the license owner's PromptOwl credit balance**: one balance, the same one the owner uses on PromptOwl. Each license check reports it (`credits: { balance, low, empty, top_up_url }`), and the server keeps the last answer with the license.
- **Running low:** the license owner and server admins see a banner with **Top up**. Nobody else sees anything.
- **Used up:** AI calls on PromptOwl credits (Hootie, agents, MCP tools that ask a model, watchers) are refused before they are made, and nothing else changes: reading, writing and search keep working. The license owner and server admins read *"This server has used all its PromptOwl credits. Top up to keep using AI. Nothing else is wrong."* with **Top up** and **Turn on auto top-up**; everyone else reads *"AI is paused on this server until your admin adds credits. They've been told."* Apps and scripts receive `402` with `{ "code": "out_of_credits", "error", "top_up_url" }` (`top_up_url` for admins only); MCP tools return an `out_of_credits` tool error. The same answer comes if PromptOwl's gateway reports the budget spent in the middle of a call. A workflow run on the runner stops at its next model call, which the gateway refuses.
- **After a top-up**, AI works again on the next license check (about a minute). No restart, no new key.
- Own keys never touch the balance: a nest's key, the server's own model gateway and own provider keys keep working when it is empty.
- You don't need to set any key or URL yourself. A PromptOwl that does not report a balance gates nothing.

### Your own key (BYOK is Enterprise only)

- Add your keys for Anthropic, OpenAI, Google Gemini, xAI Grok or Groq in **Settings → Hootie → Model keys**. PromptOwl checks each key and keeps it in its model gateway; this server only shows the last 4 characters. A single nest can also have its own Anthropic key for agent runs, in its env settings.
- Your own key is used for its provider. Calls with no own key still use PromptOwl credits.
- Or run every call through **your own model gateway** (LiteLLM in front of Bedrock, Azure, Ollama or any provider): set its URL and key in **Settings → Hootie → Model gateway** (`ANTHROPIC_BASE_URL` + `ANTHROPIC_API_KEY`). Hootie and agent runs then never use PromptOwl's gateway, so prompts and nest content stay on your network. The key is checked against your gateway when you save and stays on this server.
- A nest's key and base URL always come **as a pair**. If a nest sets only a base URL, no key is sent there.
- On other plans the Model keys card is hidden, and the server refuses to save a provider key (`403`). The Model gateway card shows on every plan, but only the distill uses it there. A nest can also hold its own Anthropic key on every plan; only the distill uses it there.

### Choosing the model

**Settings → Hootie → Model** lists the models available, grouped by provider and searchable; a provider you have your own key for is marked "your key". Pick by plain name, for example `claude-sonnet-5`. On PromptOwl credits, the server adds PromptOwl's internal prefix when it calls. With nothing picked, Hootie uses `claude-sonnet-5`, an efficient model, so credits go further; pick another model to change it.

---

## How the license stays up to date

### The check

- **At startup**, the server always asks PromptOwl fresh, so a restart can't hide a change.
- **Every 60 seconds** afterwards it checks again in the background. User requests never wait on PromptOwl.
- **If PromptOwl can't be reached**, the server keeps working on its last good answer, including the plan, limits and model key, for **24 hours** after the last successful check. It is saved in the database, so a restart doesn't lose it or reset the 24 hours. After that the server goes **read-only** until PromptOwl answers again (see below).

### What each check sends

Each check tells PromptOwl:

- the key;
- the number of billed users and editors;
- the number of nests;
- the server version;
- `PUBLIC_BASE_URL`, if set.

It **never** sends document content or names of people. This happens whether or not `TELEMETRY_ENABLED` is on, because it is part of licensing, not analytics. The counts are what PromptOwl's license page shows for your key.

### When the license stops being valid

| What happens | When the server reacts |
|---|---|
| PromptOwl rejects the key (ended past grace, deactivated) | After **3 rejections in a row**, about 3 minutes. One bad answer is never enough. |
| PromptOwl **suspends** the key | After **2 suspended answers within an hour**, so about 1 minute |
| PromptOwl can't be reached | **24 hours** after the last successful check. Every server goes read-only, whatever its size. |
| PromptOwl answers "valid" again | On the next check. Nothing to reinstall. |

When the license stops being valid, a server with more than 10 users goes **read-only** (10 or fewer keep writing as Free). A suspension or the 24-hour offline limit makes any server read-only:

- **Reading keeps working:** browsing nests, search, documents and MCP reads.
- **Writing is refused** (`503`): documents, and nest create, rename and delete.
- **Nobody is signed out**, and the installed key stays in place. When the license is valid again, writing comes back on the next check.
- **Who is told what:**
  - The license owner and server admins see the reason (ended, suspended, the grace date, or when PromptOwl was last reached) and who to contact.
  - Everyone else sees one neutral line: *"This workspace is read-only right now. Your administrator has been notified."*

---

## Where to look

| You want to… | Go to |
|---|---|
| See the plan, the counts and the limits | **Settings → License** |
| Buy Self-Hosted seats or manage billing | **Settings → License → Upgrade to Self-Hosted** (Free) or **Manage billing**, or app.promptowl.ai → Community License |
| Top up PromptOwl credits | **Top up** on the credits banner (license owner and server admins) |
| Pick the Hootie model | **Settings → Hootie** |
| Set your own model key (Enterprise) | **Settings → Hootie → Model keys**, or a nest's env settings |
| Turn on Google sign-in (every plan) or Entra / Okta SSO (Enterprise) | **Settings → Features → Single sign-on**, then the **Single sign-on** tab |
| Read the same data from a script | `GET /admin/license` (server admin), `GET /license/status` (public, no counts) |

## Questions

**We hit the user limit. Can existing people still work?** Yes. Only new seats are refused. Everyone keeps their current access, and readers can still be added to public nests.

**Why does a reader on our private nest take a seat?** $10 a seat for everyone with access to your private nests. AI agents and public nests are free. Unlicensed servers are the one exception: the 10-person Free fallback for a server with no valid key still counts only owners, admins and reviewers, so nobody's server went read-only when this rule arrived.

**We ran out of credits. Is anything else affected?** No. Only AI on PromptOwl credits pauses. Top up, and it comes back on the next license check.

**We moved to a smaller plan and are now over it. What happens?** Nothing is removed. New raises are refused until enough roles are lowered to bring the count under the limit.

**PromptOwl is down. Does our server stop?** No. It keeps running on the last answer it saved, models included, for 24 hours after the last successful check. After that it stays up read-only: reading works, nobody is signed out, and writing comes back on the next successful check.

**Does turning off telemetry stop the license check?** No. The license check is separate from analytics, and it sends only the counts listed above.

**We're on Free. Why can't I add a second server admin?** Free includes one Account Owner, and the license owner already fills it. Upgrade to add more.
