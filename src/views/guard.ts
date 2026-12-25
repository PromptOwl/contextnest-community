/**
 * viewWriteGuard — the server side of a live view's write bridge.
 *
 * The bridge (write.ts) sends every task write with `X-CN-Via-View:
 * <view>@<ver>;<artifact>@<ver>;<html block>;<data block>`. The header only
 * ever RESTRICTS: the write is still the viewer's own request, through the
 * normal route and every check it already makes (nest gate, document access,
 * review lock). On top of that, a write that names a view is refused unless,
 * right now:
 *
 *  - no kill switch is on;
 *  - the view's approved version is the one named, the artifact's approved
 *    version is the one named, the html block serves that artifact and
 *    writes to the data block named;
 *  - every author of both chains still passes decideWriteTrust;
 *  - the person has made fewer than WRITE_CAPS.SERVER_PER_MINUTE writes
 *    through this view in the last minute.
 *
 * A server admin who was never added to the nest is answered 404, as on the
 * view page. Passing records the header (c.var.viaView) for the version's
 * and the annotation comment's client.via_view, and adds `row` to a successful
 * task write's answer: the task as that view's frame sees it.
 */
import type { MiddlewareHandler } from "hono";
import type { AuthEnv } from "../auth/middleware.js";
import { callerCanReadNode } from "../governance/access-guard.js";
import { getApprovedVersion } from "../governance/version-service.js";
import { decideDataTrust, findHtmlBlock, taskRowFor, blockIdOf, blockKindOf, servedBlocks, type Principal } from "./core.js";
import { declaredWriteTo, decideWriteTrust, parseViaHeader, viewWritesKillSwitch, WRITE_CAPS, type Via } from "./write.js";
import {
  authorInfos,
  createViewDeps,
  isServerAdminOnly,
  listVersionAuthors,
  readViewVersion,
  viewDataKillSwitch,
  viewerPrincipal,
} from "./deps.js";
import type { ViewMeta } from "@promptowl/contextnest-engine";

type Kind = "create" | "update" | "comment" | "rank";

/** Which view write a request is, from its method and path under the nest. */
function kindOf(method: string, rest: string): { kind: Kind; id?: string } | null {
  if (method === "POST" && rest === "/nodes") return { kind: "create" };
  // A comment through an app opens a thread (…/annotations), where the task
  // page and MCP read comments; the flat …/comments store is the REST one.
  let m = /^\/nodes\/(.+)\/(?:annotations|comments)$/.exec(rest);
  if (method === "POST" && m) return { kind: "comment", id: m[1] };
  m = /^\/boards\/([^/]+)\/rank$/.exec(rest);
  if (method === "POST" && m) return { kind: "rank", id: m[1] };
  m = /^\/nodes\/(.+)$/.exec(rest);
  if (method === "PATCH" && m) return { kind: "update", id: m[1] };
  return null;
}

// ─── Rate cap ────────────────────────────────────────────────────────────

const recent = new Map<string, number[]>();

/** Spend one of this person's writes through this view; false past the cap. */
function spend(key: string, now = Date.now()): boolean {
  const kept = (recent.get(key) ?? []).filter((t) => now - t < 60_000);
  if (kept.length >= WRITE_CAPS.SERVER_PER_MINUTE) {
    recent.set(key, kept);
    return false;
  }
  kept.push(now);
  recent.set(key, kept);
  if (recent.size > 10_000) {
    for (const [k, v] of recent) if (!v.some((t) => now - t < 60_000)) recent.delete(k);
  }
  return true;
}

// ─── Re-check ────────────────────────────────────────────────────────────

type Checked = { ok: true; view: ViewMeta; principals: Principal[]; board?: string } | { ok: false; reason: string };

