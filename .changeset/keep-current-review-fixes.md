---
"@promptowl/contextnest-community": patch
---

Keep this nest current (PO-1558): a set-up that fails after the agent document exists no longer leaves the screen on the new-agent form. It opens the agent and says what did not finish, and Save never makes a second document. More settings then opens the full form to finish it. A taken name gets a clear message instead of a raw server error. The status line tells an unsent draft and rejected instructions apart from instructions waiting for approval, and a draft can be sent for review from the screen. Only a missing approved version disables Run now; any other load error is shown.
