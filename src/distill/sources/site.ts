/** The "site" source: one public https page and a few same-site pages. */
import { ValidationError } from "../../shared/errors.js";
import { MAX_PAGE_BYTES, type DistillSource, type FetchLike, type SourceDoc, type SourceSection } from "./types.js";
import { decodeEntities, getFollowing, textOf, validateDistillUrl } from "./web.js";

/** Same-site pages read after the first one (a site, not a repo). */
export const MAX_EXTRA_PAGES = 4;

/**
 * Elements dropped with everything inside them (to the end if never closed).
 * Not `form`: some sites (ASP.NET WebForms, CMS themes) wrap the whole page in
 * one, so only its controls go (their option lists, typed text and labels).
 */
const DROP_BLOCKS = new Set(["script", "style", "noscript", "svg", "template", "iframe", "canvas", "head", "nav", "footer", "select", "textarea", "button"]);
const BLOCK_ENDS = new Set(["p", "div", "section", "article", "ul", "ol", "tr", "table", "blockquote", "pre", "main", "header"]);
/** Attributes are read from at most this much of one tag, so a giant tag stays cheap. */
const MAX_TAG_SCAN = 4096;

/** Index of `</name` (any case) at or after `from`, followed by whitespace or `>`; -1 if none. */
function closingTagAt(html: string, name: string, from: number): number {
  const re = new RegExp(`</${name}[\\s>]`, "gi");
  re.lastIndex = from;
  return re.exec(html)?.index ?? -1;
}

/**
 * Readable text from an HTML page: headings as markdown, no scripts or chrome.
 *
 * One left-to-right pass with indexOf and literal-prefix searches, so the work
 * is linear in the page: an opener that is never closed (`<form`, `<!--`,
 * `<h1>`, a `<` with no `>`) drops the rest of the page instead of making
 * every later match scan to the end again. The old regex version was
 * quadratic on such pages and could pin the event loop.
 */
export function htmlToText(html: string): { title: string; text: string; links: string[] } {
  html = html.slice(0, MAX_PAGE_BYTES);
  let title = "";
  const titleOpen = /<title\b/i.exec(html);
  if (titleOpen) {
    const gt = html.indexOf(">", titleOpen.index);
    const close = gt < 0 ? -1 : closingTagAt(html, "title", gt + 1);
    if (close >= 0) title = decodeEntities(html.slice(gt + 1, close).replace(/<[^<>]*>/g, " ")).replace(/\s+/g, " ").trim();
  }
  const links: string[] = [];
  const out: string[] = [];
  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf("<", i);
    if (lt < 0) {
      out.push(html.slice(i));
      break;
    }
    out.push(html.slice(i, lt));
    if (html.startsWith("<!--", lt)) {
      const end = html.indexOf("-->", lt + 4);
      if (end < 0) break;
      out.push(" ");
      i = end + 3;
      continue;
    }
    const gt = html.indexOf(">", lt + 1);
    if (gt < 0) break; // a tag that never closes: nothing readable follows
    const tag = html.slice(lt + 1, Math.min(gt, lt + 1 + MAX_TAG_SCAN));
    const m = /^(\/?)([A-Za-z][A-Za-z0-9-]{0,31})/.exec(tag);
    i = gt + 1;
    if (!m) {
      out.push(" ");
      continue;
    }
    const closing = m[1] === "/";
    const name = m[2]!.toLowerCase();
    if (!closing && DROP_BLOCKS.has(name)) {
      const end = closingTagAt(html, name, i);
      if (end < 0) break;
      const after = html.indexOf(">", end);
      if (after < 0) break;
      out.push(" ");
      i = after + 1;
      continue;
    }
    if (/^h[1-6]$/.test(name)) {
      out.push(closing ? "\n\n" : `\n\n${"#".repeat(Number(name[1]))} `);
    } else if (name === "li" && !closing) {
      out.push("\n- ");
    } else if ((name === "br" || name === "hr") && !closing) {
      out.push("\n");
    } else if (closing && BLOCK_ENDS.has(name)) {
      out.push("\n");
    } else {
      if (name === "a" && !closing) {
        const href = /\bhref\s*=\s*["']([^"'#]+)/i.exec(tag); // up to a #fragment or the closing quote
        if (href) links.push(decodeEntities(href[1]!));
      }
      out.push(" ");
    }
  }
  const text = decodeEntities(out.join(""))
    .replace(/[ \t\f\v\r]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { title, text, links };
}

async function fetchSite(fetchImpl: FetchLike, start: URL): Promise<SourceDoc> {
  const { url, res } = await getFollowing(fetchImpl, start);
  if (!res.ok) throw new ValidationError(`The site answered ${res.status}.`);
  const type = (res.headers.get("content-type") ?? "").toLowerCase();
  if (type && !/text\/html|text\/plain|text\/markdown|application\/xhtml/.test(type)) {
    throw new ValidationError("That address is not a web page (only HTML or text can be distilled).");
  }
  const body = await textOf(res);
  const isHtml = !type || /html/.test(type);
  const first = isHtml ? htmlToText(body) : { title: url.hostname, text: body, links: [] };
  const sections: SourceSection[] = [{ locator: url.toString(), text: first.text }];
  // A few same-site pages linked from the first one, so a landing page with
  // little text still gives the model something to work with.
  const seen = new Set([url.toString()]);
  const extra: URL[] = [];
  for (const href of first.links) {
    if (extra.length >= MAX_EXTRA_PAGES) break;
    let next: URL;
    try {
      next = new URL(href, url);
    } catch {
      continue;
    }
    next.hash = "";
    // `host` carries the port: a same-name link on another port is another
    // site, and only port 443 may be distilled.
    if (next.protocol !== "https:" || next.host !== url.host) continue;
    if (/\.(png|jpe?g|gif|svg|webp|pdf|zip|mp4|mp3|css|js|ico|xml|json)$/i.test(next.pathname)) continue;
    if (seen.has(next.toString())) continue;
    seen.add(next.toString());
    extra.push(next);
  }
  for (const page of extra) {
    try {
      const got = await getFollowing(fetchImpl, page);
      const t = (got.res.headers.get("content-type") ?? "").toLowerCase();
      if (!got.res.ok || (t && !/html/.test(t))) {
        await got.res.body?.cancel().catch(() => {});
        continue;
      }
      const text = htmlToText(await textOf(got.res)).text;
      if (text.length > 200) sections.push({ locator: got.url.toString(), text });
    } catch (err) {
      // One bad link does not fail the distill.
      console.warn(`[distill] skipped ${page.host}${page.pathname.slice(0, 80)}: ${err instanceof Error ? err.message : err}`);
    }
  }
  return { title: first.title || url.hostname, kind: "site", url: url.toString(), sections, folder: start.hostname.replace(/^www\./, "") };
}

export const siteSource: DistillSource<URL> = {
  kind: "site",
  parse: (input) => validateDistillUrl(input.url),
  locator: (url) => url.toString(),
  fetch: (url, ctx) => fetchSite(ctx.fetchImpl, url),
};
