# Hootie system nest (seed)

Not a recipe (the leading "_" keeps it out of the seed list). The first-run
seed of Hootie's system nest (`src/hootie/system-nest.ts`, the one loader).
After the first run the nest is the source: an admin edits a document there,
it is reviewed, and Hootie uses the approved version on the next turn. A file
here is read only for a document with no approved version.

- `tools/<name>.md`: one tool (`src/hootie/tool-docs.ts`). Frontmatter:
  `name`, `binds_to` (`mcp:<op>`, or `primitive:<name>` for an executor the
  code provides), `writes` (true: proposed on the confirm card), optional
  `input_schema` (default: the bound op's). The body is the description the
  model reads; empty, an MCP op's own. A document never widens anything: the
  op runs as the person, and an op the server calls a write stays a write.
- `agents/<name>.md`: a helper for the `task` tool. Frontmatter: `title`,
  `description`, `tools` (names it may use), `steps` (its cap). The body is its
  instructions.
- `prompts/<name>.md`: with `requires: [tool, …]`, lines added when those
  tools are offered (`{searches}` and `{reads}` filled per turn). Without,
  read by name: `answering`, `tool-results`, `proposing` (the rules) and
  `instruction-layers`.

Frontmatter other than `title` becomes a ```yaml block at the top of the
document in the nest, so an admin edits it like the rest.
