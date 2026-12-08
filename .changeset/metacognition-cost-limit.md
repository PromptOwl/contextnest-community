---
"@promptowl/contextnest-community": minor
---

Monthly cost limit for a metacognition agent (PO-1558 EX-8). The agent settings take `cost_limit_usd`: the most it may cost in a calendar month (UTC), from more than 0 up to 10000 dollars, or null for no limit. When the runs it finished this month (test runs included) reach the limit, every further run is stopped before it calls the model. The run is cancelled with the reason and `reason_code: "cost_limit"`. The person who set the agent up is told once a month, in the app and by email. A settings save that leaves `cost_limit_usd` out keeps the stored limit, so MCP configure and the full form never clear it by accident. "Keep this nest current" asks for the limit when you set an agent up and lets you change it on the agent's screen.
