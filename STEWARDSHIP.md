# Stewardship — Quick Guide

A short, practical guide to the governance model the community server implements. The deep strategy lives in `docs/contextnest-whitepaper.md`; this is the "how does this actually work in the product" version.

## The two modes

Every nest is either **ungoverned** or **governed**, controlled by the `stewardship_enabled` flag on the nest.

| | Ungoverned (default) | Governed |
|---|---|---|
| New documents | Auto-approved, immediately available to AI | Start as **drafts**; need steward approval |
| Draft / pending / rejected lifecycle | Not shown | Shown, filterable |
| Review queue | Hidden | Visible, orderable |
| Stewards | Not shown | Assignable by scope |
| Reads gated by permission | No | Yes (in key mode) |

Flip the flag any time via the nest's **Settings → Stewardship**. Existing approved docs stay approved; existing drafts remain drafts.

## What a steward is

A **steward** is a person (identified by email) who governs a subset of the nest. Stewards have one of three roles:

| Role | Can read | Can edit | Can approve / reject |
|---|---|---|---|
| **Viewer** | yes | no | no |
| **Editor** | yes | yes | no |
| **Reviewer** | yes | no | **yes** |

A reviewer approves or rejects; editing needs the editor role or write access too. Someone who holds both can **Edit & approve** a pending submission (below).

### What a view-only member reads

A member whose access is read only (a `read` collaborator, a team viewer, a nest-scope viewer steward, or a `read` share grantee) reads the **approved version** of each document in a governed nest. This applies to the reader, search, lists, the census, version history, `/context`, bundle exports, PDFs, tables, the graph, Hootie and MCP. A document that was never approved is hidden from them, and it answers as a document that does not exist. They still see watchers, steward emails and channels.

They see the draft when they can edit the document (a `write` grant, or an editor or reviewer steward row on it), or when the draft is their own proposal. An ungoverned nest has no approval, so a view-only member reads the working copy there.

> **Authors can't approve their own work.** Even a reviewer-level steward can't approve a version they themselves authored. Separation of duties, enforced server-side. The one exception is the nest owner while `allow_self_approve` is on (below).

> **The nest owner always approves other people's work.** With no delegated stewards the owner is the implicit reviewer, so a governed nest works the day review is turned on. `allow_self_approve` only decides whether the owner may also approve their **own** submissions.
>
> For the owner this is a soft control, not a security boundary: the owner can turn `allow_self_approve` on at any time. Like a nest admin, the owner can also approve an edit made outside the app (it has no in-app submitter), use **Edit & approve** on someone else's submission, and approve a draft that their own agent or another account they control submitted (an agent's submission is not attributed to the person who runs it).

## Scope — who governs what

Stewards are assigned at one of three scopes. When a document needs a steward (to approve, or to check access), the server resolves them in this order — **first match wins**:

| Priority | Scope | Target | Example |
|---|---|---|---|
| 1 | **Document** | Exact node id | `nodes/pricing-policy` — only this one doc |
| 2 | **Tag** | Tag name (lowercased, no `#`) | `security` — any doc tagged `#security` |
| 3 | **Nest** | (none — applies to the whole nest) | The fallback for anything not covered above |

If nothing matches and no steward resolves, the **nest owner** is the implicit steward (owner fallback). That keeps a freshly-enabled nest workable even with zero stewards configured.

## The approval flow

