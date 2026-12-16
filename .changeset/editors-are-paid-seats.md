---
"@promptowl/contextnest-community": minor
---

Editors are paid seats (po-1807). A seat is anyone who writes or approves: nest owners, admins, reviewers, editors, server admins and the license owner. Viewers, agents and access keys stay free. The separate editor count is gone: an editor takes a seat from the plan's seat limit, on licensed servers and in the unlicensed Free tier (10 seats). Nobody loses access when existing editors take a server over its limit; only new seats are refused. Settings → License shows one Seats row, the billing confirm reads "Viewer → Seat", and the plan-limit message says "seats (people who author or approve)". `GET /admin/license` no longer returns `subscribers`; the 402 `limit` is `users` or `account_owners`; the 409 classes are `viewer` / `user`; the license check-in sends editors in `users` and `subscribers: 0`. The license setup page now says new keys are Free for up to 10 users.

The `stewards.yaml` sync (`POST /nests/:id/stewards/sync`) now checks seats like every other grant: a new editor, reviewer or admin asks for the billing confirm and is refused past the plan limit, and a refused sync changes nothing.
