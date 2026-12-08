---
"@promptowl/contextnest-community": minor
---

Register an agent where people meet agents (PO-1557). A nest owner or admin can now register an agent from Chat > My agents ("Register an agent") and from a chat message box: typing @ and a name that matches no one offers "Register an agent" with the name filled in. Both open the same form as Control room > Agents. The offer works from the keyboard (Tab to it, Enter to open, Escape to dismiss) and does not show for a bare @. When the name is taken, `POST /nests/:id/agents` and `context_agent_register` now also return the existing agent's `owner`, and the form names who registered it. Who may register is unchanged: owner or admin.
