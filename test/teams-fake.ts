/**
 * PO-1050: an in-process fake of Microsoft Teams for the Teams adapter tests.
 * Fake Teams only (Misha, 2026-12-22): nothing here talks to a real Microsoft
 * service. It is installed as the global `fetch`; every host it doesn't know
 * is a network-guard failure, recorded in `netCalls`.
 *
 * What it answers (REST, no SDK — the endpoints the adapter is expected to use):
 *
 *   Bot Framework token check (AC-TMS-01)
 *     GET  https://login.botframework.com/v1/.well-known/openidconfiguration
 *     GET  https://login.botframework.com/v1/.well-known/keys        (JWKS, with `endorsements`)
 *   Outbound bot token (single-tenant bot: the tenant's token endpoint)
 *     POST https://login.microsoftonline.com/<tenant>/oauth2/v2.0/token
 *   Bot Connector, under the activity's serviceUrl (SERVICE_URL)
 *     POST   v3/conversations                                         (open a 1:1)
 *     POST   v3/conversations/<conv>/activities[/<replyToId>]         (post; a thread reply
 *            is either conv "<channel>;messageid=<root>" or the /<replyToId> form)
 *     PUT    v3/conversations/<conv>/activities/<activityId>          (update in place)
 *     DELETE v3/conversations/<conv>/activities/<activityId>
 *     GET    v3/conversations/<team or channel>/pagedmembers          (team roster)
 *     GET    v3/conversations/<team or channel>/members[/<id>]
 *     GET    v3/teams/<teamId>  and  v3/teams/<teamId>/conversations  (team + its channels)
 *   Microsoft Graph v1.0
 *     GET teams/<group>/channels/<channel>                            (membershipType)
 *     GET teams/<group>/channels/<channel>/members
 *     GET teams/<group>/channels/<channel>/messages[/<id>[/replies]]  (recorded in graphMessageReads)
 *     GET users/<aadObjectId>
 *
 * Identity convention the tests assume: a Teams person's surface_user_id is
 * their `aadObjectId` (AC-TMS-03 links the admin's aadObjectId). Activities
 * carry both `from.id` ("29:…") and `from.aadObjectId`.
 */
import { createSign, generateKeyPairSync, randomUUID, type KeyObject } from "crypto";

export const APP_ID = "0f1e2d3c-0000-4000-8000-00000000a11d";
export const APP_PASSWORD = "teams-app-password-SECRET";
export const TENANT = "11111111-acme-4000-8000-000000000001";
export const OTHER_TENANT = "99999999-else-4000-8000-000000000009";
export const SERVICE_URL = "https://smba.trafficmanager.net/amer/";
export const BOT_ID = `28:${APP_ID}`;
export const BF_ISSUER = "https://api.botframework.com";
export const OPENID_URL = "https://login.botframework.com/v1/.well-known/openidconfiguration";
export const JWKS_URL = "https://login.botframework.com/v1/.well-known/keys";
export const GRAPH = "https://graph.microsoft.com/v1.0/";
export const ADAPTIVE = "application/vnd.microsoft.card.adaptive";

export interface TeamsPerson {
  /** Bot Framework id ("29:…"). */
  id: string;
  aadObjectId: string;
  name: string;
  email: string;
  userRole?: "user" | "guest";
  tenantId?: string;
}

export interface TeamsChannel {
  id: string;
  name: string;
  membershipType: "standard" | "private" | "shared";
  /** Private/shared channels have their own members; standard = the team roster. */
  members?: string[];
}

export interface TeamsTeam {
  id: string;
  aadGroupId: string;
  name: string;
  roster: string[]; // aadObjectIds
  channels: TeamsChannel[];
}

export interface PostedActivity {
  conversation: string;
  /** The thread the activity was posted into (root message id), if any. */
  threadRoot: string | null;
  activityId: string;
  activity: Record<string, any>;
}

