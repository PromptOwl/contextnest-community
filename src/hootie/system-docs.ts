/**
 * Hootie's own documents (CORE IDEA, 2026-12-06): prompt text, card wording
 * and tool definitions are documents in the Hootie system nest, not code.
 *
 * Until the system-nest loader lands (hootie consolidation), this reads the
 * first-run defaults the system nest is seeded from: `system/hootie/<rel>.md`
 * (beside `seeds/`, which holds only starter seeds), frontmatter + body. The loader replaces `hootieDoc` and nothing
 * else: callers ask for a document by its path in the nest ("cards/briefing").
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import yaml from "js-yaml";
import { bundledSeedsDir } from "../surfaces/services/seed-service.js";

export interface HootieDoc {
  meta: Record<string, unknown>;
  body: string;
}

const cache = new Map<string, HootieDoc>();
const EMPTY: HootieDoc = { meta: {}, body: "" };

export function hootieDoc(rel: string): HootieDoc {
  const hit = cache.get(rel);
  if (hit) return hit;
  const dir = bundledSeedsDir();
  if (!dir || !/^[a-z0-9-]+(\/[a-z0-9-]+)*$/.test(rel)) return EMPTY;
  let doc = EMPTY;
  try {
    const text = readFileSync(join(dirname(dir), "system", "hootie", `${rel}.md`), "utf8");
    const m = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(text);
    doc = m ? { meta: (yaml.load(m[1]) as Record<string, unknown>) ?? {}, body: m[2].trim() } : { meta: {}, body: text.trim() };
  } catch (err) {
    console.error(`[hootie] system document ${rel} unreadable`, err);
  }
  cache.set(rel, doc);
  return doc;
}

/** `{name}` placeholders filled from `vars`; a missing one stays empty. */
export function fill(template: unknown, vars: Record<string, string | number | null | undefined> = {}): string {
  return String(template ?? "").replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k] ?? ""));
}

/** One wording from a card document: `words("cards/briefing", "why", "review", {who})`. */
export function words(rel: string, group: string, key: string, vars?: Record<string, string | number | null | undefined>): string {
  const g = hootieDoc(rel).meta[group] as Record<string, unknown> | undefined;
  return fill(g?.[key], vars);
}
