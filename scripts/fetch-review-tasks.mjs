#!/usr/bin/env node
// Fetches the nest task each `Task:` line of a PR body links, for the Claude review.
// The nest key stays in this process: the review reads only the files written here.
// Usage: PR_BODY=… NEST_API_KEY=… [NEST_HOSTS=a.com,b.com] node scripts/fetch-review-tasks.mjs <out-dir>
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

// The key is only sent to these hosts, whatever the PR body links.
export const DEFAULT_HOSTS = ["nest.promptowl.ai"];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Each `Task:` line → `{ raw, origin, nestId, nodeId }`, or `{ raw, error }` when the key must not be sent. */
export function parseTaskLinks(body, hosts = DEFAULT_HOSTS) {
  const links = [];
  for (const m of (body ?? "").matchAll(/^[ \t]*Task:[ \t]*(\S+)/gim)) {
    const raw = m[1];
    let url;
    try {
      url = new URL(raw);
    } catch {
      links.push({ raw, error: "not a URL" });
      continue;
    }
    const nest = url.pathname.match(/^\/nest\/([^/]+)\/?$/)?.[1];
    const doc = url.searchParams.get("doc");
    if (url.protocol !== "https:" || !nest || !doc) {
      links.push({ raw, error: "not a nest task link (expected https://<host>/nest/<nest-id>?doc=<node id>)" });
    } else if (!hosts.includes(url.hostname.toLowerCase())) {
      links.push({ raw, error: `host ${url.hostname} is not in NEST_HOSTS` });
    } else if (!UUID.test(nest)) {
      links.push({ raw, error: "nest id is not a UUID" });
    } else if (!/^nodes\/[A-Za-z0-9._\/-]+$/.test(doc) || doc.split("/").some((s) => s === "" || s === "." || s === "..")) {
      links.push({ raw, error: "node id is not a valid nest path" });
    } else {
      links.push({ raw, origin: url.origin, nestId: nest, nodeId: doc });
    }
  }
  return links;
}

/** `NEST_HOSTS` ("a.com, b.com") → lowercase host list; unset or empty → the default. */
export function parseHosts(value) {
  const hosts = (value ?? "").split(",").map((h) => h.trim().toLowerCase()).filter(Boolean);
  return hosts.length ? hosts : DEFAULT_HOSTS;
}

async function main() {
  const outDir = process.argv[2] ?? ".review-tasks";
  const { PR_BODY, NEST_HOSTS } = process.env;
  const NEST_API_KEY = ""; // QA test only: behave as if the NEST_API_KEY secret is not set
  mkdirSync(outDir, { recursive: true });
  const lines = ["# Linked nest tasks", ""];

  if (!NEST_API_KEY) {
    lines.push("NEST_API_KEY is not configured. The task could not be read: report checks 10 to 15 as skipped, not as blocking.");
  } else {
    const links = parseTaskLinks(PR_BODY, parseHosts(NEST_HOSTS));
    if (links.length === 0) lines.push("The PR body has no `Task:` line.");
    for (const [i, link] of links.entries()) {
      if (link.error) {
        lines.push(`- ${link.raw}: UNRESOLVED (${link.error})`);
        continue;
      }
      const res = await fetch(`${link.origin}/nests/${link.nestId}/nodes/${link.nodeId}?format=raw&frontmatter=1`, {
        headers: { Authorization: `Bearer ${NEST_API_KEY}` },
        redirect: "error", // a redirect would carry the key to another host
      }).catch((e) => ({ ok: false, status: e.message }));
      if (!res.ok) {
        lines.push(`- ${link.raw}: UNRESOLVED (HTTP ${res.status})`);
        continue;
      }
      const text = await res.text();
      const file = `task-${i + 1}.md`;
      writeFileSync(join(outDir, file), text);
      const isTask = /^type:\s*["']?task["']?\s*$/m.test(text.split(/^---\s*$/m)[1] ?? "");
      lines.push(`- ${link.raw}: resolved → \`${join(outDir, file)}\`${isTask ? "" : " (WARNING: node is not `type: task`)"}`);
    }
  }
  writeFileSync(join(outDir, "index.md"), lines.join("\n") + "\n");
  console.log(lines.join("\n"));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
