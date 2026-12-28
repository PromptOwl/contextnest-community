---
"@promptowl/contextnest-community": patch
---

Fix team card header layout on **PromptOwl Teams** and **ContextNest Teams** where the `Synced` / `PromptOwl` badge overlapped the action button and squeezed the team name out of view (po-2054).

- In `ui/src/components/PromptowlTeamsPanel.tsx` and `ui/src/pages/app/teams/page.tsx`:
  - Place the team name (`min-w-0 flex-1 truncate` with `title={team.name}`) and action buttons (`Sync`/`Import` or `Edit`/`Delete`) on the top row.
  - Move the member count and `Synced` / `PromptOwl` badges into their own wrapping row (`flex flex-wrap items-center gap-1.5`) below the title.
  - Keep each card inside the screen on a phone when the team name is long.
