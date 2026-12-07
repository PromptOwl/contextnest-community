# Hootie system nest seed

On first run these files are published into Hootie's system nest
(`src/hootie/system-nest.ts`, the one loader). After that, the nest is the source of truth:
an admin edits a document there, it goes through review, and Hootie uses the
approved version on the next turn. Code falls back to these files only when a
document has no approved version.

- `prompts/` — what Hootie is told. `{searches}`, `{reads}` and `{fence}` are
  filled in per turn. `tools-<provider>.md` holds the lines one tool provider
  adds when its tools are offered.
- `tools/` — tools as documents (the hootie-apps format): `name`,
  `binds_to: mcp:<op>` (or `primitive:<name>`, an executor a provider
  exports), `writes: true` for a write (it goes through the confirm card).
  The body is the description the model reads; empty, the op's own
  description is used. A document never widens anything: the op runs as the
  person, and an op the server calls a write stays a write.

Frontmatter (other than `title`) becomes a ```yaml block at the top of the
document in the nest. `system-nest.ts` reads both: `systemDoc(rel)` (async)
or `systemDocNow(rel)` (after the turn's `refreshSystemDocs()`).
