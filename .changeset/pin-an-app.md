---
"@promptowl/contextnest-community": minor
---

Pin an app to Home or to a nest. A view that is an app (it has an html block) can be pinned as an icon tile: "Pin to my Home" puts it in a "Your apps" row on Home, and "Pin to nest front" (nest owner, admin or nest-wide reviewer steward) puts it in an "Apps" row on the nest's front for everyone who can read it. A tile opens the view as the app, full screen. Uses the existing document pins and their switch. Server: `app` on each pin, `GET /me/apps`; MCP: `context_app_pins`, `context_app_pin`.
