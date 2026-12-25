---
"@promptowl/contextnest-community": patch
---

MCP `context_get` now returns an agent or skill's `construct`, `schedule` and `model` as data, in `frontmatter.metadata`. Before, `construct` was only a line of text and the other two were missing, so `ctx pull` lost all three. The values come from the version that the reader gets, never from a pending draft.

On a nest with stewardship on, the `body` in the structured result is now only the document's body. Before, it began with the stored frontmatter, which `ctx pull` then wrote into the pulled document.