export interface TeamsFake {
  fetch: typeof fetch;
  people: Map<string, TeamsPerson>; // by aadObjectId
  teams: Map<string, TeamsTeam>; // by team id
  /** Every outbound call, in order. */
  calls: Array<{ method: string; url: string; body: any }>;
  posted: PostedActivity[];
  updated: Array<{ conversation: string; activityId: string; activity: Record<string, any> }>;
  deleted: Array<{ conversation: string; activityId: string }>;
  tokens: Array<{ tenant: string; client_id: string; scope: string }>;
  /** Graph reads of channel messages (history / thread fetches). */
  graphMessageReads: string[];
  /** Messages a Graph thread fetch can return, by channel id. */
  channelMessages: Map<string, Array<{ id: string; replyToId: string | null; from: string; text: string; createdDateTime: string }>>;
  /** Hosts the fake doesn't serve that something tried to reach. */
  netCalls: string[];
  /** Make the next call whose URL matches fail with this HTTP status. */
  failNext: Array<{ match: RegExp; status: number }>;
  /** A valid Bot Framework JWT for the given activity (override any claim). */
  jwt(claims?: Record<string, unknown>, opts?: { key?: "good" | "unknown" | "unendorsed"; header?: Record<string, unknown> }): string;
  /** The team a channel (or team) id belongs to. */
  teamOf(channelId: string): TeamsTeam | undefined;
  person(aad: string): TeamsPerson;
}

function b64url(input: Buffer | string): string {
  return Buffer.from(input).toString("base64").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
}

function keyPair(kid: string) {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = publicKey.export({ format: "jwk" }) as Record<string, string>;
  return { kid, privateKey, jwk: { ...jwk, kid, kty: "RSA", use: "sig", alg: "RS256" } };
}

function signJwt(header: Record<string, unknown>, payload: Record<string, unknown>, key: KeyObject): string {
  const h = b64url(JSON.stringify(header));
  const p = b64url(JSON.stringify(payload));
  const s = createSign("RSA-SHA256").update(`${h}.${p}`).sign(key);
  return `${h}.${p}.${b64url(s)}`;
}

