---
"@promptowl/contextnest-community": patch
---

Fix the **Community** edition badge being clipped underneath the header search box when the left sidebar is collapsed on desktop widths (po-1758).

- Prevent the left header wrapper in `ui/src/App.tsx` from shrinking below the brand block when no breadcrumb is shown (`shrink-0`), keeping `min-w-0 flex-1` when breadcrumbs are present.
- Mark the `Community` `Badge` as `shrink-0` and step the sidebar-mode search trigger width (`bar-sm:w-36 bar-xl:w-44 bar-2xl:w-64`) for clean spacing at intermediate widths such as `1280px`.
