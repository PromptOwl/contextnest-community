---
"@promptowl/contextnest-community": patch
---

Analytics follow a visitor from contextnest.ai into the app: a link with `ph_did` joins the site visit to the new account, UTMs are kept for the session, and the app now records `app_landing`, `signup_page_arrival`, `distill_started` (with `mode`), `distill_completed`, `distill_failed`, `plan_limit_hit` and `upgrade_cta_clicked`. `/distill?signup=1` opens the sign-up form.
