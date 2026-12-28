/**
 * View write-back — a view's html block may change rows of a table the view
 * shows, as the VIEWER, through the normal governed write path.
 *
 * Opt-in is a layout field: `{ id: "h", html: { ref, data_from, write_to: ["d"] } }`
 * where each `write_to` entry names a `data` block (bound to a table node).
 * Being part of the layout, it changes only through an approved view version.
 *
 * The flow, end to end:
 *   frame ── postMessage({type:"nest-write", block:"d", ops, base_version?, id?}) ──▶ view page
 *   view page (WRITE_BRIDGE_JS) ── POST /nests/:n/nodes/<table>/rows (viewer's session) ──▶ server
 *   view page ── postMessage({type:"nest-write-result", …}) ──▶ that frame
 *
 * The frame never touches the network: its CSP keeps `connect-src 'none'`.
 * The view page — which otherwise runs no script at all — gets exactly one
 * script, this bridge, pinned by hash in its CSP, plus `connect-src 'self'`.
 * Only pages that have at least one trusted write target get it; every other
 * view page is served byte-for-byte as before.
 *
 * Trust (decideWriteTrust): the bridge is offered for an html block only when
 * the served view version is approved, the artifact has an approved version
 * (the one its frame serves), and every author of both chains is a real,
 * current member with write access — so code nobody with write access wrote
 * or reviewed can't make a writer's browser write. Permissions on the write
 * itself are the viewer's, checked by the server on every request.
 */
import { createHash, randomBytes } from "crypto";
import type { ViewBlock, ViewMeta } from "@promptowl/contextnest-engine";

type HtmlBlock = Extract<ViewBlock, { html: unknown }>;
import { blockIdOf, blockKindOf, normalizeDataFrom, servedBlocks, type AuthorInfo, type ResolvedBlock } from "./core.js";
import { ROW_OPS_CAPS } from "../tables/row-ops.js";
import { config } from "../config.js";

/** Per-message and per-page limits the bridge enforces before any request,
 *  and the server's own cap on writes through one view. */
export const WRITE_CAPS = {
  /** Same cap the endpoint enforces. */
  MAX_OPS: ROW_OPS_CAPS.MAX_OPS,
  /** A task target takes one op per message: each is its own request. */
  MAX_TASK_OPS: 1,
  /** Serialized request body. */
  MAX_MESSAGE_BYTES: 65536,
  /** Requests per page (every frame together) per rolling minute. */
  MAX_WRITES_PER_MINUTE: 20,
  /** Writes per person per view per rolling minute, counted by the server. */
  SERVER_PER_MINUTE: 60,
} as const;

/** `CN_VIEW_WRITES=off` removes every write bridge (`CN_VIEW_DATA=off` does too). */
export function viewWritesKillSwitch(): boolean {
  return config.CN_VIEW_WRITES_OFF;
}

/** html block id → its `write_to` (ordered, de-duplicated), for the served
 *  html blocks that declare a non-empty one. */
export function declaredWriteTo(view: ViewMeta): Map<string, string[]> {
  const out = new Map<string, string[]>();
  servedBlocks(view).forEach((b, i) => {
    if (blockKindOf(b) !== "html") return;
    const ids = normalizeDataFrom((b.html as HtmlBlock["html"] | undefined)?.write_to);
    if (ids.length) out.set(blockIdOf(b, i), ids);
  });
  return out;
}

/** A task-bound data block as a write target (the bridge's config). */
export interface TaskTarget {
  kind: "tasks";
  /** `/nests/<nest>/nodes/` — a task's URL is this plus its id. */
  nodes: string;
  /** `/nests/<nest>/boards/<board>/rank`, when the block has a board. */
  rank?: string;
  /** X-CN-Via-View for every request through this target. */
  via: string;
  /** The rows the frame was given: the only tasks it may name. */
  ids: string[];
  /** Parents it may set besides the rows: the rows' own (readable) parents. */
  parents: string[];
  /** `body` was among the block's fields. */
  body_editable: boolean;
  /** Row id → the rank key it sits under (board only). */
  rank_keys?: Record<string, string>;
}

export type WriteTarget = string | TaskTarget;

