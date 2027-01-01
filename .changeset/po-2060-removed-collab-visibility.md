---
"@promptowl/contextnest-community": patch
---

Revoke removed collaborators' chat membership rows regardless of nest visibility and sweep legacy orphan chat rows when a nest is narrowed to Private (po-2060).

- In `src/chat/orphan-memberships.ts`, parameterize `orphanIds(targets, privateOnly)` so `dropOrphanChatMemberships` (called on explicit removal via `settleLostAccess`) deletes chat rows on `org` and `public` nests too, while migration 120 stays conservative (`privateOnly = true`).
- Add `dropOrphanChatMembershipsInNest` and call it from `src/nests/visibility-service.ts` when switching a nest to `private`. A channel an owner shared with a guest stays shared. The change to Private and the clean-up succeed or fail together.
- Migration `133_orphan_chat_memberships_again` (SQLite + Postgres) clears the rows on nests that are already private.
- Prevents a collaborator removed while a nest was Organization- or Public-visible from regaining nest listing, `GET /nests/:id`, or `#general` channel node visibility once the nest becomes Private.
