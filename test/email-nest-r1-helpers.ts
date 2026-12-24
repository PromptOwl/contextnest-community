/**
 * Shared helpers for the "Email a nest" rollup-1 suites (email-nest-r1-*.test.ts).
 *
 * Everything here drives public surfaces only: REST routes, MCP JSON-RPC, the
 * OAuth routes, captured outbound mail (the nodemailer transport stub each
 * suite installs) and the DB rows the PRD names (§8).
 *
 * The model is the one thing replaced: `streamRound` in src/hootie/model.ts,
 * as every Hootie suite does (test/agents-c7-nest-in-conversation.test.ts).
 */
import { expect, vi } from "vitest";
import { createHash, randomBytes } from "crypto";

export const BASE = "https://nest.example.com";
export const FROM_ADDR = "nest@test.local";
export const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
export const TEST_GATEWAY = { baseUrl: "http://127.0.0.1:9", key: "sk-po-test", defaultModel: "default-claude/claude-sonnet-5" };
export const MCP_HEADERS = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };

// ─── Env ──────────────────────────────────────────────────────────────────

/** The §10 defaults: transport configured, PUBLIC_BASE_URL set, OAuth and Hootie on, team chat off. */
export function defaultEnv() {
  process.env.SMTP_URL = "smtps://user:pass@smtp.test:465";
  process.env.NOTIFY_EMAIL_FROM = FROM_ADDR;
  process.env.PUBLIC_BASE_URL = BASE;
  process.env.MCP_OAUTH_ENABLED = "true";
  process.env.HOOTIE_ENABLED = "true";
  process.env.TEAM_CHAT_ENABLED = "false";
  process.env.EXPERIMENTAL_AGENT_STREAM = "false";
  process.env.EMAIL_UNSUB_SECRET = "test-unsub-secret-0123456789abcdef";
}

export const ENV_KEYS = [
  "SMTP_URL",
  "NOTIFY_EMAIL_FROM",
  "PUBLIC_BASE_URL",
  "MCP_OAUTH_ENABLED",
  "HOOTIE_ENABLED",
  "TEAM_CHAT_ENABLED",
  "EXPERIMENTAL_AGENT_STREAM",
  "EMAIL_UNSUB_SECRET",
  "HOOTIE_NAME",
  "ASK_PER_PERSON_DAY",
  "ASK_PER_NEST_DAY",
  "ASK_PER_SERVER_DAY",
  "WELCOME_EMAILS_PER_SHARER_DAY",
];
export function clearEnv() {
  for (const k of ENV_KEYS) delete process.env[k];
}

// ─── The scripted model ───────────────────────────────────────────────────

export type ModelCall = { system: string; messages: any[]; tools: string[] };
export const model = {
  calls: [] as ModelCall[],
  /** text: answer `text`; hang: never answer (until aborted); error: throw `error`; slow: answer after `delayMs`. */
  mode: "text" as "text" | "hang" | "error" | "slow",
  text: "A working nest about pricing tiers, competitor prices and the decisions behind them.",
  error: null as unknown,
  delayMs: 0,
  /** Runs before each round answers (1-based round number). */
  beforeRound: null as null | ((n: number) => Promise<void>),
  reset() {
    this.calls = [];
    this.mode = "text";
    this.text = "A working nest about pricing tiers, competitor prices and the decisions behind them.";
    this.error = null;
    this.delayMs = 0;
    this.beforeRound = null;
  },
};

/** Replace the model module. Call in a top-level beforeAll, BEFORE createTestApp. */
export function installModelMock() {
  vi.doMock("../src/hootie/model.js", async (importOriginal) => {
    const actual = await importOriginal<any>();
    async function* streamRound(params: { system: string; messages: any[]; tools?: Array<{ name: string }>; signal?: AbortSignal }) {
      const n = model.calls.push({
        system: String(params.system ?? ""),
        messages: JSON.parse(JSON.stringify(params.messages ?? [])),
        tools: (params.tools ?? []).map((t) => t.name),
      });
      if (model.beforeRound) await model.beforeRound(n);
      if (model.mode === "hang") {
        await new Promise((_resolve, reject) => {
          params.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        });
      }
      if (model.mode === "slow") await new Promise((r) => setTimeout(r, model.delayMs));
      if (model.mode === "error") throw model.error ?? new Error("rate limited");
      yield model.text;
      return { toolCalls: [], assistant: [{ type: "text", text: model.text }] };
    }
    return {
      ...actual,
      streamRound,
      streamAnswer: async function* () {
        model.calls.push({ system: "", messages: [], tools: [] });
        yield model.text;
      },
    };
  });
}
export function uninstallModelMock() {
  vi.doUnmock("../src/hootie/model.js");
}
/** Everything the model was shown (system + messages), for "never in the facts" checks. */
export function modelInput(): string {
  return model.calls.map((c) => c.system + "\n" + JSON.stringify(c.messages)).join("\n");
}

// ─── Mail ─────────────────────────────────────────────────────────────────