1. **Author** creates or edits a doc. In governed mode it saves as a **draft**.
2. **Author** clicks **Submit for Review**. The doc becomes **pending** and appears in the review queue for anyone whose scope resolves to that doc — and in their **My Work** page across nests. Until someone acts the author can withdraw it back to draft.
3. A **Reviewer steward** opens **My Work** — the one review queue across nests, with who sent the change, a "What changed" summary and a decision bar — and clicks **Approve**, **Request changes** (send it back; the author is expected to revise) or **Reject** (decline it for good). Both need a note, and the history records which one happened. A bulk bar approves a whole selection at once and names what it will approve. A reviewer who can also edit may instead click **Edit**, fix the document and **Save & approve**: the fix becomes its own version under the reviewer's name, the submission still belongs to the author (so the author still can't approve it themselves), and the author is notified. Not offered on prime documents — prime means every change is seen by two people.
4. On approve, the doc becomes **approved** and is now AI-readable. The approved version number is pinned (`approvedVersion`), so subsequent drafts don't automatically replace it — AI keeps getting the last blessed version until a new one is approved.
   On a public docs site, a rebuild that takes more than 2 s after an approval serves the previous approved text until it ends. To take text off the site at once (a leaked secret, say), reject or delete the document: a page whose document is removed always waits for the rebuild. If the rebuild fails, the previous text stays served and each request logs `[site] nest <id>: rebuild failed`; the site settings panel shows the error.

### Auto-publish owner & admin edits (`allow_self_approve`)

A per-nest flag (**off** by default; nest Settings → "Auto-publish owner & admin edits"). When it's **on**, a create or edit by the nest **owner** or an **admin** publishes immediately — it skips steps 2–4 entirely instead of landing as a draft. This is a governance *bypass* for the two roles that already hold approval authority, not a separation-of-duties exception. **Editor and reviewer flows are unchanged**: their edits still save as drafts and go through Submit → Review → Approve regardless of the flag. The pending-review edit lock still applies, so an owner/admin can't overwrite a doc a teammate has in review. Turning the flag back off doesn't unpublish anything; it only affects future edits.

## Prime documents

Most content in a nest doesn't need a review gate — call notes, social drafts, scratch research. A small set does: messaging architecture, the sales playbook, pricing policy. **Prime** marks that second set.

A prime document **always** goes through draft → pending → approved, no matter who writes it. It is the one thing `allow_self_approve` does not bypass: an owner editing a prime document still lands a draft.

### How a document becomes prime

Resolution mirrors the steward scope order — **document → tag → nest**, first match wins:

| Priority | Scope | How it's set |
|---|---|---|
| 1 | **Document** | The Prime switch in the document editor (owner/admin only). `true` forces prime; `false` **exempts** this one doc from an otherwise-prime tag. |
| 2 | **Tag** | The doc carries one of the nest's **prime tags** (Settings → Prime tags; `prime-document` out of the box). |
| 3 | **Nest** | Nothing matched → not prime. |

Only the nest owner or an admin can set or clear the document flag — it's a governance decision, not an authoring one. Otherwise any editor could un-flag the playbook and walk their own edit past the gate.

### Reviewing prime documents only (`prime_only_review`)

A per-nest flag (**off** by default; nest Settings → "Review prime documents only"). It changes what a governed nest's *default* is:

| | `prime_only_review` off (default) | on |
|---|---|---|
| Ordinary document, any author | Draft → review → approve (unless the author has a self-approve bypass) | **Publishes immediately** |
| Prime document, any author | Draft → review → approve | Draft → review → approve |

That's the "most content self-publishes, high-stakes content is gated" posture. Leaving it off preserves the original behaviour, so turning stewardship on doesn't silently change meaning for an existing nest.

While `prime_only_review` is on, `allow_self_approve` has no effect at all — non-prime documents already publish for everyone, and prime documents ignore the bypass. Settings disables that switch and says so rather than leaving a live control that changes nothing.

Prime only applies to **governed** nests. With stewardship off there are no stewards to approve anything, so a prime tag is inert until you turn stewardship on.

### At a glance

Prime documents carry a **Prime** badge in the nest's document list, with a tooltip saying whether it came from the document flag or an inherited tag. To see every document a given prime tag covers, filter the list by that tag.

Flipping any of this only affects **future** writes. Marking a published document prime doesn't unpublish it; the next edit is what needs approval.

## Always-include documents (standing instructions)