/** The view and artifact a write goes through, and the two block ids. */
export interface Via {
  view: { id: string; version: number };
  artifact: { id: string; version: number };
  html: string;
  data: string;
}

const pathOf = (id: string) => id.split("/").map(encodeURIComponent).join("/");

/** One `<id>@<version>` part, the id's segments URI-encoded: encodeURIComponent's
 *  output alphabet plus the `/` between segments. */
const VIA_PART = /^([A-Za-z0-9%._~!*'()-][A-Za-z0-9%._~!*'()\/-]*)@(\d+)$/;
const VIA_BLOCK = /^[A-Za-z0-9_-]{1,64}$/;

/** `<view>@<ver>;<artifact>@<ver>;<html block>;<data block>`, each id's
 *  segments URI-encoded so the value is header-safe (printable ASCII) for any
 *  id; a plain id reads as itself. */
export function viaHeader(
  view: { id: string; version: number },
  artifact: { id: string; version: number },
  html: string,
  data: string,
): string {
  return `${pathOf(view.id)}@${view.version};${pathOf(artifact.id)}@${artifact.version};${encodeURIComponent(html)};${encodeURIComponent(data)}`;
}

const decodeId = (raw: string): string | null => {
  try {
    const id = decodeURIComponent(raw);
    // eslint-disable-next-line no-control-regex
    return id && !id.includes("..") && !/[\u0000-\u001f\u007f]/.test(id) ? id : null;
  } catch {
    return null;
  }
};

/** The header back, or null when it is not exactly that shape. */
export function parseViaHeader(raw: string | undefined | null): Via | null {
  if (typeof raw !== "string" || raw.length > 2048) return null;
  const parts = raw.split(";");
  if (parts.length !== 4) return null;
  const v = VIA_PART.exec(parts[0]);
  const a = VIA_PART.exec(parts[1]);
  if (!v || !a || !VIA_BLOCK.test(parts[2]) || !VIA_BLOCK.test(parts[3])) return null;
  const viewId = decodeId(v[1]);
  const artifactId = decodeId(a[1]);
  if (!viewId || !artifactId) return null;
  return {
    view: { id: viewId, version: Number(v[2]) },
    artifact: { id: artifactId, version: Number(a[2]) },
    html: parts[2],
    data: parts[3],
  };
}

/**
 * The `write_to` ids that name a `data` block resolved (for the viewer) to a
 * table (its rows URL) or to tasks (a TaskTarget). Anything else is dropped.
 */
export function writeTargets(
  writeTo: string[],
  resolved: ResolvedBlock[],
  at: { nestId: string; via: (dataBlock: string) => string },
): Record<string, WriteTarget> {
  const out: Record<string, WriteTarget> = {};
  for (const id of writeTo) {
    const b = resolved.find((r) => r.id === id);
    if (!b || !b.ok || b.kind !== "data") continue;
    if (b.task) {
      out[id] = {
        kind: "tasks",
        nodes: `/nests/${encodeURIComponent(at.nestId)}/nodes/`,
        ...(b.task.board ? { rank: `/nests/${encodeURIComponent(at.nestId)}/boards/${encodeURIComponent(b.task.board)}/rank` } : {}),
        via: at.via(id),
        ids: [...b.task.ids],
        parents: b.task.parents.filter((x) => !b.task!.ids.includes(x)),
        body_editable: b.task.fields.includes("body"),
        ...(b.task.rankKeys ? { rank_keys: { ...b.task.rankKeys } } : {}),
      };
      continue;
    }
    const table = b.sources?.[0];
    if (table) out[id] = rowsUrl(at.nestId, table);
  }
  return out;
}

/** The task rows an html block's frame may open: every row of the task
 *  blocks it reads. */
export function openIds(dataFrom: string[], resolved: ResolvedBlock[]): string[] {
  const ids = new Set<string>();
  for (const id of dataFrom) {
    const b = resolved.find((r) => r.id === id);
    if (b && b.ok && b.kind === "data" && b.task) for (const x of b.task.ids) ids.add(x);
  }
  return [...ids];
}

const WRITERS = new Set(["write", "admin", "owner"]);

export type WriteTrust = { ok: true } | { ok: false; reason: string };

/** Whether an html block's code may ask a viewer's browser to write. Pure;
 *  the first failure refuses. */
