/**
 * TEMPORARY, thin: read one tool or prompt document from the Hootie system
 * nest's seed (`seeds/hootie-system/`), so no tool text lives in code. Same
 * format as hootie-apps' `src/hootie/tool-docs.ts` (frontmatter, body = the
 * words the model reads); when that loader (or the consolidation agent's)
 * lands, callers switch to it and this file goes.
 */
import { readFileSync } from "fs";
import { join } from "path";
import yaml from "js-yaml";

export interface SystemDoc {
  meta: Record<string, unknown>;
  body: string;
}

const FRONT = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/;
const cache = new Map<string, SystemDoc | null>();

/** `tools/hand_off` or `prompts/hand_off`; null when the seed is missing. */
export async function systemDoc(path: string): Promise<SystemDoc | null> {
  if (cache.has(path)) return cache.get(path)!;
  const { bundledSeedsDir } = await import("../surfaces/services/seed-service.js");
  const dir = bundledSeedsDir();
  let doc: SystemDoc | null = null;
  try {
    const m = dir ? FRONT.exec(readFileSync(join(dir, "hootie-system", `${path}.md`), "utf8")) : null;
    const meta = m ? yaml.load(m[1], { schema: yaml.JSON_SCHEMA }) : null;
    if (m && meta && typeof meta === "object") doc = { meta: meta as Record<string, unknown>, body: m[2].trim() };
  } catch (err) {
    console.error(`[hootie] system document ${path} could not be read`, err);
  }
  cache.set(path, doc);
  return doc;
}