CONTEXT.md is pulled: an agent reads it only if it calls `context_init`. **Always-include** documents are pushed. Their approved text, with CONTEXT.md, reaches every agent and model that enters the nest, however it connects: the MCP connect message (`initialize`) on both the per-nest and server-wide endpoints, `context_init`, Hootie, metacognition agents and workflow run bundles. Use it for the rules you need present everywhere, such as house style, compliance constraints, or "never quote prices".

### How a document becomes always-include

Same scope order as prime, first match wins:

| # | Scope | How it's set |
|---|-------|--------------|
| 1 | **Document** | The **Always include** switch in the document editor (owner/admin only). `true` includes it; `false` **exempts** this one doc from an always-include tag. |
| 2 | **Tag** | The doc carries one of the nest's **always-include tags** (Settings → Always-include tags; `always-include` out of the box). |
| 3 | **Nest** | Nothing matched → not included. |

Changing the tag set or a document's flag is an owner/admin act.

### What's guaranteed

- **Approved text only.** The server injects the approved version, and it reads whether a document is always-include from that approved version. A draft, including one that adds the tag, injects nothing until a steward approves it.
- **Always-include means prime.** In a governed nest every change to an always-include document goes through draft → pending → approved, even for an owner with auto-publish on, and `prime: false` can't exempt it. The rules agents are given can't change without a second person. (With stewardship off, nothing is reviewed and the latest published text is what's injected — so anyone who can edit the nest can add the tag, or change an always-include document, and their text reaches every agent at once. Turn stewardship on before relying on always-include.)
- **Readers get only what they may read.** Each caller receives the always-include documents they can read. Someone reaching the nest through a document share gets only the shared ones.
- **Bounded.** 24,000 characters, in node-id order. A document that doesn't fit is listed by title and id, never cut mid-text, and smaller documents after it still go in.

### The honest limit

For outside clients (Claude Code, Cursor, …) the server guarantees the rules are **delivered**. MCP's `instructions` field is what most clients put into the model's system prompt, but the server can't make an outside model **obey** them. For the models this server runs itself (Hootie, metacognition agents), it owns the system prompt. For workflow runs it hands the runner the block to put there.

## Creators review their own documents (`creator_is_reviewer`)

A per-nest flag (**off** by default; nest Settings → "Creators review their own documents") for the GitHub posture: anyone with write access creates documents, and the person who created a document is the one who approves changes to it.

When it's on, creating a document in a governed nest does two things:

1. **The author is stewarded as a document-scope `reviewer`** of that document — exactly the row an admin would otherwise add by hand (`POST /nests/:id/stewards` with `scope: "document"`, or the `documents:` section of `stewards.yaml`). The nest owner is skipped; they already approve everything.
2. **The first version publishes immediately.** The author is the document's reviewer, so nobody else needs to bless v1. This holds for the owner too: with this on, the owner's own new documents publish at v1 whether or not `allow_self_approve` is on — the two settings are independent, and this one only ever touches v1.

The row is written **before** the publish decision, so v1 only publishes when the author really can approve the next change. If a document-scope row for the author already exists on that id with a lesser role (an admin stewarded the id ahead of time), it is left alone and v1 lands as a draft instead. If the row can't be written, the create fails with nothing written.

Everything after v1 is the ordinary review cycle, and separation of duties is untouched:

| | Who approves |
|---|---|
| A teammate edits the document | The creator (plus any tag- or nest-level reviewer, and admins) |
| The creator edits their own document | Another reviewer — the creator can't approve their own submission |

**Prime wins.** A prime document still lands as a draft: its creator is made its reviewer, but someone else has to approve the first version.

Only **future** creates are affected. Turning it on doesn't steward anyone on existing documents, and turning it off leaves every steward row it created in place — remove them under Stewards on the Collaborators tab like any other. Every create surface participates (the editor, the REST and MCP APIs, and `ctx push` — the pusher authored what they pushed); the derived annotations document is the one exception, since nobody authored it.

Like prime, this only applies to **governed** nests. With stewardship off there is nothing to review, so the flag is inert until you turn stewardship on.

## Review SLA escalation (`review_sla_hours`)

A per-nest setting (**off** by default; nest Settings → "Review SLA (hours)", or `PATCH /nests/:id/settings` with `review_sla_hours`) for reviews nobody picks up. When it's set, a review that has been pending that long is **escalated one rung** up the same ladder steward resolution already uses:

| Rung | Who hears | When |
|---|---|---|
| 0 | Document-scope reviewers (every reviewer steward — document, tag and nest — is emailed at submit) | At submit, as always |
| 1 | Tag-scope reviewers | SLA after submit |
| 2 | Nest-scope reviewers | SLA after rung 1 |
| 3 | The nest owner | SLA after rung 2 |

Rungs are the `priority` steward resolution already assigns: 1 = matched by a document pattern, 2 = by one of the document's tags, 3 = nest-level; only `reviewer`-role stewards count. Each rung is limited to people who can open the document now (an account with access — the same check mentions and comment notifications use), since an escalation names it.

Each rung gets a full SLA window before the next. A rung with nobody new on it — no tag reviewers for this document, only people a lower rung already reached, or nobody on it who can open the document — is skipped in the same step, so an escalation always reaches someone if anyone is left. After the owner it stops. Tag and nest reviewers already got the submit email, so for them an escalation is a reminder that the review is overdue, plus an inbox row; for the owner it is the first notice.

Escalating **notifies**; it grants nothing. The new rung gets a `review_escalated` row in their inbox linking the document, an email when SMTP is configured, and it goes to Slack/Teams the same way a review request does: the server-wide Slack/Teams webhooks (super-admin Settings) post it by default, folded into the same debounced digest as review requests, and a per-nest connector posts it when subscribed to `review_escalated` or `"*"`. A connector subscribed only to `review_requested` does not receive escalations — add `review_escalated` to its events. The team-inbox email (`NOTIFY_EMAIL_TO`) is skipped for escalations; the escalated reviewers are emailed directly. Who may approve is unchanged — the same approve gate, the same separation of duties — and the submitter is never an escalation recipient, since they can't approve their own submission.

Each review records the rung it reached (`escalationLevel`, `escalatedAt` on `GET /nests/:id/nodes/:nodeId/reviews`). The rung is claimed in the database before anyone is notified, so no rung hears twice — not on the next tick, not after a restart, not when two server instances tick at once. The trade-off is at-most-once: if the server dies (or a send fails) between claiming a rung and notifying it, that rung's ping is lost and logged rather than repeated; the next rung still follows one window later. When nobody is left to escalate to (no eligible reviewers above, and no owner who can open the document), the review is parked at `escalationLevel: 3` without notifying anyone, and stewards added afterwards don't restart its ladder — `3` therefore means "reached the top", not necessarily "the owner was notified". Resubmitting after a rejection is a new review and starts at rung 0; editing a pending submission keeps the same review and its rung.

The check runs every minute on its own loop, independent of the workflow plane. It ignores nests with the SLA off, ungoverned nests, and archived nests. Changing or clearing the SLA never un-notifies anyone; it only governs the next escalation.

When a review is approved, rejected or withdrawn, its `review_requested` and `review_escalated` inbox rows are marked read for every recipient, whoever resolved it — an answered request no longer sits in anyone's queue looking open. The rows stay in the inbox history; the submitter's verdict row is unaffected.

## Comment notifications

A new comment notifies the document's **watchers** and its **reviewer stewards** (document, tag and nest scope) with a `comment` inbox row and, when SMTP is set up, a line in their email digest. Both say who commented on which document, never the comment's text. This is on top of the `mention` rows for anyone the comment names and, for a reply, the `comment_reply` rows for the thread's earlier participants. Each person hears once, by the most specific route (mention, then thread participant, then follower). The author is never notified, and nobody who can't open the document hears about it.

## Public reader comments

When **Public reader comments** is on (the nest's **Public Docs Reader Mode** dialog), a signed-in person who reaches the nest only through its visibility can comment. Nobody else sees the comment until the nest's owner, an admin or a steward who can approve that document approves it, in **My Work → Reader comments**. If the reader edits it later, it waits for approval again; a rejected comment cannot be edited. The document's watchers and reviewer stewards are told that someone commented, not what the comment says. Saving a thread as a task, a decision or a memory copies its approved comments only. Members' own threads are not shown to public readers.

## Who sees what

Governance gates two things: who can **approve**, and who can **read**.

- **Approve gate**: server-side, always on when stewardship is enabled. Non-stewards can't approve.
- **Read gate**: only active in **key mode** (`AUTH_MODE=key`, real user accounts with API keys). In **open mode** — which is the default for a solo/local server — everyone is the same anonymous admin, so read-gating is a no-op.

In key mode, when stewardship is enabled on a nest:
- Node list / single-read / search / query responses are filtered to docs the caller can access
- A non-steward gets an empty list or a 403 on the node they asked for
- The nest **owner** and any resolved **steward (any role)** can read; **super admins** bypass the check

The same read gate covers governance around a document: the activity log, comments, task logs, watchers, pending external edits and the deletion queue answer only for documents the caller can read. Someone who reaches a nest only because it is public or org-visible sees entries for approved documents only, and never a pending external edit (text nobody approved).

**External edits** (changes made on disk) take the same authority as approving a version of that document: on a governed nest whoever may approve it, on an ungoverned nest whoever may edit it. Everyone else gets `403`.

**Channels** (team chat) are members-only: only people added to the nest read or post in them. A visitor to a public nest sees no channel, and the docs site leaves channel nodes out. A private channel is visible only to its members.

**Slack and Teams conversations bound to a nest** are re-checked by a guard: Nest captures a conversation only while everyone who can read the nest is in it, and posts nest text only while everyone in it can read the nest. A change (someone joins or leaves, the nest's readers change) is re-checked within 60 seconds, and if that re-check can't be completed the conversation is paused. On top of that, every conversation is re-checked once a day even when nothing changed; these daily re-checks run a few at a time so they stay inside Slack's rate limits. One deliberate exception to "pause when unsure": if Slack rate-limits a daily re-check where nothing changed, the conversation keeps its last verdict and is retried in the next round, for at most 48 hours after its last completed check. When Slack or Nest's own per-workspace Slack call budget limits any other re-check (a change, a daily re-check past 48 hours, or the first re-check of a new binding), the conversation is held instead of paused: Nest stops capturing and stops posting nest text, the conversation stays active, and the next round re-checks it and lifts the hold. A failed re-check for any other reason still pauses the conversation.

## Structure rules — who edits them

A nest's structure rules (folders, node types, name formats, templates; see `API.md → Structure rules`) are a nest setting, not a stewardship role:

- **Editing** the rules (`PUT /nests/:id/structure`, the Structure page) is for the nest's **owners and admins** (`canManageStewards`), never a nest-scoped API key. Stewards, editors and reviewers read them like everyone else.
- **Enforcing** them binds every writer the same way: owners, stewards, editors, agents and `ctx`. Rules have no per-role bypass. An approval publishes only what the rules allow, so a reviewer can't approve a change that breaks them.
- **The compliance report** lists documents of every status, so it is for callers who read the whole nest. Readers limited by this page's read gate, or by public or org visibility, get the rules but not the report.

## Org contributors — drafts without being added

An `org` nest can let **anyone in the organization** suggest documents and edits without being added as a collaborator: nest **Settings → Sharing → Anyone in the organization can suggest drafts** (`org_contributions: "drafts"`, owner/admin). Every suggestion is a **draft that goes to review**. Governance doesn't loosen: nothing an org contributor writes is published until a reviewer approves it.

- **Who.** A person who reads the nest through its `org` visibility, or holds only `read` on it, and is in the organization. A read-only collaborator, viewer steward or team viewer counts too, on purpose: they are in the organization. Their requests just aren't labelled "not a collaborator". On a self-hosted server that is any signed-in account. On a shared server (`SHARED_DEPLOYMENT=true`) it is only someone whose email domain exactly matches one of the nest's `org_domains`, and the setting can't be turned on without them. A domain counts only for an address an identity provider verified (PromptOwl sign-in, or SSO / IdP token exchange whose token says so — on a shared server that means `email_verified: true` explicitly), never for a password sign-up. One person may have at most 25 open suggestions in a nest. The cap is per account and is a soft limit (a burst of simultaneous requests can pass it slightly): on a self-hosted server with open sign-up and no domain list, someone who registers many accounts could still fill the queue. If that matters, set `org_domains` or turn off self-registration (`MANUAL_SIGN_IN`). Turning the setting off stops new suggestions immediately.
- **Can.** Create a document and propose an edit to one they can read, always as a draft submitted for review. The nest's self-publish postures don't apply to them: creator-reviews (they are never made the document's reviewer), prime-only review, self-approve and board-task skipping. They can also see and revise their own drafts and comment where readers can.
- **Can't.** Approve or reject, publish, delete, move, discard, change settings or visibility, see other people's drafts (including other people's rows in the review queue), or use admin and agent tools. Prime documents and folder-scoped reviewer rules apply to their drafts like anyone else's.
- **Not a role.** It's not a permission level: the person's nest permission stays `read`, and the server admits them on exactly two routes, create and propose. Every other check that needs edit rights still refuses them. Only their own sign-in or personal key works. Nest-scoped keys, system keys, headless keys and service tickets get nothing new.
- **Reviewing.** Their requests show in the review queue labelled **org contributor (not a collaborator)**. Someone has to be able to approve them: a reviewer steward, a nest admin, or the owner.
- **Turning it off** (or moving the nest off `org`) stops new suggestions at once. Drafts already submitted stay in the queue for a reviewer to decide.

## Server super-admins

Super-admins administer **every** nest on the server without being added per-nest. The effective set is the union of three sources:

- **license** — the PromptOwl account that owns the installed license (always; never revocable)
- **config** — emails in `access.yaml: super_admins` (the bootstrap; edit the file + restart to change)
- **granted** — grants managed from **Teammates → Superadmins** in the UI, or `GET/POST /admin/super-admins` (see `API.md`)

A super-admin can:

- Read every document (bypasses the read gate, even with stewardship enabled)
- Change a nest's visibility (private / org / public)
- Add, remove, and re-role collaborators
- Add, remove, and re-role stewards
- Approve and reject pending versions in any nest's review queue
- Manage the official community sites trusted for SSO auto-login (**Server settings → Community sites**, or `GET/POST /admin/community-sites` — see `API.md`)

What a super-admin **cannot** do (owner-only operations):

- Delete a nest
- Transfer ownership

Use this for a small set of platform operators — a CEO, a head of governance, an internal compliance admin — not as a default broad-access mechanism. Day-to-day governance should still flow through per-nest stewards.

## Teams — sharing with a group

Instead of adding people one at a time, you can create a **team** — a reusable, owner-managed group — and share it onto a nest. Each team member carries a **role** set on the membership (not on the share), and that role applies on **every** nest the team is shared to:

| Member role | Nest access | Governance |
|---|---|---|
| **viewer** | read | viewer |
| **editor** | write | editor |
| **admin** | admin | admin |

Key points:

- A member's role is uniform across nests — set it once on the team. To vary access per nest, use a different team (or a direct collaborator/steward grant).
- When a user reaches a nest by several paths (a direct collaborator grant **and** team membership), the **highest** access wins.
- Sharing a team whose members carry a governance role (viewer/editor) **enables stewardship** on the nest — same effect as assigning an individual steward. An `admin`-only team is collaborator-style and doesn't.
- Removing a member, deleting the team, or unsharing it **revokes access immediately** — there are no per-user rows to clean up.
- Managing a team is gated by your role on it: editor/admin members (and the owner) can add people, capped to their own level; admins can also change roles and remove members; only the owner can delete the team.
- **Teams follow the deployment kind.** On a server that hosts several organizations (`SHARED_DEPLOYMENT=true`), "Share with a team…" replaces Organization visibility, since there "Organization" would reach every organization on the server (a nest that is already org keeps it). You see only the teams you own or are on, and may share a team you are editor or above on. On a single-organization server every team is listed, and a nest admin may share any team. Agents do the same with `context_nest_teams`.

### Importing a team from PromptOwl

If you already run teams in PromptOwl, the Teams page has a **PromptOwl Teams** tab listing your teams there with their members. Each one has a **Sync** button that copies it here as a normal team owned by you, instead of you retyping every member. Members without an account here become invited placeholders, exactly as if you'd added them by hand.

**The tab only appears if you signed in with PromptOwl** — that sign-in is what gives this server permission to read your teams. Signing in another way (SSO, your identity provider, or email and password) means no PromptOwl identity to read teams for, so the tab isn't offered.

**You can import a team you're an owner or editor of in PromptOwl.** Teams you're view-only on are listed for reference but can't be imported: the copy would be yours to control here — rename it, rewrite its roster, share it onto a nest — and that's more than PromptOwl lets you do with that team. Ask one of its owners or editors to import it instead.

Already-imported teams are marked **Synced** in that tab, and show a **PromptOwl** badge in the ContextNest Teams tab. Two things worth knowing before you sync one again:

- **PromptOwl is the source of truth on every sync.** The roster is reconciled to match: roles are reset, and anyone no longer in the PromptOwl team is removed — including people you added to this team by hand here. If you need a group that differs from PromptOwl, make it a separate team rather than editing an imported one.
- **Your PromptOwl access isn't stored on this server.** The connection lives in a cookie in your own browser and ends when your session does — this server's database never holds anything that can reach your PromptOwl account, so a stolen backup of it exposes nothing of yours. The connection is also limited to reading your profile and your teams: it cannot chat as you or spend your credits. Signing out ends it, and revoking the device in PromptOwl's account settings ends it immediately from the other side.

PromptOwl's `User` role — its default membership — maps to **viewer** here, as does any role this version doesn't recognize; `Owner` maps to admin, and `Editor`/`Viewer` map across as themselves.

Members see the teams they belong to on the **Teams** page and any team-shared nest on their dashboard. Manage teams there (create, add/remove members with a role); share them from a nest's sharing panel. See `API.md` §3a for the endpoints.

## Picking a scope when you assign a steward

Rules of thumb:

- **Nest scope** — use sparingly. "This person reviews everything in this nest."
- **Tag scope** — the most common. "Legal reviews anything with `#legal`. Security reviews `#auth` and `#pii`."
- **Document scope** — override. "This specific doc has a dedicated reviewer regardless of its tags."

You can stack them: a doc tagged `#legal` can have a doc-level steward that overrides the tag steward. Priority order resolves ties.

## `stewards.yaml` (optional)

You can also declare stewards declaratively via a `stewards.yaml` file in the nest's vault directory and run `POST /nests/:id/stewards/sync`. Useful for version-controlled governance. Example:

```yaml
version: 1
nest:
  - email: governance-lead@acme.com
    role: reviewer
tags:
  "#legal":
    - email: legal@acme.com
      role: reviewer
  "#security":
    - email: security-team@acme.com
      role: reviewer
```

Sync replaces all stewards for that nest from the file. Prefer the UI for day-to-day adds; prefer the file for reproducible setups and code review.
