/**
 * PO-2014: what the approval tests need from fake Teams on top of the locked
 * test/teams-fake.ts (which this file wraps, never edits). Fake Teams only
 * (Misha, 2026-12-22): nothing here talks to a real Microsoft service.
 *
 * Adds:
 *  - Personal-scope install state. A bot can open a 1:1 only with a person who
 *    has the app installed in personal scope; otherwise Microsoft answers
 *    POST v3/conversations with 403 (`notInstalled`).
 *  - Connect Teams (Microsoft sign-in, OpenID Connect, authorization code):
 *      POST login.microsoftonline.com/<t>/oauth2/v2.0/token  grant_type=authorization_code
 *           → { access_token, id_token }   (`signIn` says who signed in)
 *      GET  login.microsoftonline.com/<t>/v2.0/.well-known/openid-configuration
 *      GET  login.microsoftonline.com/<t>/discovery/v2.0/keys
 *      GET  graph.microsoft.com/v1.0/me                (with the user token)
 *      GET  graph.microsoft.com/v1.0/organization      (the tenant's display name)
 *    ID tokens are RS256-signed with a key the discovery document publishes, so
 *    a real signature check runs. Every user token handed out is recorded in
 *    `userTokens`, so a test can prove none of them is stored.
 *  - A card click in a 1:1 chat (`personalCardAction`): the locked builder
 *    makes channel invokes only.
 * Everything else goes to the locked fake unchanged.
 */
import { createSign, generateKeyPairSync, randomUUID } from "crypto";
import { APP_ID, SERVICE_URL, BOT_ID, TENANT, GRAPH, type PostedActivity, type TeamsFake, type TeamsPerson } from "./teams-fake.js";

export const LOGIN = "https://login.microsoftonline.com/";

export interface SignInAs {
  person: TeamsPerson;
  /** The tenant the sign-in happened in (`tid`). Default: the person's tenant. */
  tenant?: string;
  /** A guest account in that tenant (`acct: 1`, Graph userType Guest). Default: person.userRole === "guest". */
  guest?: boolean;
  /** Put the optional `acct` claim in the ID token (Entra sends it only when the app asks). Default true. */
  acct?: boolean;
}

export interface TeamsDmFake {
  fetch: typeof fetch;
  base: TeamsFake;
  /** aadObjectIds of people who have NOT installed the Nest app in personal scope. */
  notInstalled: Set<string>;
  /** Who the next authorization-code exchange signs in as (null → invalid_grant). */
  signIn: SignInAs | null;
  /** Every authorization-code exchange: the form the server sent. */
  codeExchanges: Array<Record<string, string>>;
  /** Every user access/id token the fake handed out. */
  userTokens: string[];
  /** The tenant's display name (Graph /organization). */
  tenantNames: Map<string, string>;
  /** The nonce the server put on the /authorize URL; the next ID token carries it. */
  nonce: string | null;
  /** Graph GET /me answer per aadObjectId: a userType, or an HTTP status to fail with. Default: from the sign-in's guest flag. */
  meAnswers: Map<string, "Member" | "Guest" | number>;
  /** Every Graph GET /me: the full URL and the bearer token it carried. */
  meReads: Array<{ url: string; token: string }>;
}

function b64url(input: Buffer | string): string {
  return Buffer.from(input).toString("base64").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
}

function parseBody(raw: unknown): Record<string, any> {
  if (typeof raw === "string") {
    try {
      return JSON.parse(raw);
    } catch {
      return Object.fromEntries(new URLSearchParams(raw));
    }
  }
  if (raw instanceof URLSearchParams) return Object.fromEntries(raw);
  return {};
}

