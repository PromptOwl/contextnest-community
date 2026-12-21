---
title: Dashboard
view:
  blocks:
    - id: d
      data: { binding: nodes/seeds/team-tracker/work/requests }
    - id: app
      html: { ref: "contextnest://nodes/seeds/team-tracker/work/requests-app", data_from: [d], write_to: [d] }
    - id: open
      list: { select: "#request" }
---
The team's requests, and an app to add one.
