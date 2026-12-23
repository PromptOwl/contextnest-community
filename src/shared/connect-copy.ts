/**
 * How a person connects their agent to one nest: the strings the welcome
 * email (src/email-nest/welcome.ts) and the UI (Connect modal, onboarding
 * tiles) both show, so they never drift (PRD §5.2.9, §7.1). Pure: no config,
 * no DB. The UI imports this file directly, as it does shared/glossary-words.
 *
 * Carries no key, token or secret: only addresses and steps.
 */

export interface ConnectOptions {
  /** Public base URL, no trailing slash. */
  base: string;
  nestId: string;
  /** Local label for `claude mcp add` (connectSlug). */
  slug: string;
  /** The server signs each person in (MCP OAuth on and PUBLIC_BASE_URL set). */
  oauth: boolean;
  /** The assistant is on (HOOTIE_ENABLED): add the "can ask" line. */
  hootie: boolean;
  /** AUTH_MODE=open: no sign-in at all. */
  openMode: boolean;
  /** The assistant's display name (effectiveHootieBrand().name). */
  name?: string;
}

const trimBase = (base: string) => base.replace(/\/+$/, "");

/** `<base>/mcp/nests/<id>`: the one address that signs a person in, scoped to this nest. */
export function nestDeepLink(base: string, nestId: string): string {
  return `${trimBase(base)}/mcp/nests/${nestId}`;
}

/** `<base>/nests/<id>/mcp`: the per-nest MCP endpoint a key (or open mode) uses. */
export function nestKeyMcpUrl(base: string, nestId: string): string {
  return `${trimBase(base)}/nests/${nestId}/mcp`;
}

/** The nest page with the Connect modal open. */
export function connectPageUrl(base: string, nestId: string): string {
  return `${trimBase(base)}/?nest=${nestId}&connect=1`;
}

/**
 * The local label in `claude mcp add` (PRD §7 slug rule): lower-case, every
 * run outside [a-z0-9] → "-", trimmed, cut to 40, trimmed again; empty →
 * "contextnest".
 */
export function connectSlug(name: string): string {
  const s = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/^-+|-+$/g, "");
  return s || "contextnest";
}

export function claudeCodeAddCommand(slug: string, url: string): string {
  return `claude mcp add --transport http ${slug} ${url}`;
}

/**
 * The words of the connect steps, shared by the welcome email and the
 * Connect modal (PRD §7.1, mock screen 6), so the two can't drift.
 */
export const CONNECT_COPY = {
  title: "Connect your agent",
  oauthLead: "One address connects your agent to this nest. You sign in as yourself.",
  claudeCode: "Claude Code",
  claudeCodeThen: "Then run /mcp and choose Authenticate.",
  claudeAi: "claude.ai and Claude Desktop",
  claudeAiSteps: "Customize > Connectors > Add custom connector, paste this address, click Add, then Connect, and sign in:",
  others: "Cursor, ChatGPT and other agents",
  othersSteps: (who: string) => `Add an MCP server with this address. Your agent opens a sign-in page; sign in as ${who}.`,
  keyFallback: "No sign-in support? Use an API key instead:",
  keyFallbackAction: "Make a key",
  keyMore: "Use an API key instead",
  oauthOff: "Sign-in for agents is off on this server.",
  keyHeading: "API key",
  keyLead: "Your agent connects with an API key you make in the nest. Never put a key in email. The address is:",
  keyHeader: "Send it as the header",
  keyHeaderValue: "Authorization: Bearer <key>",
  /** "Once connected, your agent can ask <name>:" — followed by the tool and its argument. */
  askLead: (name: string) => `Once connected, your agent can ask ${name}:`,
  askTool: "context_ask_nest",
  askArgs: '{"question": "..."}',
} as const;

/** The two lines that tell an agent how to ask the assistant. */
export function askLines(name = "Hootie"): string[] {
  return [`${CONNECT_COPY.askLead(name)} ${CONNECT_COPY.askTool}`, `with ${CONNECT_COPY.askArgs}.`];
}

/** Which connect block applies, and its addresses. */
export function connectParts(o: ConnectOptions) {
  const kind: "oauth" | "key" | "open" = o.openMode ? "open" : o.oauth ? "oauth" : "key";
  const deepLink = nestDeepLink(o.base, o.nestId);
  return {
    kind,
    deepLink,
    keyUrl: nestKeyMcpUrl(o.base, o.nestId),
    connectPage: connectPageUrl(o.base, o.nestId),
    claudeCode: claudeCodeAddCommand(o.slug, deepLink),
    ask: o.hootie ? askLines(o.name) : [],
  };
}

/**
 * The connect block's lines (without its heading), as plain text: prose
 * wraps at 72 columns, every URL or command stands on its own line indented
 * two spaces (PRD §7 line rule).
 */
export function connectLines(o: ConnectOptions): string[] {
  const p = connectParts(o);
  const ask = p.ask.length ? ["", ...p.ask] : [];
  if (p.kind === "oauth") {
    return [
      "One address connects your agent to this nest. You sign in as yourself;",
      "there is no key or password in this email.",
      "",
      "Claude Code:",
      `  ${p.claudeCode}`,
      `  ${CONNECT_COPY.claudeCodeThen}`,
      "",
      "claude.ai and Claude Desktop: Customize > Connectors > Add custom",
      "connector, paste this address, click Add, then Connect, and sign in:",
      `  ${p.deepLink}`,
      "",
      "Cursor, ChatGPT and other agents, step by step:",
      `  ${p.connectPage}`,
      ...ask,
    ];
  }
  if (p.kind === "open") {
    return [
      "Your agent connects without signing in:",
      `  ${p.keyUrl}`,
      "Steps for Claude, Cursor, ChatGPT and others:",
      `  ${p.connectPage}`,
      ...ask,
    ];
  }
  return [
    "Your agent connects with an API key you make in the nest (Connect >",
    "API key). Never put a key in email. The address is:",
    `  ${p.keyUrl}`,
    "Steps for Claude, Cursor, ChatGPT and others:",
    `  ${p.connectPage}`,
    ...ask,
  ];
}