export function decideWriteTrust(i: {
  killSwitch: boolean;
  viewApproved: boolean;
  artifactApproved: boolean;
  authors: AuthorInfo[];
  authorsIncomplete: boolean;
}): WriteTrust {
  if (i.killSwitch) return { ok: false, reason: "kill_switch" };
  if (!i.viewApproved) return { ok: false, reason: "view_not_approved" };
  if (!i.artifactApproved) return { ok: false, reason: "artifact_not_approved" };
  if (i.authorsIncomplete) return { ok: false, reason: "authors_incomplete" };
  if (i.authors.length === 0) return { ok: false, reason: "no_authors" };
  for (const a of i.authors) {
    if (!a.email || a.isSystem || a.email.startsWith("system:")) return { ok: false, reason: "system_or_empty_author" };
    if (!a.userId) return { ok: false, reason: "unknown_author" };
    if (a.approvedOnly || !WRITERS.has(a.nestPermission)) return { ok: false, reason: "author_cannot_write" };
  }
  return { ok: true };
}

/** `/nests/:nestId/nodes/<table id>/rows` — the only URL a bridge calls. */
export function rowsUrl(nestId: string, tableId: string): string {
  return `/nests/${encodeURIComponent(nestId)}/nodes/${pathOf(tableId)}/rows`;
}

/** html block id → its frame token, its write targets, and the rows it may open. */
export type WriteFrames = Record<
  string,
  { token: string; targets: Record<string, WriteTarget>; open?: { base: string; ids: string[] } }
>;

/** A frame token: 18 random bytes, base64url (24 chars). */
export function mintFrameToken(): string {
  return randomBytes(18).toString("base64url");
}
export const FRAME_TOKEN_RE = /^[A-Za-z0-9_-]{24}$/;

/** The element a write frame's artifact reads its token from:
 *  `JSON.parse(document.getElementById("nest-write-token").textContent)`. */
export function frameTokenTag(token: string): string {
  if (!FRAME_TOKEN_RE.test(token)) throw new Error("invalid frame token");
  return `<script type="application/json" id="nest-write-token">"${token}"</script>`;
}

const LS = new RegExp(String.fromCharCode(0x2028), "g");
const PS = new RegExp(String.fromCharCode(0x2029), "g");

/** The inert JSON the bridge reads, escaped to stay inside its <script>. */
export function writeConfigJson(frames: WriteFrames): string {
  const cfg = {
    v: 1,
    caps: {
      maxOps: WRITE_CAPS.MAX_OPS,
      maxTaskOps: WRITE_CAPS.MAX_TASK_OPS,
      maxBytes: WRITE_CAPS.MAX_MESSAGE_BYTES,
      perMinute: WRITE_CAPS.MAX_WRITES_PER_MINUTE,
    },
    frames,
  };
  return inertJson(cfg);
}

/** html block id → for frames the trust rule kept from writing: the message
 *  their writes get, and the rows they may open — only rows the frame was
 *  shown, none when its data was withheld (no token: opening is reading, and
 *  the row's page checks access itself). */
export type ReadOnlyFrames = Record<string, { message: string; open?: { base: string; ids: string[] } }>;

/** The read-only answerer's config: which frames it answers, and what each
 *  may open. Same escaping as the write config. */
export function readOnlyConfigJson(frames: ReadOnlyFrames): string {
  return inertJson({ v: 1, frames });
}

function inertJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(LS, "\\u2028")
    .replace(PS, "\\u2029");
}

