/**
 * A metacognition agent's configuration, as stored in
 * metacognition_agents.config_json and accepted by PUT /metacognition/:node.
 *
 * Everything here bounds what an autonomous loop may do, so it is validated
 * strictly and clamped to server ceilings: unknown keys are dropped, every
 * URL must pass the same SSRF fence outbound connectors use, and an MCP
 * server must name the tools the agent may call (deny by default — a feed or
 * an MCP result can carry instructions, and the only defence that doesn't
 * depend on the model obeying is not handing it a tool that acts).
 */
import { ValidationError } from "../shared/errors.js";
import { isSafeConnectorUrl } from "../notify/dispatch.js";
import { config } from "../config.js";

export interface FeedConfig {
  name: string;
  url: string;
}

export interface McpServerConfig {
  name: string;
  url: string;
  /** Tools the agent may call on this server. Required, non-empty. */
  allowed_tools: string[];
  /** Name of a nest env value holding a bearer token for this server. */
  auth_env?: string;
  /**
   * Who may use this server from Hootie on Home (src/hootie/external-provider.ts),
   * on the nest's credential: the owner and admins only (unset, the default),
   * or everyone with at least write / read on the nest. Only an owner or admin
   * can set it — the config is theirs (manage.ts).
   */
  hootie_use?: "write" | "read";
  /**
   * The allowed tools that only read, as the nest's owner says (never as
   * the outside server says): Hootie on Home runs these at once and puts
   * every other tool on the confirm card. Absent or empty: every tool asks.
   */
  read_tools?: string[];
}

const HOOTIE_USE = ["admin", "write", "read"];
function hootieUse(v: unknown, i: number): { hootie_use?: "write" | "read" } {
  if (v === undefined || v === null || v === "" || v === "admin") return {};
  if (typeof v !== "string" || !HOOTIE_USE.includes(v)) {
    throw new ValidationError(`mcp_servers[${i}].hootie_use must be one of ${HOOTIE_USE.join(", ")}`);
  }
  return { hootie_use: v as "write" | "read" };
}

export interface MetacognitionConfig {
  persona: { name: string; avatar: string | null };
  /** Folders (under nodes/) the persona may read, and propose changes in.
   *  read: empty = the whole nest. propose: empty = nowhere, ["*"] = wherever
   *  it may read; named folders must sit inside read. */
  scope: { read: string[]; propose: string[] };
  caps: {
    /** Model turns per run. */
    max_steps: number;
    /** Input + output tokens per run, cache reads included. */
    max_tokens: number;
    /** Wall-clock seconds per run. */
    max_seconds: number;
    /** Proposals (edits + new documents) per run. */
    max_proposals: number;
    /** Comments per run. A comment needs no reviewer, so it is the cheap way
     *  to be noisy; it gets its own budget. */
    max_comments: number;
  };
  feeds: FeedConfig[];
  mcp_servers: McpServerConfig[];
  /** Model override; default is the nest's Hootie model. */
  model: string | null;
  /** Who the agent may notify, and how. Empty recipients = notify is off. */
  notify: NotifyConfig;
  /**
   * Most the agent may cost in a calendar month (UTC), in US dollars (PO-1558
   * EX-8). When reached, runs stop until the 1st and the owner is told once.
   * null or absent (configs saved before it) = no limit.
   */
  cost_limit_usd?: number | null;
  /**
   * Channels this agent watches (team chat C6, PO-1199): the channel
   * trigger of the same agent, set through PUT /channels/:name/watch. At
   * most one agent watches a channel. Absent = none.
   */
  channels?: ChannelWatchConfig[];
  /** The nest agent's naming history (cold start story 2, PO-1550; channels/nest-agent.ts). */
  naming?: { named: boolean; history: Array<{ name: string; previous: string; by: string; at: string }> };
  /** The nest agent's "Not worth saving" list (cold start story 3, PO-1551; channels/suggestion-card.ts). */
  dismissed?: Array<{ key: string; by: string; at: string }>;
}

