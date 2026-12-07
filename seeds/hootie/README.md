# Hootie system nest seed

On first run these files are published into Hootie's system nest
(`src/hootie/system-nest.ts`). After that, the nest is the source of truth:
an admin edits a document there, it goes through review, and Hootie uses the
approved version on the next turn. Code falls back to these files only when a
document has no approved version.

- `prompts/` — what Hootie is told. `{searches}`, `{reads}` and `{fence}` are
  filled in per turn. `tools-<provider>.md` holds the lines one tool provider
  adds when its tools are offered.
- `tools/` — tools as documents. The first line binds the tool to a primitive:
  `binds: mcp <op>` offers that MCP op as a tool of its own (reads run as the
  person; writes become proposals on the confirm card). The rest of the
  document is the line the model reads about it.
