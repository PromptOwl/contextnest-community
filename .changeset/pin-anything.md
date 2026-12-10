---
"@promptowl/contextnest-community": minor
---

Pin anything you open (One nest shape, story 5). Boards, views, tables and artifacts (dashboards) now pin as tiles beside apps: on Home's Apps with their nest's name, and in the nest's Apps row with what they are. Documents pin as a list under Pinned, in the nest and on Home. A Pin action is on the board header and the artifact header too. Unpin shows without hover on a touch screen. A pinned item you lost access to disappears without a trace. Server: `kind` and `tile` on each pin, board pins as `board:<id>`, `documents` on `GET /me/apps`; MCP: `context_app_pins` and `context_app_pin` cover every kind.