/** The bridge's trust decision, made again for this request. */
async function recheck(nestId: string, viewer: Principal, via: Via): Promise<Checked> {
  const killSwitch = viewDataKillSwitch() || viewWritesKillSwitch();
  if (killSwitch) return { ok: false, reason: "kill_switch" };
  if ((await getApprovedVersion(nestId, via.view.id)) !== via.view.version) return { ok: false, reason: "view_changed" };
  let view: ViewMeta | null;
  try {
    view = (await readViewVersion(nestId, via.view.id, via.view.version)).meta;
  } catch {
    view = null;
  }
  if (!view) return { ok: false, reason: "view_changed" };
  const html = findHtmlBlock(view, via.html);
  const deps = createViewDeps();
  const artifact = html ? await deps.resolveRef(nestId, html.ref).catch(() => null) : null;
  if (!html || !artifact || artifact.id !== via.artifact.id || !(declaredWriteTo(view).get(via.html) ?? []).includes(via.data)) {
    return { ok: false, reason: "not_a_target" };
  }
  const blocks = servedBlocks(view);
  const i = blocks.findIndex((b, j) => blockIdOf(b, j) === via.data);
  const data = i >= 0 && blockKindOf(blocks[i]) === "data" ? (blocks[i].data as Record<string, unknown>) : null;
  if (!data || typeof data.select !== "string") return { ok: false, reason: "not_a_target" };
  if ((await getApprovedVersion(nestId, via.artifact.id)) !== via.artifact.version) return { ok: false, reason: "artifact_changed" };
  const viewAuthors = await listVersionAuthors(nestId, via.view.id, via.view.version);
  const artAuthors = await listVersionAuthors(nestId, via.artifact.id, via.artifact.version);
  const authorsIncomplete = viewAuthors === null || artAuthors === null;
  const authors = authorsIncomplete ? [] : await authorInfos(nestId, [...viewAuthors!, ...artAuthors!]);
  const trust = decideWriteTrust({ killSwitch, viewApproved: true, artifactApproved: true, authors, authorsIncomplete });
  if (!trust.ok) return trust;
  const scope = decideDataTrust({ stewardship: false, viewApproved: true, artifactApproved: true, viewer, authors, killSwitch });
  if (!scope.ok) return scope;
  return {
    ok: true,
    view,
    principals: scope.principals,
    ...(typeof data.board === "string" && data.board ? { board: data.board } : {}),
  };
}

const refuse = (reason: string) => ({ error: "view_write_refused", reason });

export const viewWriteGuard: MiddlewareHandler<AuthEnv> = async (c, next) => {
  const raw = c.req.header("X-CN-Via-View");
  if (raw === undefined || c.req.method === "GET" || c.req.method === "HEAD") return next();
  const m = /^\/nests\/([^/]+)(\/.*)?$/.exec(c.req.path);
  if (!m) return next();
  const nestId = decodeURIComponent(m[1]);
  const userId = c.get("userId");
  if (await isServerAdminOnly(nestId, userId)) return c.json({ error: "Not found" }, 404);
  let rest = "";
  try {
    rest = decodeURIComponent(m[2] ?? "");
  } catch {
    rest = "";
  }
  const write = kindOf(c.req.method, rest);
  if (!write) return c.json(refuse("not_a_view_write"), 403);
  const via = parseViaHeader(raw);
  if (!via) return c.json(refuse("bad_header"), 403);
  const viewer = await viewerPrincipal(nestId, userId);
  const checked = await recheck(nestId, viewer, via);
  if (!checked.ok) return c.json(refuse(checked.reason), 403);
  if (write.kind === "rank" && write.id !== checked.board) return c.json(refuse("not_a_target"), 403);
  const rankTask =
    write.kind === "rank" ? ((await c.req.json().catch(() => null)) as { task?: unknown } | null)?.task : undefined;
  // The header narrows what may be written: an existing task must be one of
  // the data block's rows, read as viewer ∩ authors.
  const target = write.kind === "rank" ? rankTask : write.kind === "create" ? undefined : write.id;
  // A rank body without a task is left to the route's own 400.
  if (typeof target === "string") {
    const row = await taskRowFor(checked.view, via.data, target, nestId, checked.principals, createViewDeps()).catch(() => null);
    if (!row) {
      // One the viewer can't read stays a 404, as without the header.
      const readable = await callerCanReadNode(nestId, target, userId);
      return readable ? c.json(refuse("not_a_row"), 403) : c.json({ error: "Not found" }, 404);
    }
  }
  if (!spend(`${userId}\n${nestId}\n${via.view.id}`)) return c.json({ error: "rate_limited" }, 429);
  c.set("viaView", raw);

  await next();

  if (write.kind === "comment" || c.res.status < 200 || c.res.status >= 300) return;
  if (!(c.res.headers.get("content-type") ?? "").includes("application/json")) return;
  const body = (await c.res.clone().json().catch(() => null)) as Record<string, any> | null;
  if (!body) return;
  const taskId = write.kind === "rank" ? rankTask : body.node?.id;
  if (typeof taskId !== "string") return;
  const row = await taskRowFor(checked.view, via.data, taskId, nestId, checked.principals, createViewDeps()).catch(() => null);
  const headers = new Headers(c.res.headers);
  headers.delete("content-length");
  c.res = new Response(JSON.stringify({ ...body, row }), { status: c.res.status, headers });
};