/**
 * The bridge. Plain ES5, no dependencies, no string built from message data
 * ever reaches the method, credentials or headers; a URL gains message data
 * only as a task id found (by strict equality) in the server's own list.
 * Tests execute this exact text (test/views-write-bridge.test.ts,
 * test/tracker0/bridge.test.ts).
 *
 *  - Accepts only `event.source` === the contentWindow of one of this page's
 *    `iframe[data-cn-block]` elements, from origin "null" (the frames are
 *    sandboxed without allow-same-origin, so their origin is opaque).
 *  - The frame's block id is read from that element, never from the message.
 *  - The target must be in that block's write_to (the server-rendered config).
 *  - The message must carry that frame's token. The window handle survives a
 *    navigation of the frame (to any same-origin page, e.g. another
 *    artifact's /hosted), so the handle alone is not the frame's document:
 *    the token is minted per page serve, reaches only the frame document the
 *    server served for that block (and only when it serves the artifact
 *    version the page checked), and never leaves the browser.
 *  - Task ops (create, update, move, comment) and nest-open need a user
 *    gesture in progress (`navigator.userActivation.isActive`): an app can't
 *    write or navigate on load. One op per message; every task and parent
 *    named must be one the frame was given; a rank move names only rows,
 *    under the row's own rank key. Each request carries X-CN-Via-View, which
 *    the server re-checks (viewWriteGuard).
 *  - Caps: ops count, body size, one request in flight per frame, a rolling
 *    per-minute budget for the whole page.
 *  - Replies to the source window only. Its origin is opaque, so the target
 *    origin can only be "*"; a task reply carries the written row as the
 *    frame already sees it (projected to the block's fields), nothing more.
 *  - nest-open sends the top window to the app's page for one of the rows,
 *    or this page's own window when top is another origin.
 */
/** What an app is told when the trust rule keeps its frame from writing, by
 *  reason. Plain words, no names. The authors message is also the bridge's
 *  default: it holds for every reason but an unapproved page. */
const READ_ONLY_AUTHORS =
  "This app can't save changes here: someone who wrote its view or its page can't write in this nest. " +
  "A nest owner or admin can give them write access again, or an editor can rebuild the app as a new page. " +
  "You can still read what it shows.";
// No "you can still read": an unapproved page is shown no rows.
const READ_ONLY_UNAPPROVED =
  "This app can't save changes here: its page has no approved version yet. It can save once the page is approved.";
/** What a frame's nest-open for a row it wasn't shown gets. */
export const NOT_OPENABLE_MESSAGE = "This app can only open tasks it shows.";
export const READ_ONLY_MESSAGE = READ_ONLY_AUTHORS;

export function readOnlyMessage(reason: string): string {
  return reason === "artifact_not_approved" || reason === "view_not_approved" ? READ_ONLY_UNAPPROVED : READ_ONLY_AUTHORS;
}

