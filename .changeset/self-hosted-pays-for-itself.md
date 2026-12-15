---
"@promptowl/contextnest-community": minor
---

Self-Hosted pays for itself (PO-1864 to PO-1871).

- **One credit balance.** AI on PromptOwl's gateway draws on the license owner's PromptOwl credits. The license check now carries the balance (`credits`, cached in `license_cache.credits_json`, migration `123_license_cache_credits`). `GET /admin/license` adds `credits`, `upgrade_url`, `is_owner` and `auto_top_up_url`; `GET /license/status` adds `ai_paused`.
- **Out of credits pauses AI and nothing else.** LiteLLM's `429 budget_exceeded` on PromptOwl's gateway is no longer shown as a rate limit. Hootie shows admins "This server has used all its PromptOwl credits" with **Top up** (and **Turn on auto top-up** for the owner); everyone else gets one neutral line. REST calls that run a model answer `402 out_of_credits`, MCP tools `OUT_OF_CREDITS`, and agent runs finish with `reason_code: "out_of_credits"`. Nothing is latched: the first call after a top-up works.
- **Owner banner and Settings → License.** The license owner sees a banner at 80 % used, at empty, and when auto top-up fails. Settings → License shows the balance, the auto top-up state, **Manage billing** and, on Free or a trial, **Upgrade to Self-Hosted**. The plan-limit toast offers **Buy seats**.
- **Private nests take seats.** Everyone with access to a `private` or `org` nest is a user seat, whatever their role; readers of public nests stay free. A nest at `org` makes every account a seat. Making a public nest private (or any nest `org`) asks to confirm the new seats and is refused `402` past the plan. Channel and direct-message nests and Hootie's system nest are not counted this way. `context_set_visibility` now takes `confirm_billing`.
