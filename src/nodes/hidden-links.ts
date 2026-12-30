/** Caller-specific wikilink projection. Stored documents always keep real links. */
import { buildWikiTitleIndex, resolveWikiTarget } from "@promptowl/contextnest-engine";
import { encryptSecret, decryptSecret } from "../shared/secret-box.js";
import { ConflictError } from "../shared/errors.js";
import { CANT_OPEN_ONE, linkNodeId } from "../shared/linked-lines.js";
import { ensureNodeIndex, readIndexedNodes } from "./node-index.js";
import type { ReadLinked } from "./wiki-embeds.js";

const PREFIX = "hidden-link:";
const links = () => /\[\[([^\[\]\n]+)\]\]/g;

export interface LinkSource {
  nestId: string;
  id: string;
  userEmail: string;
  version: number | null;
}

/** Resolve through the same caller's read, including its selected-version gate.
 * No linked bodies are traversed here; each returned body is projected separately. */
export async function projectHiddenLinks(
  body: string,
  source: LinkSource,
  read: ReadLinked,
  editable = false,
): Promise<string> {
  const matches = [...body.matchAll(links())];
  if (!matches.length) return body;
  let index: ReturnType<typeof buildWikiTitleIndex> | undefined;
  const readable = new Map<string, boolean>();
  const parts: string[] = [];
  let end = 0;
  for (const [occurrence, match] of matches.entries()) {
    const target = linkNodeId(match[1]);
    if (!readable.has(target)) {
      let got = target.startsWith(PREFIX) ? null : await read(target);
      if (!got && !target.startsWith(PREFIX)) {
        if (!index) {
          await ensureNodeIndex(source.nestId);
          index = buildWikiTitleIndex((await readIndexedNodes(source.nestId)).map((n) => ({ ...n, body: "" })));
        }
        const id = resolveWikiTarget(target, index);
        if (id && id !== target) got = await read(id);
      }
      readable.set(target, !!got);
    }
    parts.push(body.slice(end, match.index));
    if (readable.get(target)) parts.push(match[0]);
    else if (editable && source.version !== null) {
      const token = await encryptSecret(JSON.stringify({
        purpose: "hidden-link-v1", ...source,
        userEmail: source.userEmail.toLowerCase(), occurrence, link: match[0],
      }));
      parts.push(`[[${PREFIX}${token}|${CANT_OPEN_ONE}]]`);
    } else parts.push(CANT_OPEN_ONE);
    end = match.index! + match[0].length;
  }
  parts.push(body.slice(end));
  return parts.join("");
}

/** Called under updateNode's write lock, against the unchanged stored head.
 * A reference restores one original occurrence only. Deleting it deletes the link. */
export async function restoreHiddenLinks(
  content: string,
  stored: string,
  source: LinkSource,
  used = new Set<number>(),
): Promise<string> {
  if (!content.includes(PREFIX)) return content;
  const originals = [...stored.matchAll(links())];
  let result = "";
  let end = 0;
  const invalid = () => new ConflictError("Hidden link reference is invalid or out of date. Reload the document before saving.");
  for (const match of content.matchAll(links())) {
    const target = linkNodeId(match[1]);
    if (!target.startsWith(PREFIX)) continue;
    let ref;
    try {
      const token = target.slice(PREFIX.length);
      if (!token.startsWith("enc.v1.")) throw invalid();
      ref = JSON.parse(await decryptSecret(token));
    } catch {
      throw invalid();
    }
    if (ref?.purpose !== "hidden-link-v1" || ref.nestId !== source.nestId || ref.id !== source.id ||
        ref.userEmail !== source.userEmail.toLowerCase() || ref.version !== source.version ||
        !Number.isInteger(ref.occurrence) || used.has(ref.occurrence) ||
        originals[ref.occurrence]?.[0] !== ref.link) throw invalid();
    used.add(ref.occurrence);
    result += content.slice(end, match.index) + ref.link;
    end = match.index! + match[0].length;
  }
  result += content.slice(end);
  if (result.includes(PREFIX)) throw invalid();
  return result;
}