export function createTeamsFake(): TeamsFake {
  const good = keyPair("kid-good");
  const unendorsed = keyPair("kid-unendorsed");
  const unknown = keyPair("kid-unknown"); // never published
  const people = new Map<string, TeamsPerson>();
  const teams = new Map<string, TeamsTeam>();
  const calls: TeamsFake["calls"] = [];
  const posted: PostedActivity[] = [];
  const updated: TeamsFake["updated"] = [];
  const deleted: TeamsFake["deleted"] = [];
  const tokens: TeamsFake["tokens"] = [];
  const graphMessageReads: string[] = [];
  const channelMessages: TeamsFake["channelMessages"] = new Map();
  const netCalls: string[] = [];
  const failNext: TeamsFake["failNext"] = [];
  let seq = 0;

  const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });

  const teamOf = (conv: string): TeamsTeam | undefined => {
    const id = conv.split(";")[0];
    for (const t of teams.values()) if (t.id === id || t.aadGroupId === id || t.channels.some((c) => c.id === id)) return t;
    return undefined;
  };
  const person = (aad: string) => {
    const p = people.get(aad);
    if (!p) throw new Error(`teams fake: unknown person ${aad}`);
    return p;
  };
  const bfMember = (p: TeamsPerson) => ({
    id: p.id,
    name: p.name,
    aadObjectId: p.aadObjectId,
    email: p.email,
    userPrincipalName: p.email,
    tenantId: p.tenantId ?? TENANT,
    userRole: p.userRole ?? "user",
  });
  const membersOf = (conv: string): TeamsPerson[] => {
    const id = conv.split(";")[0];
    const team = teamOf(id);
    if (!team) return [];
    const ch = team.channels.find((c) => c.id === id);
    const ids = ch && ch.membershipType !== "standard" && ch.members ? ch.members : team.roster;
    return ids.map(person);
  };
  const threadOf = (conv: string, replyTo: string | null): string | null => {
    const m = /;messageid=([^;]+)$/.exec(conv);
    return m ? m[1] : replyTo;
  };

  async function fakeFetch(input: any, init?: any): Promise<Response> {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : String(input?.url ?? input);
    const method = String(init?.method ?? (typeof input === "object" && input?.method) ?? "GET").toUpperCase();
    let body: any = undefined;
    const raw = init?.body;
    if (typeof raw === "string") {
      try {
        body = JSON.parse(raw);
      } catch {
        body = Object.fromEntries(new URLSearchParams(raw));
      }
    } else if (raw instanceof URLSearchParams) body = Object.fromEntries(raw);
    calls.push({ method, url, body });

    const fail = failNext.findIndex((f) => f.match.test(url));
    if (fail >= 0) {
      const f = failNext.splice(fail, 1)[0];
      return json({ error: { code: "Fake", message: "fake failure" } }, f.status);
    }

    if (url === OPENID_URL) return json({ issuer: BF_ISSUER, jwks_uri: JWKS_URL, id_token_signing_alg_values_supported: ["RS256"] });
    if (url === JWKS_URL) {
      return json({
        keys: [
          { ...good.jwk, endorsements: ["msteams", "webchat"] },
          { ...unendorsed.jwk, endorsements: ["skype"] },
        ],
      });
    }

    const tok = /^https:\/\/login\.microsoftonline\.com\/([^/]+)\/oauth2\/v2\.0\/token$/.exec(url);
    if (tok && method === "POST") {
      const b = body ?? {};
      tokens.push({ tenant: tok[1], client_id: String(b.client_id ?? ""), scope: String(b.scope ?? "") });
      if (b.client_id !== APP_ID || b.client_secret !== APP_PASSWORD) return json({ error: "invalid_client" }, 401);
      return json({ token_type: "Bearer", expires_in: 3599, access_token: `fake-token-${tok[1]}-${String(b.scope ?? "").includes("graph") ? "graph" : "bot"}` });
    }

    if (url.startsWith(SERVICE_URL)) {
      const path = new URL(url).pathname.replace(/^\/amer\//, "");
      const parts = path.split("/").map((s) => decodeURIComponent(s));
      // v3/conversations
      if (parts[0] === "v3" && parts[1] === "conversations") {
        const conv = parts[2];
        if (!conv && method === "POST") {
          const user = body?.members?.[0]?.id ?? "unknown";
          return json({ id: `a:1on1-${user}` });
        }
        if (parts[3] === "activities") {
          if (method === "POST") {
            const replyTo = parts[4] ?? body?.replyToId ?? null;
            const id = `act-${++seq}`;
            posted.push({ conversation: conv, threadRoot: threadOf(conv, replyTo), activityId: id, activity: body ?? {} });
            return json({ id });
          }
          if (method === "PUT" && parts[4]) {
            updated.push({ conversation: conv, activityId: parts[4], activity: body ?? {} });
            return json({ id: parts[4] });
          }
          if (method === "DELETE" && parts[4]) {
            deleted.push({ conversation: conv, activityId: parts[4] });
            return new Response(null, { status: 200 });
          }
        }
        if (parts[3] === "pagedmembers" && method === "GET") {
          if (!teamOf(conv)) return json({ error: { code: "ConversationNotFound" } }, 404);
          return json({ members: membersOf(conv).map(bfMember) });
        }
        if (parts[3] === "members" && method === "GET") {
          if (!teamOf(conv)) return json({ error: { code: "ConversationNotFound" } }, 404);
          const list = membersOf(conv);
          if (parts[4]) {
            const m = list.find((p) => p.id === parts[4] || p.aadObjectId === parts[4]);
            return m ? json(bfMember(m)) : json({ error: { code: "MemberNotFoundInConversation" } }, 404);
          }
          return json(list.map(bfMember));
        }
      }
      if (parts[0] === "v3" && parts[1] === "teams" && method === "GET") {
        const t = teamOf(parts[2]);
        if (!t) return json({ error: { code: "NotFound" } }, 404);
        if (parts[3] === "conversations") return json({ conversations: t.channels.map((c) => ({ id: c.id, name: c.name })) });
        return json({ id: t.id, name: t.name, aadGroupId: t.aadGroupId });
      }
      return json({ error: { code: "BadSyntax", message: `fake bot connector: ${method} ${path}` } }, 400);
    }

    if (url.startsWith(GRAPH)) {
      const path = new URL(url).pathname.replace(/^\/v1\.0\//, "");
      const parts = path.split("/").map((s) => decodeURIComponent(s));
      if (parts[0] === "users" && parts[1]) {
        const p = people.get(parts[1]) ?? [...people.values()].find((x) => x.email === parts[1]);
        if (!p) return json({ error: { code: "Request_ResourceNotFound" } }, 404);
        return json({ id: p.aadObjectId, displayName: p.name, mail: p.email, userPrincipalName: p.email, userType: p.userRole === "guest" ? "Guest" : "Member" });
      }
      if (parts[0] === "teams" && parts[2] === "channels") {
        const team = teamOf(parts[1]);
        const ch = team?.channels.find((c) => c.id === parts[3]);
        if (!team || !ch) return json({ error: { code: "NotFound" } }, 404);
        if (!parts[4]) return json({ id: ch.id, displayName: ch.name, membershipType: ch.membershipType });
        if (parts[4] === "members") {
          return json({
            value: membersOf(ch.id).map((p) => ({
              userId: p.aadObjectId,
              displayName: p.name,
              email: p.email,
              tenantId: p.tenantId ?? TENANT,
              roles: p.userRole === "guest" ? ["guest"] : [],
            })),
          });
        }
        if (parts[4] === "messages") {
          graphMessageReads.push(url);
          const all = channelMessages.get(ch.id) ?? [];
          const shape = (m: (typeof all)[number]) => ({
            id: m.id,
            replyToId: m.replyToId,
            createdDateTime: m.createdDateTime,
            messageType: "message",
            from: { user: { id: m.from, displayName: people.get(m.from)?.name ?? m.from, tenantId: TENANT } },
            body: { contentType: "text", content: m.text },
          });
          if (!parts[5]) return json({ value: all.filter((m) => !m.replyToId).map(shape) });
          const root = all.find((m) => m.id === parts[5]);
          if (parts[6] === "replies") return json({ value: all.filter((m) => m.replyToId === parts[5]).map(shape) });
          return root ? json(shape(root)) : json({ error: { code: "NotFound" } }, 404);
        }
      }
      return json({ error: { code: "BadRequest", message: `fake graph: ${method} ${path}` } }, 400);
    }

    netCalls.push(url);
    throw new Error(`network guard: ${url}`);
  }

  return {
    fetch: fakeFetch as typeof fetch,
    people,
    teams,
    calls,
    posted,
    updated,
    deleted,
    tokens,
    graphMessageReads,
    channelMessages,
    netCalls,
    failNext,
    teamOf,
    person,
    jwt(claims = {}, opts = {}) {
      const now = Math.floor(Date.now() / 1000);
      const k = opts.key === "unknown" ? unknown : opts.key === "unendorsed" ? unendorsed : good;
      return signJwt(
        { alg: "RS256", typ: "JWT", kid: k.kid, ...(opts.header ?? {}) },
        { iss: BF_ISSUER, aud: APP_ID, serviceurl: SERVICE_URL, nbf: now - 60, iat: now - 60, exp: now + 3600, ...claims },
        k.privateKey,
      );
    },
  };
}

// ─── activity builders ───────────────────────────────────────────────────────

let actSeq = 1_703_000_000_000;
export const nextActivityId = () => String(++actSeq);

export interface ChannelRef {
  team: TeamsTeam;
  channelId: string;
}

function channelData(ref: ChannelRef, tenant = TENANT, extra: Record<string, unknown> = {}) {
  return {
    teamsChannelId: ref.channelId,
    teamsTeamId: ref.team.id,
    channel: { id: ref.channelId },
    team: { id: ref.team.id, name: ref.team.name, aadGroupId: ref.team.aadGroupId },
    tenant: { id: tenant },
    ...extra,
  };
}

function fromOf(p: TeamsPerson) {
  return { id: p.id, name: p.name, aadObjectId: p.aadObjectId };
}

/** A message posted in a team channel. `root` = the thread it replies in (omit for a new post). */
export function channelMessage(
  ref: ChannelRef,
  from: TeamsPerson,
  text: string,
  opts: { id?: string; root?: string | null; mentionBot?: boolean; tenant?: string; serviceUrl?: string; type?: string; extra?: Record<string, unknown> } = {},
): Record<string, any> {
  const id = opts.id ?? nextActivityId();
  const root = opts.root ?? id;
  const entities = opts.mentionBot ? [{ type: "mention", text: "<at>Nest</at>", mentioned: { id: BOT_ID, name: "Nest" } }] : [];
  return {
    type: opts.type ?? "message",
    id,
    timestamp: new Date().toISOString(),
    serviceUrl: opts.serviceUrl ?? SERVICE_URL,
    channelId: "msteams",
    from: fromOf(from),
    conversation: { id: `${ref.channelId};messageid=${root}`, conversationType: "channel", isGroup: true, tenantId: opts.tenant ?? TENANT },
    recipient: { id: BOT_ID, name: "Nest" },
    text: opts.mentionBot ? `<at>Nest</at> ${text}` : text,
    textFormat: "plain",
    entities,
    ...(opts.root ? { replyToId: opts.root } : {}),
    channelData: channelData(ref, opts.tenant ?? TENANT),
    ...(opts.extra ?? {}),
  };
}

/** A 1:1 message from a person to the bot. */
export function personalMessage(from: TeamsPerson, text: string, opts: { tenant?: string } = {}): Record<string, any> {
  return {
    type: "message",
    id: nextActivityId(),
    timestamp: new Date().toISOString(),
    serviceUrl: SERVICE_URL,
    channelId: "msteams",
    from: fromOf(from),
    conversation: { id: `a:1on1-${from.aadObjectId}`, conversationType: "personal", tenantId: opts.tenant ?? TENANT },
    recipient: { id: BOT_ID, name: "Nest" },
    text,
    textFormat: "plain",
    channelData: { tenant: { id: opts.tenant ?? TENANT } },
  };
}

/** The app was added to / removed from a team. */
export function installationUpdate(team: TeamsTeam, action: "add" | "remove", by: TeamsPerson): Record<string, any> {
  const general = team.channels[0]?.id ?? team.id;
  return {
    type: "installationUpdate",
    action,
    id: nextActivityId(),
    timestamp: new Date().toISOString(),
    serviceUrl: SERVICE_URL,
    channelId: "msteams",
    from: fromOf(by),
    conversation: { id: general, conversationType: "channel", isGroup: true, tenantId: TENANT },
    recipient: { id: BOT_ID, name: "Nest" },
    channelData: channelData({ team, channelId: general }),
  };
}

/** A team roster change (`teamMemberAdded` / `teamMemberRemoved`). */
export function teamMemberUpdate(team: TeamsTeam, kind: "added" | "removed", members: Array<{ id: string; aadObjectId?: string }>): Record<string, any> {
  const general = team.channels[0]?.id ?? team.id;
  return {
    type: "conversationUpdate",
    id: nextActivityId(),
    timestamp: new Date().toISOString(),
    serviceUrl: SERVICE_URL,
    channelId: "msteams",
    from: { id: "29:system" },
    conversation: { id: general, conversationType: "channel", isGroup: true, tenantId: TENANT },
    recipient: { id: BOT_ID, name: "Nest" },
    ...(kind === "added" ? { membersAdded: members } : { membersRemoved: members }),
    channelData: channelData({ team, channelId: general }, TENANT, { eventType: kind === "added" ? "teamMemberAdded" : "teamMemberRemoved" }),
  };
}

/** An Adaptive Card Action.Execute click, as Teams sends it (invoke `adaptiveCard/action`). */
export function cardAction(
  card: PostedActivity,
  from: TeamsPerson,
  action: { verb: string; data?: Record<string, unknown> },
  ref: ChannelRef,
): Record<string, any> {
  return {
    type: "invoke",
    name: "adaptiveCard/action",
    id: `inv-${randomUUID().slice(0, 8)}`,
    timestamp: new Date().toISOString(),
    serviceUrl: SERVICE_URL,
    channelId: "msteams",
    from: fromOf(from),
    conversation: { id: card.conversation.includes(";messageid=") || !card.threadRoot ? card.conversation : `${card.conversation};messageid=${card.threadRoot}`, conversationType: "channel", isGroup: true, tenantId: TENANT },
    recipient: { id: BOT_ID, name: "Nest" },
    replyToId: card.activityId,
    value: { action: { type: "Action.Execute", verb: action.verb, data: action.data ?? {} }, trigger: "manual" },
    channelData: channelData(ref),
  };
}

// ─── Adaptive Card helpers (read what the adapter posted, black-box) ─────────

/** The Adaptive Card content of a posted/updated activity, or of an invoke response body. */
export function adaptiveCardOf(x: any): any | null {
  if (!x) return null;
  if (x.type === "AdaptiveCard") return x;
  if (x.type === ADAPTIVE && x.value) return adaptiveCardOf(x.value);
  const att = (x.attachments ?? []).find((a: any) => a?.contentType === ADAPTIVE);
  return att ? att.content : null;
}

/** Every element of a card, depth first (body, containers, columns, actions, show-cards). */
export function walkCard(card: any): any[] {
  const out: any[] = [];
  const visit = (n: any) => {
    if (!n || typeof n !== "object") return;
    if (Array.isArray(n)) return n.forEach(visit);
    out.push(n);
    for (const k of ["body", "items", "columns", "actions", "card", "inlineAction"]) if (n[k]) visit(n[k]);
    if (n.selectAction) visit(n.selectAction);
  };
  visit(card?.body);
  visit(card?.actions);
  if (card?.refresh?.action) visit(card.refresh.action);
  return out;
}

export function cardText(card: any): string {
  return walkCard(card)
    .map((n) => [n.text, n.title, n.label, n.placeholder, ...(n.choices ?? []).map((c: any) => c.title)].filter((s) => typeof s === "string").join(" "))
    .filter(Boolean)
    .join("\n");
}

/** The Action.Execute whose title matches (e.g. /^Approve/). */
export function executeAction(card: any, title: RegExp): { verb: string; data: Record<string, unknown>; title: string } | null {
  const a = walkCard(card).find((n) => n.type === "Action.Execute" && title.test(String(n.title ?? "")));
  return a ? { verb: String(a.verb ?? ""), data: { ...(a.data ?? {}) }, title: String(a.title) } : null;
}

// ─── posting to the app ──────────────────────────────────────────────────────

export const messagesPath = (installId: string) => `/surfaces/teams/${installId}/messages`;

/** POST an activity to the install's messaging endpoint with a valid Bot Framework token
 *  (pass `token` to override, `null` for none). */
export async function postActivity(
  app: any,
  fake: TeamsFake,
  installId: string,
  activity: Record<string, any>,
  token?: string | null,
): Promise<Response> {
  const t = token === undefined ? fake.jwt({ serviceurl: activity.serviceUrl ?? SERVICE_URL }) : token;
  return app.request(messagesPath(installId), {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(t ? { Authorization: `Bearer ${t}` } : {}) },
    body: JSON.stringify(activity),
  });
}
