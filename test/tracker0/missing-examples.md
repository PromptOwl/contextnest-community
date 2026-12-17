# Tracker 0: access cells with no example of their own

None remain (PRD v3.1, 2026-12-17).

The AT-* cells listed here in round 1 were adopted as EX-87 (removed member), EX-88 (anonymous), EX-89 (superadmin, not a member, with `X-CN-Via-View`) and EX-90 (read-only key). Their tests are in `rest.test.ts` and keep the AT-* names after the EX id.

The new access row "folder grantee (not a member)" names EX-8 in every cell. Its "no bridge" cells are tested in `serving.test.ts` as `EX-8 AT-grantee-nobridge` (gr and gw: no `cn-write-config`, no `nest-write-token`). Whether `gw` writing over REST *with* the `X-CN-Via-View` header is refused is not stated; see questions.md Round 2, R2-3.
