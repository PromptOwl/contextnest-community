---
"@promptowl/contextnest-community": patch
---

MCP `context_get` now returns an agent or skill's `construct`, `schedule` and `model` as data, in `frontmatter.metadata`. Before, `construct` was only a line of text and the other two were missing, so `ctx pull` lost all three. The values come from the version that the reader gets, never from a pending draft.