export type Mail = {
  from: unknown;
  to: unknown;
  cc?: unknown;
  bcc?: unknown;
  subject: string;
  text: string;
  html: string;
  headers?: unknown;
  replyTo?: unknown;
  messageId?: string;
  list?: any;
};

function addrList(v: unknown): string[] {
  if (!v) return [];
  if (Array.isArray(v)) return v.flatMap(addrList);
  if (typeof v === "object") {
    const a = (v as any).address;
    return a ? [String(a).toLowerCase()] : [];
  }
  return String(v)
    .split(",")
    .map((s) => {
      const m = s.match(/<([^>]+)>/);
      return (m ? m[1] : s).trim().toLowerCase();
    })
    .filter(Boolean);
}
export const toList = (m: Mail) => addrList(m.to);
export const ccList = (m: Mail) => addrList(m.cc);
export const bccList = (m: Mail) => addrList(m.bcc);

/** `From` as { name, address }, whatever shape the sender passed to nodemailer. */
export function fromOf(m: Mail): { name: string; address: string } {
  const f: any = m.from;
  if (f && typeof f === "object") return { name: String(f.name ?? ""), address: String(f.address ?? "").toLowerCase() };
  const s = String(f ?? "");
  const mm = s.match(/^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/);
  if (mm) return { name: mm[1].trim(), address: mm[2].trim().toLowerCase() };
  return { name: "", address: s.trim().toLowerCase() };
}

/** A header value, wherever the sender put it: `headers` (object or list), `replyTo`, `messageId`, `list`. */
export function header(m: Mail, name: string): string | undefined {
  const want = name.toLowerCase();
  const h: any = m.headers;
  if (h) {
    if (Array.isArray(h)) {
      const e = h.find((x: any) => String(x?.key ?? "").toLowerCase() === want);
      if (e) return String(e.value);
    } else if (typeof h === "object") {
      for (const [k, v] of Object.entries(h)) {
        if (k.toLowerCase() === want) return typeof v === "object" && v && "value" in (v as any) ? String((v as any).value) : String(v);
      }
    }
  }
  if (want === "reply-to" && m.replyTo) return addrList(m.replyTo).join(", ") || String(m.replyTo);
  if (want === "message-id" && m.messageId) return String(m.messageId);
  if (want === "list-unsubscribe" && m.list?.unsubscribe) {
    const u = m.list.unsubscribe;
    const url = typeof u === "string" ? u : Array.isArray(u) ? (typeof u[0] === "string" ? u[0] : u[0]?.url) : u.url;
    return url ? (String(url).startsWith("<") ? String(url) : `<${url}>`) : undefined;
  }
  return undefined;
}

export const isWelcome = (m: Mail) => / invited you to .+ on ContextNest$/.test(m.subject ?? "");
export const isShort = (m: Mail) => /^You've been added to /.test(m.subject ?? "");
export const isInvite = (m: Mail) => /^You've been invited to ContextNest$/.test(m.subject ?? "");

export function mailsTo(sendMail: { mock: { calls: any[][] } }, email: string): Mail[] {
  const e = email.toLowerCase();
  return sendMail.mock.calls
    .map((c) => c[0] as Mail)
    .filter((m) => [...addrList(m.to), ...addrList(m.cc), ...addrList(m.bcc)].includes(e));
}