export const WRITE_BRIDGE_JS = [
  "(function(){",
  '"use strict";',
  // cfg: the frames that may write. ro: the frames the trust rule kept from
  // writing; their writes get read_only at once, and their opens (reading)
  // still work, without a token. Neither: no script at all is served.
  "function conf(n){var e=document.getElementById(n);if(!e)return null;try{var c=JSON.parse(e.textContent||\"\");}catch(x){return false;}return(c&&typeof c===\"object\"&&c.frames&&typeof c.frames===\"object\")?c:false;}",
  'var cfg=conf("cn-write-config");var ro=conf("cn-read-only");',
  "if(cfg===false||ro===false||(cfg&&!cfg.caps)||(!cfg&&!ro))return;",
  `var RO=${JSON.stringify(READ_ONLY_MESSAGE)};var NOM=${JSON.stringify(NOT_OPENABLE_MESSAGE)};`,
  "var own=Object.prototype.hasOwnProperty;var state={};var times=[];",
  "function frameOf(src){var l=document.querySelectorAll(\"iframe[data-cn-block]\");for(var i=0;i<l.length;i++){if(l[i].contentWindow===src)return l[i];}return null;}",
  "function send(win,out){try{win.postMessage(out,\"*\");}catch(e){}}",
  "function reply(win,id,out){out.type=\"nest-write-result\";if(id!==undefined)out.id=id;send(win,out);}",
  "function pick(j,out,keys){for(var i=0;i<keys.length;i++){var k=keys[i];if(j&&own.call(j,k))out[k]=j[k];}}",
  "function has(l,x){if(!Array.isArray(l)||typeof x!==\"string\")return false;for(var i=0;i<l.length;i++){if(l[i]===x)return true;}return false;}",
  "function isObj(x){return !!x&&typeof x===\"object\"&&!Array.isArray(x);}",
  "function gesture(){try{var u=navigator.userActivation;return !!(u&&u.isActive);}catch(e){return false;}}",
  "function enc(id){var p=id.split(\"/\");for(var i=0;i<p.length;i++)p[i]=encodeURIComponent(p[i]);return p.join(\"/\");}",
  "function spend(){var now=Date.now();var kept=[];for(var i=0;i<times.length;i++){if(now-times[i]<60000)kept.push(times[i]);}times=kept;if(times.length>=cfg.caps.perMinute)return false;times.push(now);return true;}",
  "var SET=[\"title\",\"tags\",\"assignee\",\"due\",\"priority\",\"parent\",\"fields\"];var BAD={error:\"bad_request\"};var NW={error:\"not_writable\"};",
  // A task op → {method, url, body} or {error}.
  "function taskReq(t,m){",
  "if(!Array.isArray(m.ops)||m.ops.length===0)return BAD;",
  "if(m.ops.length>cfg.caps.maxTaskOps)return{error:\"too_many_ops\"};",
  "var op=m.ops[0];if(!isObj(op))return BAD;var k=op.op;",
  "var bv=(typeof m.base_version===\"number\"&&m.base_version>=0&&m.base_version%1===0)?m.base_version:null;",
  "if(k!==\"create\"&&k!==\"update\"&&k!==\"move\"&&k!==\"comment\")return BAD;",
  "if(k!==\"create\"&&!has(t.ids,op.task))return NW;",
  "if(k===\"comment\"){if(typeof op.body!==\"string\"||!op.body.trim())return BAD;return{op:k,method:\"POST\",url:t.nodes+enc(op.task)+\"/annotations\",body:{body:op.body}};}",
  "if(k!==\"create\"&&bv===null)return BAD;",
  "if(k===\"move\"){var hs=own.call(op,\"stage\"),hr=own.call(op,\"rank\");if(hs===hr)return BAD;",
  "if(hs){if(typeof op.stage!==\"string\"||!op.stage)return BAD;return{op:k,method:\"PATCH\",url:t.nodes+enc(op.task),body:{stage:op.stage,base_version:bv,submit_review:true}};}",
  "if(typeof t.rank!==\"string\")return{error:\"no_board\"};var r=op.rank;if(!isObj(r)||typeof r.key!==\"string\"||!Array.isArray(r.order)||r.order.length===0)return BAD;",
  "for(var i=0;i<r.order.length;i++){if(!has(t.ids,r.order[i]))return NW;}",
  "if(!isObj(t.rank_keys)||!own.call(t.rank_keys,op.task)||t.rank_keys[op.task]!==r.key)return NW;",
  "return{op:k,method:\"POST\",url:t.rank,body:{key:r.key,order:r.order.slice(),task:op.task,base_version:bv}};}",
  "var s=op.set;if(!isObj(s))return BAD;var b={};",
  "for(var j=0;j<SET.length;j++){if(own.call(s,SET[j]))b[SET[j]]=s[SET[j]];}",
  "if(own.call(s,\"body\")){if(typeof s.body!==\"string\"||(k===\"update\"&&t.body_editable!==true))return BAD;b.content=s.body;}",
  "if(own.call(b,\"tags\")){if(!Array.isArray(b.tags))return BAD;for(var g=0;g<b.tags.length;g++){if(typeof b.tags[g]!==\"string\")return BAD;if(b.tags[g].replace(/^#+/,\"\").toLowerCase().indexOf(\"ticket:\")===0)return BAD;}}",
  "if(own.call(b,\"parent\")&&b.parent!==null&&b.parent!==\"\"&&!has(t.ids,b.parent)&&!has(t.parents,b.parent))return NW;",
  // A create may name its folder (POST /nodes checks it); an update never moves a task.
  "if(k===\"create\"){if(own.call(s,\"folder\")){if(typeof s.folder!==\"string\")return BAD;b.folder=s.folder;}b.type=\"task\";return{op:k,method:\"POST\",url:t.nodes.slice(0,-1),body:b};}",
  "var n=0;for(var x in b){if(own.call(b,x))n++;}if(n===0)return BAD;",
  "b.base_version=bv;b.submit_review=true;return{op:k,method:\"PATCH\",url:t.nodes+enc(op.task),body:b};}",
  // nest-open
  "function openNode(m,src,fr){var id=(typeof m.id===\"string\"&&m.id.length<=64)?m.id:undefined;var node=typeof m.node===\"string\"?m.node:null;",
  "function done(out){out.type=\"nest-open-result\";if(id!==undefined)out.id=id;out.node=node;send(src,out);}",
  "function no(){return{ok:false,error:\"not_openable\",message:NOM};}",
  "if(!fr||!isObj(fr.open))return done(no());",
  "if(!fr.readOnly&&(typeof fr.token!==\"string\"||m.token!==fr.token))return done({ok:false,error:\"bad_token\"});",
  "if(!gesture())return done({ok:false,error:\"no_gesture\"});",
  "if(!has(fr.open.ids,node)||typeof fr.open.base!==\"string\")return done(no());",
  // Top on another origin (the app embedded elsewhere) refuses; the page's
  // own window opens the row instead (PRD 4.4).
  "var url=fr.open.base+encodeURIComponent(node);try{top.location.assign(url);}catch(e){try{location.assign(url);}catch(e2){return done({ok:false,error:\"not_openable\"});}}",
  "done({ok:true});}",
  'window.addEventListener("message",function(ev){',
  "var m=ev.data;if(!m||typeof m!==\"object\"||(m.type!==\"nest-write\"&&m.type!==\"nest-open\"))return;",
  "if(!ev.source||ev.origin!==\"null\")return;",
  "var f=frameOf(ev.source);if(!f)return;",
  "var src=ev.source;var hid=f.getAttribute(\"data-cn-block\");",
  "var fr=(cfg&&hid!==null&&own.call(cfg.frames,hid))?cfg.frames[hid]:null;",
  "var rf=(!fr&&ro&&hid!==null&&own.call(ro.frames,hid))?ro.frames[hid]:null;",
  "if(rf){if(m.type===\"nest-open\")return openNode(m,src,{readOnly:true,open:rf.open});",
  "return reply(src,(typeof m.id===\"string\"&&m.id.length<=64)?m.id:undefined,{ok:false,error:\"read_only\",message:typeof rf.message===\"string\"?rf.message:RO});}",
  "if(!cfg)return;",
  "if(m.type===\"nest-open\")return openNode(m,src,fr);",
  "var id=(typeof m.id===\"string\"&&m.id.length<=64)?m.id:undefined;",
  "var blk=typeof m.block===\"string\"?m.block:null;var targets=fr&&fr.targets;",
  "var tg=(blk!==null&&targets&&own.call(targets,blk))?targets[blk]:null;",
  "var task=isObj(tg)&&tg.kind===\"tasks\"&&typeof tg.nodes===\"string\"?tg:null;",
  "if(!task&&typeof tg!==\"string\")return reply(src,id,{ok:false,block:blk,error:\"not_writable\"});",
  "if(typeof fr.token!==\"string\"||m.token!==fr.token)return reply(src,id,{ok:false,block:blk,error:\"bad_token\"});",
  "var req;",
  "if(task){if(!gesture())return reply(src,id,{ok:false,block:blk,error:\"no_gesture\"});",
  "req=taskReq(task,m);if(req.error){var bad={ok:false,block:blk,error:req.error};if(m.ops&&m.ops[0]&&typeof m.ops[0].op===\"string\")bad.op=m.ops[0].op;return reply(src,id,bad);}}",
  "else{",
  "if(!Array.isArray(m.ops)||m.ops.length===0)return reply(src,id,{ok:false,block:blk,error:\"bad_request\"});",
  "if(m.ops.length>cfg.caps.maxOps)return reply(src,id,{ok:false,block:blk,error:\"too_many_ops\"});",
  "var payload={ops:m.ops};",
  "if(typeof m.base_version===\"number\"&&m.base_version>=0&&m.base_version%1===0)payload.base_version=m.base_version;",
  "payload.submit_review=true;req={method:\"POST\",url:tg,body:payload};}",
  "var body;try{body=JSON.stringify(req.body);}catch(e){return reply(src,id,{ok:false,block:blk,error:\"bad_request\"});}",
  "var size=typeof body===\"string\"?(typeof TextEncoder===\"function\"?new TextEncoder().encode(body).length:body.length*3):Infinity;",
  "if(size>cfg.caps.maxBytes)return reply(src,id,{ok:false,block:blk,error:\"too_large\"});",
  "var st=own.call(state,hid)?state[hid]:(state[hid]={busy:false});",
  "if(st.busy)return reply(src,id,{ok:false,block:blk,error:\"busy\"});",
  "if(!spend())return reply(src,id,{ok:false,block:blk,error:\"rate_limited\"});",
  "st.busy=true;",
  "var headers={\"Content-Type\":\"application/json\"};if(task)headers[\"X-CN-Via-View\"]=task.via;",
  "var named=task&&req.op!==\"create\"?m.ops[0].task:undefined;",
  "fetch(req.url,{method:req.method,credentials:\"same-origin\",headers:headers,body:body,cache:\"no-store\",redirect:\"error\"})",
  ".then(function(r){return r.json().then(function(j){return{s:r.status,j:j};},function(){return{s:r.status,j:null};});})",
  ".then(function(res){st.busy=false;var ok=res.s>=200&&res.s<300;var j=isObj(res.j)?res.j:null;var out={ok:ok,block:blk,status:res.s};",
  "if(task){out.op=req.op;var tid=named;if(req.op===\"create\"&&j&&isObj(j.node)&&typeof j.node.id===\"string\")tid=j.node.id;if(tid!==undefined)out.task=tid;",
  "if(ok){pick(j,out,[\"state\",\"version\",\"review_id\",\"row\"]);if(out.version===undefined&&j&&isObj(j.node)&&typeof j.node.version===\"number\")out.version=j.node.version;if(out.state===undefined&&j&&isObj(j.node)&&typeof j.node.status===\"string\")out.state=j.node.status===\"published\"?\"published\":\"draft\";",
  "if(j&&typeof j.comment_id===\"string\")out.comment_id=j.comment_id;",
  "if(req.op===\"create\"&&typeof tid===\"string\"&&!has(task.ids,tid)){task.ids.push(tid);if(isObj(fr.open)&&Array.isArray(fr.open.ids)&&!has(fr.open.ids,tid))fr.open.ids.push(tid);}",
  "if(typeof tid===\"string\"&&isObj(out.row)&&typeof out.row.rank_key===\"string\"&&typeof task.rank===\"string\"){if(!isObj(task.rank_keys))task.rank_keys={};task.rank_keys[tid]=out.row.rank_key;}}}",
  "else if(ok){pick(j,out,[\"state\",\"version\",\"review_id\",\"applied\",\"unchanged\"]);}",
  "if(!ok){out.error=(j&&typeof j.error===\"string\")?j.error:\"write_failed\";if(j&&typeof j.current_version===\"number\")out.current_version=j.current_version;if(j&&typeof j.reason===\"string\")out.reason=j.reason;if(j&&typeof j.message===\"string\")out.message=j.message;else if(req.op===\"create\"&&(!req.body.title||!req.body.content))out.message=\"A new task needs set.title and set.body.\";}",
  "reply(src,id,out);},function(){st.busy=false;reply(src,id,{ok:false,block:blk,error:\"network_error\"});});",
  "});",
  "})();",
].join("");

let hashCache: string | null = null;
/** `'sha256-…'` of WRITE_BRIDGE_JS, for the page's script-src. */
export function writeBridgeCspHash(): string {
  hashCache ??= `'sha256-${createHash("sha256").update(WRITE_BRIDGE_JS, "utf8").digest("base64")}'`;
  return hashCache;
}

/** The view page CSP with the bridge allowed: `script-src` names only the
 *  bridge's hash, and `connect-src 'self'` lets it reach the write routes.
 *  Everything else in the page policy is kept; `frame-ancestors` comes from
 *  the global guard (app.ts): 'self' plus the deployment's FRAME_ANCESTORS. */
export function withWriteBridge(pageCsp: string, connect = true): string {
  const parts = pageCsp.split("; ").map((d) => (d.startsWith("script-src ") ? `script-src ${writeBridgeCspHash()}` : d));
  const at = parts.findIndex((d) => d.startsWith("frame-src "));
  // A page that only answers read_only never fetches.
  if (connect) parts.splice(at >= 0 ? at + 1 : parts.length, 0, "connect-src 'self'");
  return parts.join("; ");
}
