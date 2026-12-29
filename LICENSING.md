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
- The plan sets how many **seats** and **Account Owners** the server may have. A seat is anyone who writes or approves (nest owners, admins, reviewers and **editors**), and everyone with access to a private nest. **Readers of public nests, agents and access keys are always free.**
- Each person is counted **once**, at their **highest role on any nest**.
- When a change would take the server past its plan, that change is refused. **Nothing you already have is ever taken away.**
- **AI models** (Hootie, workflow agents) run on **PromptOwl credits** by default. The credits are one balance on the license owner's PromptOwl account, bought as needed. Enterprise servers may use their own model key instead.
- **Self-Hosted is bought online**, with no call: $10 a seat a month, 30 seats or more.
- The server re-checks its license with PromptOwl **every minute**. A plan change made at PromptOwl reaches the server on its own, with no restart.

---

## Plans

| | **Free** | **Self-Hosted** | **Enterprise** |
|---|---|---|---|
| Price | $0, no card | $10 a seat a month, 30 seats or more ([buy online](#getting-a-key-and-changing-plan)) | Talk to us |
| **Seats** (nest owners, admins, reviewers, editors, Account Owners, everyone with access to a private nest) | 10 | The number of seats you bought | Unlimited |
| **Account Owners** (license owner + server admins) | 1 | Unlimited | Unlimited |
| **Readers of public nests** | Unlimited, free | Unlimited, free | Unlimited, free |
| **PromptOwl credits** (free ones once for each account every 30 days) | 10,000 free, then buy from $10 | 150,000 free, then buy from $10 | 150,000 free, then buy from $10, or your own model key |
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
2. To buy Self-Hosted, click **Buy Self-Hosted** on that same page, or **Upgrade to Self-Hosted** in your server's **Settings → License**. Choose the number of seats (30 or more) and pay with a card. With no key yet, the page asks you to create one first.
3. **The upgrade happens in place.** You keep the same key. Your server shows Self-Hosted within a minute. There is nothing to reinstall.
4. To change the number of seats, change the card, see invoices or cancel, click **Manage billing** on the same page. A cancelled plan stays active until the end of the paid month, then the [14-day grace period](#when-a-trial-or-paid-plan-ends) starts.
5. For Enterprise, click **Talk to us**.

### When a trial or paid plan ends

- **Trial ends:** the key carries on as a **Free** key. The server keeps working within the Free limits.
- **Paid plan ends:** the server gets a **14-day grace period**, and Settings → License shows the date it ends. If the plan isn't renewed by then, the server becomes **read-only** (see [When the license stops being valid](#when-the-license-stops-being-valid)).
- **Small servers fall back to Free.** If the license ends or is revoked, a server keeps writing as Free while it has **10 or fewer** nest owners, admins, reviewers, editors and server admins. People who only read a private nest are not counted for this fallback (PO-1868 EX-7). Past 10, the server is read-only. A suspension by PromptOwl, or 24 hours with no successful check, blocks writes at any size.
- **A valid key over its plan keeps writing.** This includes a Free key installed after a paid plan ends. The server keeps every person and role it has, and only new raises are refused (see [Reaching a limit](#reaching-a-limit)). PromptOwl sees the counts on each license check.

---

## Who counts as a seat

Each person is counted **once**, at the highest role they hold on **any** nest or on the server:

| Counts as | Roles |
|---|---|
| **Seat** | Owns a nest, nest admin, steward **reviewer**, **editor** or **admin**, nest collaborator with **write**, a **write** grant, server admin (superadmin), license owner, **any role on a private or organization nest** |
| **Viewer** (free) | On a **public** nest: read-only access. Or no role at all |

Editors take a seat like everyone else who writes or approves (po-1807). There is no separate editor count.

**Private and organization nests.** Everyone with access to a nest at `private` or `org` visibility takes a user seat, whatever their role: a reader, a document grant, a steward, or a member of a team shared onto the nest. A nest at `org` is readable by every account on the server, so while one nest is at `org`, every account takes a seat. Hootie's own system nest does not count this way. The nest of a channel or a direct message adds no seat inside a private or organization nest, because its members hold one there already. Inside a **public** nest, its members do take a seat, and the server asks first.

Some examples:

- Someone who can read one private nest is **one** seat.
- Someone who reviews on three nests is **one** seat.
- Someone who edits on one nest and reviews on another is **one** seat.
- A team role counts only once the team is **shared onto a nest**. Until then it reaches no nest, so it costs nothing.
- When you write a document, the server makes you its reviewer automatically. That row does **not** take a seat. A reviewer role that someone else gives you does.
- **Access keys, named systems and key agents** are API identities. They never take a seat. Only a nest owner, nest admin or server admin can make an access key or a named system. A person with write access can hire a key agent, and a person can make an API key that acts as themselves.
- **Do not share one key among people to avoid seats.** The license terms do not allow it. Each person who reads a private or organization nest needs their own seat.
- **Signing up never takes a seat**, except while a nest is at `org` visibility: then every account, a new one too, can read that nest and takes a seat. A new account is a viewer until someone gives it a role.

To see the live counts, open **Settings → License**. The **Seats** row shows *used of allowed*, and the info icon next to it explains what is counted.

---

## Reaching a limit

Limits are checked **when a role is raised**, never at sign-up. These actions are checked:

- making someone a nest owner (creating a nest), nest admin, steward reviewer or steward admin;
- making someone an editor (write collaborator, steward editor, write grant);
- giving someone any access to a private or organization nest (a collaborator, a grant, a steward, or a team shared onto it);
- making a public nest private, or making any nest organization-wide. The people whose seat rises are counted. Past the plan, the nest keeps its visibility;
- adding someone to a team that is shared onto a nest, or sharing a team onto a nest;
- adding a server admin (superadmin). This uses both the **Account Owner** limit and the **user** limit, because a server admin is also a user.

If the change would go past the plan, it is refused and the person sees why:

- **A server admin** reads that the plan is full, with a pointer to **Settings → License** to upgrade. On Free or a trial, the message has a **Buy seats** button that opens the Self-Hosted checkout for this key.
- **Anyone else** reads that the plan is full and that they should ask their server admin.

Apps and scripts receive `402` with `{ "code": "plan_limit", "limit": "users" | "account_owners", "max": <n> }`. `users` is the seat limit.

**Never refused:**

- signing up, and inviting a new person as a viewer on a public nest. An invite makes an account, so while a nest is at `org` visibility the new person takes a seat, with no question and no plan check;
- giving anyone **viewer** access to a **public** nest;
- **lowering** someone's role. This frees their seat right away, unless they still have access to a private or organization nest.
- anything a server already has. A server that is over its plan (for example, after moving to a smaller plan) keeps every person and role it has. Only *new* raises are refused until the count is back under the limit.

> Grants that raise a seat are checked one at a time, so two grants of the very last seat at the same moment give it to one person only. The other grant is refused. On a deployment with more than one server process on the same database, this lock does not reach across processes. Work that runs after its request ends is not locked either. An example is a Slack direct message that makes a personal nest after Slack gets its answer.

---

## Confirming a price increase

A change that gives someone a priced role asks first, even when the plan has room (and on unlimited plans). Giving someone a **seat** (editor, reviewer, admin or owner) opens a confirmation that names each person with the role this change starts from and the new one. Nothing is saved until you choose **Confirm**. Cancel leaves everything as it was.

The confirmation is about this change, not about the person: it asks even when the person already holds that role somewhere else on the server, and it looks the same whether or not they have an account yet. A server can host several organizations, and a prompt that changed with someone's role elsewhere would tell one organization about another's people. Billing does not change: each person is billed once, at their highest role, so confirming a role someone already pays for costs nothing.

This covers every action listed under [Reaching a limit](#reaching-a-limit) except **creating your own nest**, which only checks the plan limit. Giving viewer access on a public nest and lowering a role never ask. The plan limit is checked once you confirm, so a change the plan can't fit is refused after the confirmation.

Apps and scripts receive `409` with `{ "code": "billing_confirm", "changes": [{ "email", "from", "to" }] }`, where `from` / `to` are `viewer` or `user` (a seat), and `from` is where this grant starts (`viewer` for a new one). Send the same request again with the header `X-Confirm-Billing: true` to confirm. MCP agents get a `BILLING_CONFIRMATION_REQUIRED` tool error naming the people, and confirm by calling the tool again with `confirm_billing: true` once the user has agreed. When the plan has no seat left, MCP agents get a `PLAN_LIMIT` tool error with `limit` and `max`, the same refusal as the `402`. The header and the flag are a safeguard against raising someone's price by accident, not proof that a person agreed: the server can't tell whether an app or agent asked before setting them.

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
- Every call made with that key draws on **one balance**: the credits on the license owner's PromptOwl account. The owner's PromptOwl app and every server on their keys share it. Each 30 days, the plan adds free credits to that balance once for the account, not for each key: 10,000 credits on Free, and 150,000 on Trial, Self-Hosted and Enterprise, whatever the seat count. Buy credits at <https://app.promptowl.ai/credits> in packs or any amount from $10.
- **When the balance is empty, AI pauses and nothing else does.** Reading, search and writing keep working. The license owner who asks Hootie sees "This server has used all its PromptOwl credits" with a **Top up** button. Another server admin sees the same message and the owner's email, with no button: PromptOwl tops up the account that is signed in there, so only the owner can top up. Everyone else sees one neutral line. MCP tools that call a model return `OUT_OF_CREDITS`, and REST calls that run a model return `402` with `code: "out_of_credits"`. The first call after a top-up works again; there is nothing to reset.
- **Warnings.** The license owner gets an email and a banner on the server at 80 % used and when the balance is empty.
- **Auto top-up.** The license owner can turn on auto top-up on PromptOwl: when the balance falls below a level, PromptOwl charges the saved card for a fixed amount, never more than a monthly limit. If the card is declined, auto top-up turns off and the owner gets a **Fix payment** email and banner. Settings → License shows the balance and the auto top-up state to every server admin. Only the owner gets the **Top up**, **Manage billing** and **Upgrade to Self-Hosted** links.
- You don't need to set any key or URL yourself.

### Your own key (Enterprise only)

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
- the number of seats in use (`users`; editors included, `subscribers` is always 0);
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

When the license stops being valid, a server with more than 10 nest owners, admins, reviewers and server admins goes **read-only**. With 10 or fewer, it keeps writing as Free. A suspension or the 24-hour offline limit makes any server read-only:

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
| Buy Self-Hosted | **Settings → License → Upgrade to Self-Hosted**, or app.promptowl.ai → Community License → **Buy Self-Hosted** |
| Change seats, the card or cancel | app.promptowl.ai → Community License → **Manage billing** |
| See the credit balance and auto top-up | **Settings → License** |
| Buy credits or set auto top-up (license owner) | app.promptowl.ai → **Credits** |
| Pick the Hootie model | **Settings → Hootie** |
| Set your own model key (Enterprise) | **Settings → Hootie → Model keys**, or a nest's env settings |
| Turn on Google sign-in (every plan) or Entra / Okta SSO (Enterprise) | **Settings → Features → Single sign-on**, then the **Single sign-on** tab |
| Read the same data from a script | `GET /admin/license` (server admin), `GET /license/status` (public, no counts) |

## Questions

**We hit the user limit. Can existing people still work?** Yes. Only new role raises are refused. Everyone keeps their current role, and readers of public nests can still be added.

**Our credits ran out. Is our data safe?** Yes. Only AI pauses. Everything else works, and AI works again on the first call after a top-up.

**We moved to a smaller plan and are now over it. What happens?** Nothing is removed. New raises are refused until enough roles are lowered to bring the count under the limit.

**PromptOwl is down. Does our server stop?** No. It keeps running on the last answer it saved, models included, for 24 hours after the last successful check. After that it stays up read-only: reading works, nobody is signed out, and writing comes back on the next successful check.

**Does turning off telemetry stop the license check?** No. The license check is separate from analytics, and it sends only the counts listed above.

**We're on Free. Why can't I add a second server admin?** Free includes one Account Owner, and the license owner already fills it. Upgrade to add more.
