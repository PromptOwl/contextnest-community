---
"@promptowl/contextnest-community": patch
---

Security fix: the billing confirm (`409 billing_confirm`) no longer looks up the email address of a person named only by `user_id`. Before this fix, a nest or team admin could send any user id and get back that person's email address, and learn that the account exists. Now a grant by `user_id` answers `email: null`, the same as a random id. A role change on someone the caller can already see (a collaborator row, a team roster, an access request) still names that person. `PATCH /teams/:id/members/:userId` for a person who is not on the team now answers `404` before the confirm.