export interface ChannelWatchConfig {
  /** The channel's name ("ops"). */
  channel: string;
  enabled: boolean;
  /** quiet: run after a quiet window with no new message; asks: only on "@nest remember this". */
  mode: "quiet" | "asks";
  quiet_minutes: number;
  /** Cold start story 2 (PO-1550): who turned it off here, and when (ISO). */
  off_by?: string;
  off_at?: string;
  /** When it was last turned on (ISO): nothing said before this is read (EX-4). */
  on_since?: string;
}

export const CHANNEL_WATCH_MODES = ["quiet", "asks"] as const;
export const QUIET_MINUTES = { min: 1, max: 1440, default: 10 } as const;
/** Most channels one agent watches. */
export const MAX_WATCHED_CHANNELS = 50;

/** One channel watch entry, or a ValidationError. */
export function parseChannelWatch(raw: unknown, label = "channels[]"): ChannelWatchConfig {
  const b = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  if (typeof b.channel !== "string" || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(b.channel)) throw new ValidationError(`${label}.channel must be a channel name`);
  if (b.enabled !== undefined && typeof b.enabled !== "boolean") throw new ValidationError(`${label}.enabled must be true or false`);
  const mode = b.mode === undefined ? "quiet" : b.mode;
  if (!(CHANNEL_WATCH_MODES as readonly unknown[]).includes(mode)) throw new ValidationError(`${label}.mode must be "quiet" or "asks"`);
  const q = b.quiet_minutes === undefined || b.quiet_minutes === null ? QUIET_MINUTES.default : Number(b.quiet_minutes);
  if (!Number.isInteger(q) || q < QUIET_MINUTES.min || q > QUIET_MINUTES.max) {
    throw new ValidationError(`${label}.quiet_minutes must be a whole number from ${QUIET_MINUTES.min} to ${QUIET_MINUTES.max}`);
  }
  const stamp = (v: unknown) => (typeof v === "string" && v.length <= 320 && v.trim() ? v.trim() : undefined);
  const extra: Partial<ChannelWatchConfig> = {};
  if (stamp(b.off_by)) extra.off_by = stamp(b.off_by);
  if (stamp(b.off_at)) extra.off_at = stamp(b.off_at);
  if (stamp(b.on_since)) extra.on_since = stamp(b.on_since);
  return { channel: b.channel, enabled: b.enabled !== false, mode: mode as "quiet" | "asks", quiet_minutes: q, ...extra };
}

/**
 * Who a run may notify. The owner picks the people; the model only picks one
 * of these keys (the tool's `to` is an enum of them), never an address of its
 * own — a name it read in a feed or an MCP result must not be able to page
 * anyone. "owner" is the nest owner and "reviewers" the reviewer stewards,
 * both resolved when it sends; an email must be a nest member when saved and
 * is checked again when it sends.
 */
export interface NotifyConfig {
  recipients: string[];
  channels: NotifyChannel[];
  /** Notifications per run. */
  max_per_run: number;
}

