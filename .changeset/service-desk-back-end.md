---
"@promptowl/contextnest-community": minor
---

Service desk back end. With `SERVICE_DESK_ENABLED`, a nest can turn on a help address (`help@<slug>.<SERVICE_DESK_DOMAIN>`): each email to it becomes a service request (`SR-n`, a task on the "Service requests" board), acknowledged by email. Customer replies thread onto their request and reopen it when it was resolved. The team replies from the help address, adds internal notes that are never emailed, and changes status, assignee and priority. Senders can be limited to listed domains; anything else, and any mail that fails DMARC, waits in a held list to be accepted or dropped. Each nest chooses whether email text is stored and sets first- and next-reply targets in business hours (waiting on the customer pauses the clock). Everything is available over REST (`/nests/:id/service-desk`) and MCP (`context_service_desk_*`). Migration 131.
