---
"@promptowl/contextnest-community": minor
---

PostHog analytics in the nest app no longer sends nest content. A server with `POSTHOG_KEY` set now sends less: no autocapture, session recordings, heatmaps, surveys, web vitals or exception capture, and no page titles. Every same-origin URL is cut to its route shape (`/nest/:id`). A signed-in person is identified by a hash of the server's origin and their email, and signing out forgets them. The app records funnel events (account created, nest created, document created, teammate invited, collaborator added, connect opened) with kinds only, never names or titles.