export type NotifyChannel = "email" | "connectors";
export const NOTIFY_CHANNELS: readonly NotifyChannel[] = ["email", "connectors"];
/** Recipient keys that aren't an email: resolved to people when it sends. */
export const NOTIFY_ROLES = ["owner", "reviewers"] as const;
const MAX_NOTIFY_RECIPIENTS = 20;
const EMAIL_RE = /^[a-z0-9.!#$%&'*+=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;

/** Is notify switched on for this config? (Configs saved before it existed have no block.) */
export function notifyOn(c: Pick<MetacognitionConfig, "notify">): boolean {
  return !!c.notify && c.notify.recipients.length > 0 && c.notify.channels.length > 0;
}

/** Defaults, and the ceilings no config can exceed. */
export const CAPS = {
  max_steps: { default: 12, min: 1, max: 50 },
  max_tokens: { default: 300_000, min: 10_000, max: 2_000_000 },
  max_seconds: { default: 300, min: 10, max: 1_800 },
  max_proposals: { default: 5, min: 0, max: 20 },
  max_comments: { default: 5, min: 0, max: 20 },
  /** notify.max_per_run: each one lands in a person's mailbox or a channel. */
  max_notifications: { default: 3, min: 1, max: 10 },
} as const;

const NAME_RE = /^[A-Za-z0-9][\w .'-]{0,59}$/;
const KEY_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/i;

function str(v: unknown, field: string, max = 200): string {
  if (typeof v !== "string" || !v.trim()) throw new ValidationError(`${field} is required`);
  const s = v.trim();
  if (s.length > max) throw new ValidationError(`${field} is too long (max ${max})`);
  return s;
}

function folders(v: unknown, field: string): string[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.length > 50) throw new ValidationError(`${field} must be a list of folders`);
  return [
    ...new Set(
      v.map((f) => {
        const s = str(f, field, 200).replace(/^nodes\//, "").replace(/^\/+|\/+$/g, "");
        if (!s || s.split("/").some((seg) => seg === "." || seg === ".." || !seg)) {
          throw new ValidationError(`${field}: "${f}" is not a folder`);
        }
        return s;
      }),
    ),
  ];
}

/**
 * An avatar is a glyph — an emoji or a couple of letters — never a URL. A URL
 * would be fetched by every reviewer's browser that renders the persona: a
 * tracking pixel that reports who read the agent's proposals, and when.
 */
export function avatarGlyph(v: unknown): string {
  const s = str(v, "persona.avatar", 32);
  const glyphs = [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(s)].length;
  if (glyphs > 4 || /[<>"'`\\/:]/.test(s) || /\s/.test(s)) {
    throw new ValidationError("persona.avatar is an emoji or up to 4 letters (no URLs)");
  }
  return s;
}

function clamp(v: unknown, cap: { default: number; min: number; max: number }, field: string): number {
  if (v === undefined || v === null) return cap.default;
  const n = Number(v);
  if (!Number.isInteger(n)) throw new ValidationError(`${field} must be a whole number`);
  return Math.min(cap.max, Math.max(cap.min, n));
}

function url(v: unknown, field: string): string {
  const s = str(v, field, 500);
  const ok = config.METACOGNITION_ALLOW_PRIVATE_URLS
    ? /^https?:\/\//i.test(s)
    : isSafeConnectorUrl(s);
  if (!ok) {
    throw new ValidationError(
      `${field} must be a public https URL (no localhost, private or link-local addresses)`,
    );
  }
  return s;
}

/** Can a URL stored earlier still be fetched? Re-checked at call time too. */
export function urlAllowed(raw: string): boolean {
  return config.METACOGNITION_ALLOW_PRIVATE_URLS ? /^https?:\/\//i.test(raw) : isSafeConnectorUrl(raw);
}

function parseNotify(v: unknown, members: Set<string> | undefined): NotifyConfig {
  const off: NotifyConfig = { recipients: [], channels: [], max_per_run: CAPS.max_notifications.default };
  if (v === undefined || v === null) return off;
  if (typeof v !== "object" || Array.isArray(v)) throw new ValidationError("notify must be an object");
  const n = v as Record<string, unknown>;
  const max_per_run = clamp(n.max_per_run, CAPS.max_notifications, "notify.max_per_run");
  const rIn = n.recipients ?? [];
  if (!Array.isArray(rIn) || rIn.length > MAX_NOTIFY_RECIPIENTS) {
    throw new ValidationError(`notify.recipients must be a list (max ${MAX_NOTIFY_RECIPIENTS})`);
  }
  const recipients = [
    ...new Set(
      rIn.map((r) => {
        if (typeof r !== "string") throw new ValidationError("notify.recipients: each one is an email, \"owner\" or \"reviewers\"");
        const s = r.trim().toLowerCase();
        if ((NOTIFY_ROLES as readonly string[]).includes(s)) return s;
        if (s.length > 254 || !EMAIL_RE.test(s)) {
          throw new ValidationError(`notify.recipients: "${r.slice(0, 80)}" is not an email, "owner" or "reviewers"`);
        }
        // Only people already on the nest: the agent can't be pointed at an
        // outside address, by its owner or by anything it reads.
        if (members && !members.has(s)) {
          throw new ValidationError(`notify.recipients: ${s} is not a member of this nest`);
        }
        return s;
      }),
    ),
  ];
  const cIn = n.channels ?? [];
  if (!Array.isArray(cIn)) throw new ValidationError(`notify.channels must be a list of ${NOTIFY_CHANNELS.join(", ")}`);
  const channels = [
    ...new Set(
      cIn.map((ch) => {
        if (!NOTIFY_CHANNELS.includes(ch as NotifyChannel)) {
          throw new ValidationError(`notify.channels: "${String(ch).slice(0, 40)}" is not one of ${NOTIFY_CHANNELS.join(", ")}`);
        }
        return ch as NotifyChannel;
      }),
    ),
  ];
  if (!recipients.length) return { ...off, max_per_run };
  if (!channels.length) throw new ValidationError("notify.channels: pick at least one way to reach them (email, connectors)");
  return { recipients, channels, max_per_run };
}

export const MAX_COST_LIMIT_USD = 10_000;

function costLimit(v: unknown): number | null {
  if (v === undefined || v === null || v === "") return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0 || n > MAX_COST_LIMIT_USD) {
    throw new ValidationError(`cost_limit_usd must be more than 0 and at most ${MAX_COST_LIMIT_USD} dollars, or null for no limit`);
  }
  return Math.round(n * 100) / 100;
}

/**
 * `members` (lower-cased emails of the nest's people) is supplied by the PUT
 * route so a notify recipient must be on the nest when saved; without it the
 * shape is still checked, and the send-time check still applies.
 */
export function parseConfig(input: unknown, opts: { members?: Set<string> } = {}): MetacognitionConfig {
  const b = (input && typeof input === "object" ? input : {}) as Record<string, any>;
  const persona = (b.persona ?? {}) as Record<string, unknown>;
  const name = str(persona.name, "persona.name", 60);
  if (!NAME_RE.test(name)) {
    throw new ValidationError("persona.name may use letters, numbers, spaces and . ' - _");
  }
  const avatar =
    persona.avatar === undefined || persona.avatar === null || persona.avatar === ""
      ? null
      : avatarGlyph(persona.avatar);

  const read = folders(b.scope?.read, "scope.read");
  // "*" = anywhere it may read. Empty = proposals off: an agent that may
  // change things has to be told where, never get it by default.
  const proposeIn = Array.isArray(b.scope?.propose) ? b.scope.propose : b.scope?.propose;
  const anywhere = Array.isArray(proposeIn) && proposeIn.some((p: unknown) => p === "*");
  if (anywhere && proposeIn.length > 1) throw new ValidationError('scope.propose: "*" stands alone');
  const propose = anywhere ? ["*"] : folders(proposeIn, "scope.propose");
  // A folder the persona may propose in must be one it may read: proposing
  // blind is how an agent overwrites what it never saw.
  if (read.length && !anywhere) {
    for (const p of propose) {
      if (!read.some((r) => p === r || p.startsWith(`${r}/`))) {
        throw new ValidationError(`scope.propose "${p}" is outside scope.read`);
      }
    }
  }

  const caps = b.caps ?? {};
  const feedsIn = b.feeds ?? [];
  const mcpIn = b.mcp_servers ?? [];
  if (!Array.isArray(feedsIn) || feedsIn.length > 20) throw new ValidationError("feeds must be a list (max 20)");
  if (!Array.isArray(mcpIn) || mcpIn.length > 10) throw new ValidationError("mcp_servers must be a list (max 10)");

  const feeds = feedsIn.map((f: any, i: number) => {
    const n = str(f?.name, `feeds[${i}].name`, 40);
    if (!KEY_RE.test(n)) throw new ValidationError(`feeds[${i}].name may use letters, numbers, - and _`);
    return { name: n, url: url(f?.url, `feeds[${i}].url`) };
  });
  const mcp_servers = mcpIn.map((m: any, i: number) => {
    const n = str(m?.name, `mcp_servers[${i}].name`, 40);
    if (!KEY_RE.test(n)) throw new ValidationError(`mcp_servers[${i}].name may use letters, numbers, - and _`);
    const tools = m?.allowed_tools;
    if (!Array.isArray(tools) || tools.length === 0 || tools.length > 50) {
      throw new ValidationError(
        `mcp_servers[${i}].allowed_tools must name the tools the agent may call (at least one)`,
      );
    }
    const auth_env =
      m?.auth_env === undefined || m?.auth_env === null || m?.auth_env === ""
        ? undefined
        : str(m.auth_env, `mcp_servers[${i}].auth_env`, 100);
    // Only env values named for this purpose can be sent out as a bearer
    // token: an agent config must not be able to ship the nest's model key or
    // a connector secret to a URL of its choosing.
    if (auth_env && !/^MCP_[A-Z0-9_]{1,60}$/.test(auth_env)) {
      throw new ValidationError(`mcp_servers[${i}].auth_env must be an env name starting MCP_ (e.g. MCP_DESK_TOKEN)`);
    }
    const allowed_tools = [...new Set(tools.map((t: unknown) => str(t, `mcp_servers[${i}].allowed_tools`, 100)))];
    const reads = m?.read_tools ?? [];
    if (!Array.isArray(reads) || reads.some((t: unknown) => typeof t !== "string" || !allowed_tools.includes(t))) {
      throw new ValidationError(`mcp_servers[${i}].read_tools must name tools from its allowed_tools`);
    }
    return {
      name: n,
      url: url(m?.url, `mcp_servers[${i}].url`),
      allowed_tools,
      ...(auth_env ? { auth_env } : {}),
      ...hootieUse(m?.hootie_use, i),
      ...(reads.length ? { read_tools: [...new Set(reads as string[])] } : {}),
    };
  });
  for (const list of [feeds, mcp_servers]) {
    const names = list.map((x) => x.name);
    if (new Set(names).size !== names.length) throw new ValidationError("feed and MCP server names must be unique");
  }

  return {
    persona: { name, avatar },
    scope: { read, propose },
    caps: {
      max_steps: clamp(caps.max_steps, CAPS.max_steps, "caps.max_steps"),
      max_tokens: clamp(caps.max_tokens, CAPS.max_tokens, "caps.max_tokens"),
      max_seconds: clamp(caps.max_seconds, CAPS.max_seconds, "caps.max_seconds"),
      max_proposals: clamp(caps.max_proposals, CAPS.max_proposals, "caps.max_proposals"),
      max_comments: clamp(caps.max_comments, CAPS.max_comments, "caps.max_comments"),
    },
    feeds,
    mcp_servers,
    model:
      b.model === undefined || b.model === null || b.model === ""
        ? null
        : (() => {
            const m = str(b.model, "model", 128);
            if (!/^[\w./:@-]+$/.test(m)) throw new ValidationError("model is not a model name");
            return m;
          })(),
    notify: parseNotify(b.notify, opts.members),
    // Only when set, like channels: a config without a limit round-trips unchanged.
    ...((limit) => (limit === null ? {} : { cost_limit_usd: limit }))(costLimit(b.cost_limit_usd)),
    ...(Array.isArray(b.channels) && b.channels.length
      ? {
          channels: (() => {
            if (b.channels.length > MAX_WATCHED_CHANNELS) throw new ValidationError(`channels: at most ${MAX_WATCHED_CHANNELS}`);
            const list = b.channels.map((c: unknown, i: number) => parseChannelWatch(c, `channels[${i}]`));
            if (new Set(list.map((c) => c.channel)).size !== list.length) throw new ValidationError("channels: each channel once");
            return list;
          })(),
        }
      : {}),
  };
}

/**
 * May the agent propose at this node id? Empty `propose` = nowhere; ["*"] =
 * anywhere inside its read scope; otherwise inside the named folders (which
 * the config already holds inside `read`).
 */
export function mayProposeIn(nodeId: string, scope: { read: string[]; propose: string[] }): boolean {
  if (!scope.propose.length) return false;
  if (scope.propose[0] === "*") return inFolders(nodeId, scope.read);
  return inFolders(nodeId, scope.propose);
}

/** Is this node id inside one of these folders? Empty list = everywhere. */
export function inFolders(nodeId: string, list: string[]): boolean {
  if (!list.length) return true;
  const rel = nodeId.replace(/^nodes\//, "");
  return list.some((f) => rel.startsWith(`${f}/`));
}