/** Poll until `fn` returns truthy, or fail after `ms`. */
export async function waitFor<T>(fn: () => T | Promise<T>, ms = 8000, label = "condition"): Promise<NonNullable<T>> {
  const start = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v as NonNullable<T>;
    if (Date.now() - start > ms) throw new Error(`timed out waiting for ${label}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The unsubscribe URL from the List-Unsubscribe header, or from the text footer. */
export function unsubscribeUrl(m: Mail): string {
  const h = header(m, "List-Unsubscribe");
  const fromHeader = h?.match(/<(https?:\/\/[^>]+\/email\/unsubscribe\/[^>]+)>/)?.[1];
  const fromText = m.text?.match(/(https?:\/\/\S+\/email\/unsubscribe\/\S+)/)?.[1];
  const url = fromHeader ?? fromText;
  expect(url, "the email carries an unsubscribe URL").toBeTruthy();
  return url!;
}
/** The path part of an absolute URL, for app.request. */
export const pathOf = (url: string) => {
  const u = new URL(url);
  return u.pathname + u.search;
};

/** Every `https://…` URL in a text part, in order. */
export const urlsIn = (text: string) => [...(text ?? "").matchAll(/https?:\/\/[^\s"<>)]+/g)].map((m) => m[0]);

// ─── DB ───────────────────────────────────────────────────────────────────

export async function db() {
  const { getDb } = await import("../src/db/client.js");
  return getDb();
}
export async function dbAll(sql: string, params: any[] = []): Promise<any[]> {
  return ((await (await db()).all(sql, params)) as any[]) ?? [];
}
export async function dbGet(sql: string, params: any[] = []): Promise<any> {
  return (await db()).get(sql, params);
}
export async function userIdOf(email: string): Promise<string> {
  const row = await dbGet("SELECT id FROM users WHERE lower(email) = lower(?)", [email]);
  expect(row?.id, `user ${email} exists`).toBeTruthy();
  return row.id;
}
/** The notifications inbox keys on user_email (migration 022), not user_id. */
export async function nestInviteCount(email: string, nestId: string): Promise<number> {
  const row = await dbGet(
    "SELECT COUNT(*) AS n FROM notifications WHERE kind = 'nest_invite' AND LOWER(user_email) = LOWER(?) AND nest_id = ?",
    [email, nestId],
  );
  return Number(row?.n ?? 0);
}

// ─── MCP ──────────────────────────────────────────────────────────────────

export async function rpc(app: any, path: string, method: string, params: Record<string, unknown>, token?: string) {
  const headers: Record<string, string> = { ...MCP_HEADERS };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await app.request(path, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  const ct = res.headers.get("content-type") || "";
  let body: any;
  if (ct.includes("application/json")) body = await res.json().catch(() => ({}));
  else {
    const text = await res.text();
    const line = text.split("\n").find((l: string) => l.startsWith("data: "));
    body = line ? JSON.parse(line.slice("data: ".length)) : { raw: text };
  }
  return { status: res.status, body, headers: res.headers as Headers };
}

export type ToolResult = { status: number; rpcError?: { message: string; code?: number; data?: any }; text: string; data: any; isError: boolean; all: string };
export async function callTool(app: any, path: string, name: string, args: Record<string, unknown>, token?: string): Promise<ToolResult> {
  const { status, body } = await rpc(app, path, "tools/call", { name, arguments: args }, token);
  const text = (body?.result?.content ?? []).map((c: any) => c?.text ?? "").join("");
  return {
    status,
    rpcError: body?.error,
    text,
    data: body?.result?.structuredContent,
    isError: body?.result?.isError === true || !!body?.error,
    all: JSON.stringify(body ?? {}),
  };
}
export async function listTools(app: any, path: string, token?: string): Promise<any[]> {
  const { body } = await rpc(app, path, "tools/list", {}, token);
  return body?.result?.tools ?? [];
}
export async function initialize(app: any, path: string, token?: string) {
  return rpc(app, path, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } }, token);
}

/** Mint an API key as `u` (optionally read-only and/or nest-scoped). */
export async function mintKey(app: any, apiKey: string, extra: Record<string, unknown> = {}): Promise<string> {
  const res = await app.request("/auth/keys", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ label: `k-${randomBytes(3).toString("hex")}`, ...extra }),
  });
  const data = await res.json();
  expect(res.status, JSON.stringify(data)).toBeLessThan(300);
  return data.key ?? data.apiKey ?? data.api_key;
}

// ─── OAuth ────────────────────────────────────────────────────────────────

function form(fields: Record<string, string>) {
  return new URLSearchParams(fields).toString();
}
function hiddenFields(html: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of html.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g))
    out[m[1]] = m[2].replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  return out;
}
export async function signIn(app: any, email: string, password = "testpass") {
  const res = await app.request("/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  expect(res.status).toBe(200);
  return (res.headers.get("set-cookie") || "").split(";")[0];
}
export async function registerClient(app: any) {
  const res = await app.request("/oauth/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_name: "Claude", redirect_uris: [REDIRECT] }),
  });
  expect(res.status).toBe(201);
  return (await res.json()).client_id as string;
}
/** GET /oauth/authorize as a signed-in person; returns the raw response. */
export async function authorize(app: any, clientId: string, cookie: string, opts: { resource: string; scope?: string; challenge?: string }) {
  const challenge = opts.challenge ?? createHash("sha256").update("v").digest("base64url");
  return app.request(
    `/oauth/authorize?response_type=code&client_id=${clientId}` +
      `&redirect_uri=${encodeURIComponent(REDIRECT)}&scope=${encodeURIComponent(opts.scope ?? "nests:read nests:write")}` +
      `&state=xyz&code_challenge=${challenge}&code_challenge_method=S256` +
      `&resource=${encodeURIComponent(opts.resource)}`,
    { headers: { Cookie: cookie } },
  );
}
/** The whole flow: register → authorize (resource) → allow → code → token. Returns the access token. */
export async function oauthToken(app: any, email: string, opts: { resource: string; scope?: string; password?: string }): Promise<string> {
  const clientId = await registerClient(app);
  const verifier = randomBytes(32).toString("hex");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const cookie = await signIn(app, email, opts.password ?? "testpass");
  const authz = await authorize(app, clientId, cookie, { resource: opts.resource, scope: opts.scope, challenge });
  expect(authz.status, `authorize for ${opts.resource}`).toBe(200);
  const fields = hiddenFields(await authz.text());
  const decision = await app.request("/oauth/authorize/decision", {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/x-www-form-urlencoded" },
    body: form({ ...fields, decision: "allow" }),
  });
  expect(decision.status).toBe(302);
  const code = new URL(decision.headers.get("location")!).searchParams.get("code")!;
  const tok = await app.request("/oauth/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: form({ grant_type: "authorization_code", code, client_id: clientId, redirect_uri: REDIRECT, code_verifier: verifier }),
  });
  const body = await tok.json();
  expect(tok.status, JSON.stringify(body)).toBe(200);
  return body.access_token as string;
}
