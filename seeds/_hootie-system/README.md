# Hootie system nest (seed)

Not a recipe (the leading "_" keeps it out of the seed list). First-run defaults for the Hootie system nest: tools, helper agents and prompt
lines as documents, not code. Until the system nest and its loader land, the
server reads these files directly (src/hootie/tool-docs.ts).

- `tools/<name>.md`: one tool. Frontmatter: `name`, `binds_to` (`mcp:<op>` for
  an MCP op, `primitive:<name>` for an executor the code provides), `writes`
  (true: proposed on the confirm card), optional `input_schema` (default: the
  bound op's). The body is the description the model reads.
- `agents/<name>.md`: a helper for the `task` tool. Frontmatter: `title`,
  `description`, `tools` (names it may use), `steps` (its cap). The body is its
  instructions.
- `prompts/<name>.md`: lines added to Hootie's prompt on Home when the tools
  they name are offered (`requires`).