export function createTeamsDmFake(base: TeamsFake): TeamsDmFake {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const kid = "kid-entra-signin";
  const jwk = { ...(publicKey.export({ format: "jwk" }) as Record<string, string>), kid, kty: "RSA", use: "sig", alg: "RS256" };
  const state: TeamsDmFake = {
    fetch: undefined as unknown as typeof fetch,
    base,
    notInstalled: new Set(),
    signIn: null,
    codeExchanges: [],
    userTokens: [],
    tenantNames: new Map([[TENANT, "Acme"]]),
    nonce: null,
    meAnswers: new Map(),
    meReads: [],
  };
  /** user access token → who */
  const byToken = new Map<string, { person: TeamsPerson; tenant: string; guest: boolean; acct: boolean }>();
  const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });

  const idToken = (who: { person: TeamsPerson; tenant: string; guest: boolean; acct: boolean }, nonce: string | null) => {
    const now = Math.floor(Date.now() / 1000);
    const home = who.person.tenantId ?? TENANT;
    const claims: Record<string, unknown> = {
      iss: `${LOGIN}${who.tenant}/v2.0`,
      aud: APP_ID,
      iat: now - 5,
      nbf: now - 5,
      exp: now + 3600,
      tid: who.tenant,
      oid: who.person.aadObjectId,
      sub: `sub-${who.person.aadObjectId}`,
      name: who.person.name,
      preferred_username: who.person.email,
      email: who.person.email,
      ver: "2.0",
      ...(nonce ? { nonce } : {}),
      ...(who.acct ? { acct: who.guest ? 1 : 0 } : {}),
      ...(who.guest ? { idp: `https://sts.windows.net/${home === who.tenant ? "99999999-home-4000-8000-000000000099" : home}/` } : {}),
    };
    const h = b64url(JSON.stringify({ alg: "RS256", typ: "JWT", kid }));
    const p = b64url(JSON.stringify(claims));
    return `${h}.${p}.${b64url(createSign("RSA-SHA256").update(`${h}.${p}`).sign(privateKey))}`;
  };

  async function fetchDm(input: any, init?: any): Promise<Response> {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : String(input?.url ?? input);
    const method = String(init?.method ?? (typeof input === "object" && input?.method) ?? "GET").toUpperCase();

    // Connect Teams: OpenID discovery and keys, for any tenant segment (a tenant id, organizations, common).
    const disc = /^https:\/\/login\.microsoftonline\.com\/([^/]+)\/v2\.0\/\.well-known\/openid-configuration/.exec(url);
    if (disc) {
      const t = disc[1];
      return json({
        issuer: `${LOGIN}${t === "common" || t === "organizations" ? "{tenantid}" : t}/v2.0`,
        authorization_endpoint: `${LOGIN}${t}/oauth2/v2.0/authorize`,
        token_endpoint: `${LOGIN}${t}/oauth2/v2.0/token`,
        jwks_uri: `${LOGIN}${t}/discovery/v2.0/keys`,
        userinfo_endpoint: "https://graph.microsoft.com/oidc/userinfo",
        id_token_signing_alg_values_supported: ["RS256"],
      });
    }
    if (/^https:\/\/login\.microsoftonline\.com\/[^/]+\/discovery\/v2\.0\/keys/.test(url)) return json({ keys: [jwk] });

    const tok = /^https:\/\/login\.microsoftonline\.com\/([^/]+)\/oauth2\/v2\.0\/token$/.exec(url);
    if (tok && method === "POST") {
      const b = parseBody(init?.body);
      if (b.grant_type === "authorization_code") {
        state.codeExchanges.push(Object.fromEntries(Object.entries(b).map(([k, v]) => [k, String(v)])));
        if (b.client_id !== APP_ID) return json({ error: "invalid_client" }, 401);
        const who = state.signIn;
        if (!who || !b.code) return json({ error: "invalid_grant" }, 400);
        const w = { person: who.person, tenant: who.tenant ?? who.person.tenantId ?? TENANT, guest: who.guest ?? who.person.userRole === "guest", acct: who.acct ?? true };
        const access = `user-token-${randomUUID()}`;
        byToken.set(access, w);
        const id = idToken(w, state.nonce);
        state.userTokens.push(access, id);
        return json({ token_type: "Bearer", scope: "openid profile email User.Read", expires_in: 3599, access_token: access, id_token: id });
      }
    }

    if (url.startsWith(GRAPH)) {
      const path = new URL(url).pathname.replace(/^\/v1\.0\//, "");
      const auth = String(new Headers(init?.headers ?? {}).get("authorization") ?? "").replace(/^Bearer /, "");
      if (path === "me") {
        state.meReads.push({ url, token: auth });
        const w = byToken.get(auth);
        if (!w) return json({ error: { code: "InvalidAuthenticationToken" } }, 401);
        const answer = state.meAnswers.get(w.person.aadObjectId) ?? (w.guest ? "Guest" : "Member");
        if (typeof answer === "number") return json({ error: { code: "ServiceNotAvailable", message: "fake /me failure" } }, answer);
        return json({ id: w.person.aadObjectId, displayName: w.person.name, mail: w.person.email, userPrincipalName: w.person.email, userType: answer });
      }
      if (path === "organization") {
        const w = byToken.get(auth);
        const t = w?.tenant ?? TENANT;
        return json({ value: [{ id: t, displayName: state.tenantNames.get(t) ?? "Unknown" }] });
      }
    }

    // Personal scope: no app installed → the bot can't open a 1:1 with the person.
    if (url.startsWith(SERVICE_URL) && method === "POST") {
      const path = new URL(url).pathname.replace(/^\/amer\//, "");
      if (path === "v3/conversations" || path === "v3/conversations/") {
        const b = parseBody(init?.body);
        const m = (b.members ?? [])[0] ?? {};
        const ids = [m.id, m.aadObjectId].filter((x): x is string => typeof x === "string");
        if ([...state.notInstalled].some((aad) => ids.some((x) => x === aad || x === `29:${aad}` || x.endsWith(aad)))) {
          base.calls.push({ method, url, body: b });
          // Microsoft's answer when the person hasn't installed the app in personal scope.
          return json({ error: { code: "BotNotInConversationRoster", message: "The bot is not part of the conversation roster." } }, 403);
        }
      }
    }
    return base.fetch(input, init);
  }

  state.fetch = fetchDm as typeof fetch;
  return state;
}

/** A card click (Action.Execute) in the person's 1:1 chat with the bot, as Teams sends it. */
export function personalCardAction(card: PostedActivity, from: TeamsPerson, action: { verb: string; data?: Record<string, unknown> }, opts: { tenant?: string; conversation?: string } = {}): Record<string, any> {
  const tenant = opts.tenant ?? from.tenantId ?? TENANT;
  return {
    type: "invoke",
    name: "adaptiveCard/action",
    id: `inv-${randomUUID().slice(0, 8)}`,
    timestamp: new Date().toISOString(),
    serviceUrl: SERVICE_URL,
    channelId: "msteams",
    from: { id: from.id, name: from.name, aadObjectId: from.aadObjectId },
    conversation: { id: opts.conversation ?? card.conversation, conversationType: "personal", tenantId: tenant },
    recipient: { id: BOT_ID, name: "Nest" },
    replyToId: card.activityId,
    value: { action: { type: "Action.Execute", verb: action.verb, data: action.data ?? {} }, trigger: "manual" },
    channelData: { tenant: { id: tenant } },
  };
}
