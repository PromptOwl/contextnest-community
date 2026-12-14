/**
 * The template fixture (PO-1618 and on): a small template on disk under
 * test/fixtures/templates/<id>/, written into a seed-library nest the way a
 * person (or "Save as template") would: the manifest as a fenced YAML block in
 * `nodes/seeds/<id>/seed`, and each carried item as a node of its own type
 * (table, artifact, view) so it also works inside the library.
 */
import { readFileSync } from "fs";
import { join } from "path";
import yaml from "js-yaml";

export interface FixtureItem {
  rel: string;
  title: string;
  body: string;
  type: "document" | "table" | "artifact" | "view";
  view?: unknown;
}
export interface Fixture {
  id: string;
  yaml: string;
  items: FixtureItem[];
}

const DIR = join(process.cwd(), "test", "fixtures", "templates");

function split(text: string): { fm: Record<string, any>; body: string } {
  const t = text.replace(/\r\n/g, "\n");
  const m = /^---\n([\s\S]*?)\n---\n?/.exec(t);
  return { fm: m ? ((yaml.load(m[1]) as Record<string, any>) ?? {}) : {}, body: (m ? t.slice(m[0].length) : t).trim() };
}

/** The fixture template `id`, as files. */
export function readFixture(id: string): Fixture {
  const manifestText = readFileSync(join(DIR, id, "seed.md"), "utf8").replace(/\r\n/g, "\n");
  const yamlText = /^---\n([\s\S]*?)\n---/.exec(manifestText)![1];
  const m = yaml.load(yamlText) as Record<string, any>;
  const items: FixtureItem[] = [];
  const add = (list: string, type: FixtureItem["type"]) => {
    for (const e of (m[list] ?? []) as Array<string | { id: string }>) {
      const nid = typeof e === "string" ? e : e.id;
      const rel = nid.slice(`seeds/${id}/`.length);
      const { fm, body } = split(readFileSync(join(DIR, id, `${rel}.md`), "utf8"));
      items.push({ rel, title: String(fm.title ?? rel), body, type, ...(fm.view ? { view: fm.view } : {}) });
    }
  };
  add("nodes", "document");
  add("tables", "table");
  add("artifacts", "artifact");
  add("views", "view");
  return { id, yaml: yamlText, items };
}

/** A manifest's YAML, re-housed in a fenced block the way a library node holds it. */
export const fencedManifest = (yamlText: string) => `The template manifest.\n\n\`\`\`yaml\n${yamlText}\n\`\`\`\n`;

/**
 * Write the fixture into library nest L as `email` (root, with self-approve on,
 * publishes). `draft` lists item rels written as drafts only (alwaysDraft).
 */
export async function publishFixture(L: string, f: Fixture, email: string, opts: { draft?: string[]; seedId?: string } = {}): Promise<void> {
  const NODES = await import("../src/nodes/service.js");
  const { engineCache } = await import("../src/nodes/engine.js");
  const seedId = opts.seedId ?? f.id;
  const exists = async (id: string) => {
    try {
      const { storage } = await engineCache.get(L);
      await storage.readDocument(id);
      return true;
    } catch {
      return false;
    }
  };
  const put = async (rel: string, input: { title: string; content: string; type?: string; view?: unknown }, draft: boolean) => {
    const id = `nodes/seeds/${seedId}/${rel}`;
    const o = draft ? { alwaysDraft: true } : {};
    if (await exists(id)) await NODES.updateNode(L, id, { title: input.title, content: input.content, ...(input.view ? { view: input.view } : {}) }, email, o);
    else await NODES.createNode(L, { id, title: input.title, content: input.content, ...(input.type && input.type !== "document" ? { type: input.type } : {}), ...(input.view ? { view: input.view } : {}) }, email, o);
  };
  for (const it of f.items) await put(it.rel, { title: it.title, content: it.body, type: it.type, view: it.view }, !!opts.draft?.includes(it.rel));
  await put("seed", { title: `Template ${seedId}`, content: fencedManifest(f.yaml) }, !!opts.draft?.includes("seed"));
}

/** The same fixture under another template id (every `seeds/<id>/` reference follows). */
export function withId(f: Fixture, id: string): Fixture {
  const swap = (s: string) => s.split(`seeds/${f.id}/`).join(`seeds/${id}/`).replace(new RegExp(`^id: ${f.id}$`, "m"), `id: ${id}`);
  return {
    id,
    yaml: swap(f.yaml),
    items: f.items.map((it) => ({ ...it, ...(it.view ? { view: JSON.parse(swap(JSON.stringify(it.view))) } : {}) })),
  };
}
