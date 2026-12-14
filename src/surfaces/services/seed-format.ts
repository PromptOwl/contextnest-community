/**
 * The seed format with its two side-effect-free dependencies wired in: the
 * YAML loader (JSON schema only — no custom types, no code) and sha256. The
 * rules themselves live in the pure core (core/seed-manifest.ts).
 */
import { createHash } from "crypto";
import yaml from "js-yaml";
import { definitionText, normBody, parseManifestWith, type SeedManifest } from "../core/seed-manifest.js";

export * from "../core/seed-manifest.js";

export function parseManifest(text: string): SeedManifest {
  return parseManifestWith(text, (y) => yaml.load(y, { schema: yaml.JSON_SCHEMA }));
}

/** sha256 of the normalised body (CRLF → LF, trimmed): the `seed_hash`. */
export function seedHash(body: string): string {
  return createHash("sha256").update(normBody(body), "utf8").digest("hex");
}

export function definitionHash(term: string, definition: string): string {
  return createHash("sha256").update(definitionText(term, definition), "utf8").digest("hex");
}

/**
 * A seed node's frontmatter as a mapping (JSON schema: no custom types, no
 * code). Unparseable or not a mapping → {} — the title regex and the
 * carried-item checks then decide (a view with no block is refused).
 */
export function parseFrontmatter(text: string): Record<string, unknown> {
  try {
    const v = yaml.load(text, { schema: yaml.JSON_SCHEMA });
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}
