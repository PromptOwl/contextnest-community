import { Hono } from "hono";
import { credentialMayContribute } from "../governance/org-contribution.js";
import type { Context } from "hono";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import type { AuthEnv } from "../auth/middleware.js";
import { engineCache } from "../nodes/engine.js";
import { getDb } from "../db/client.js";
import {
  TOOL_DEFINITIONS,
  MCP_READ_TOOLS,
  MCP_ADMIN_TOOLS,
  toolShape,
  toolError,
  handleToolCall,
  toCallToolResult,
} from "./tools.js";
import { toolAnnotations, toolTitle } from "./annotations.js";
import { SERVICE_VERSION } from "../shared/version.js";
import { HEADLESS_READER_TOOLS } from "../auth/headless.js";
import { isAgentPrincipalEmail } from "../agents/principals.js";
import { WORKFLOW_TOOL_DEFINITIONS } from "./workflow-tools.js";
import { STREAM_TOOL, streamToolEnabled } from "./stream-tool.js";
import { AGENT_TOOL_DEFINITIONS } from "./agent-tools.js";
import { METACOGNITION_TOOL_DEFINITIONS } from "./metacognition-tools.js";
import { metacognitionEnabled } from "../metacognition/manage.js";
import { SURFACES_TOOL_DEFINITIONS } from "./surfaces-tools.js";
import { surfacesEnabled } from "../surfaces/flags.js";
import { requestBaseUrl } from "../shared/base-url.js";
import {
  attributeRequest,
  connectionClient,
} from "../shared/client-metadata.js";
import { config } from "../config.js";
import { CHANNEL_TOOL_DEFINITIONS, READ_KEY_TOOL_VIEWS, READ_ONLY_KEY_REFUSAL } from "./channel-tools.js";
import { CHAT_READ_KEY_TOOL_VIEWS, CHAT_TOOL_DEFINITIONS } from "./chat-tools.js";
import { MY_WORK_TOOL_DEFINITIONS } from "./my-work-tools.js";
import { STREAM_TOOL_DEFINITIONS } from "./stream-tools.js";
import { OPENS_ON_TOOL_DEFINITION } from "./opens-on-tool.js";
import { EMAIL_SETTINGS_TOOL_DEFINITION, NEST_EMAIL_READ_KEY_VIEWS, NEST_EMAIL_TOOL_DEFINITION } from "./nest-email-tool.js";
import { SERVICE_DESK_READ_KEY_VIEWS, SERVICE_DESK_TOOL_DEFINITIONS } from "./service-desk-tools.js";
import { NEST_STREAM_TOOL_DEFINITIONS } from "./nest-stream-tool.js";
import { NEST_SETUP_TOOL_DEFINITION } from "./nest-setup-tool.js";
import { MEMORY_RULE_TOOL_DEFINITIONS, MEMORY_READ_KEY_TOOL_VIEWS } from "./memory-rules-tool.js";
import { CONVERT_TOOL, convertReadKeyRefusal } from "./convert-tool.js";
import { MESSAGE_TOOL_DEFINITIONS } from "./message-tools.js";
import { MEMORY_CHANNEL_TOOLS, MEMORY_TOOL_DEFINITIONS } from "./memory-tools.js";
import { ASK_NEST_TOOL, ASK_NEST_TOOL_DEFINITION, NEST_AGENT_TOOL_DEFINITIONS, askReadOnlyRefusal } from "./nest-agent-tools.js";
import { HIRE_TOOL_DEFINITIONS, HIRE_READ_KEY_TOOL_VIEWS } from "./hire-tools.js";
import { DISTILL_READ_KEY_TOOL_VIEWS, DISTILL_TOOL_DEFINITIONS, withheldTools } from "./distill-tools.js";
import { isInitializeRequest, nestConnectInstructions, peekJsonRpc } from "./connect-instructions.js";

export const mcpRoutes = new Hono<AuthEnv>();

async function getCaller(
  userId: string,
): Promise<{ email: string; headless: boolean; person: boolean }> {
  const db = getDb();
  const user = await db.get(
    `SELECT u.email, u.is_service,
            (SELECT 1 FROM system_accounts sa WHERE sa.user_id = u.id) AS is_system
       FROM users u WHERE u.id = ?`,
    [userId],
  ) as
    | { email: string; is_service: number | null; is_system: number | null }
    | undefined;
  return {
    email: user?.email || "anonymous@localhost",
    // A named system (CU-wdqcq0538g) is a service identity but not a headless
    // reader — it gets its collaborator-row access, not the reader clamp.
    // Nor is a hired agent's own identity (agents/principals.ts): an editor
    // of its one nest, offered the tools an editor is.
    headless: !!user?.is_service && !user?.is_system && !isAgentPrincipalEmail(user?.email),
    person: !user?.is_service,
  };
}

/**
 * Every tool this endpoint defines right now, before any per-caller filter.
 * Read per request, so flipping a flag takes effect at once.
 */
export function nestToolDefinitions() {
  // Advertise the workflow-plane tools only when the flag is on — the same
  // gate the REST requireWorkflowPlane middleware applies. Metacognition
  // tools need FEATURE_METACOGNITION as well (the REST requireMetacognition
  // gate), and are admin tools on top.
  return [
    ...(config.FEATURE_WORKFLOW_PLANE
      ? [
          ...TOOL_DEFINITIONS,
          ...WORKFLOW_TOOL_DEFINITIONS,
          ...AGENT_TOOL_DEFINITIONS,
          ...(metacognitionEnabled() ? METACOGNITION_TOOL_DEFINITIONS : []),
          ...(surfacesEnabled() ? SURFACES_TOOL_DEFINITIONS : []),
        ]
      : TOOL_DEFINITIONS),
    // Channels (PO-1179): their own experimental switch, independent of the
    // workflow plane.
    ...(config.EXPERIMENTAL_AGENT_STREAM ? [...CHANNEL_TOOL_DEFINITIONS, ...MESSAGE_TOOL_DEFINITIONS] : []),
    // Team chat C2 (PO-1197): conversations, membership, preferences,
    // presence — the same switch (TEAM_CHAT_ENABLED, alias above).
    ...(config.TEAM_CHAT_ENABLED ? CHAT_TOOL_DEFINITIONS : []),
    // The nest in the conversation (team chat C7, PO-1198): the channels switch.
    ...(config.EXPERIMENTAL_AGENT_STREAM ? NEST_AGENT_TOOL_DEFINITIONS : []),
    // Asking the nest (Email a nest §5.8): needs only Hootie, not team chat.
    ...(config.HOOTIE_ENABLED ? [ASK_NEST_TOOL_DEFINITION] : []),
    // Hire agents and recommend them (PO-1201): the same switch as channels.
    ...(config.EXPERIMENTAL_AGENT_STREAM ? HIRE_TOOL_DEFINITIONS : []),
    // My Work (PO-1180): the caller's queue, mentions included. Not behind the
    // channels switch — document-comment mentions work without channels.
    ...MY_WORK_TOOL_DEFINITIONS,
    // Promote a thread to a node (PO-1181): document threads too, so not
    // behind the channels switch.
    ...STREAM_TOOL_DEFINITIONS,
    // Where the nest opens (PO-1627, One nest shape): Chat, Documents or Stream.
    OPENS_ON_TOOL_DEFINITION,
    // A person's own switch for emails about the nest, and the nest's
    // "Email the nest" switch (Email a nest); your email settings, this nest only.
    NEST_EMAIL_TOOL_DEFINITION,
    EMAIL_SETTINGS_TOOL_DEFINITION,
    // Service desk (its own switch): requests, replies, notes, held mail, settings.
    ...(config.SERVICE_DESK_ENABLED ? SERVICE_DESK_TOOL_DEFINITIONS : []),
    // The nest's Stream (PO-1629, One nest shape): read it, and decide an outside edit.
    ...NEST_STREAM_TOOL_DEFINITIONS,
    // The nest's Setup page, read in one call (PO-1635).
    NEST_SETUP_TOOL_DEFINITION,
    // Distill into this nest (PO-1955): start, jobs, schedules.
    ...DISTILL_TOOL_DEFINITIONS,
    // Setup › Memory (Learn and Forget rules) and the agents' retire / merge / new proposals.
    ...MEMORY_RULE_TOOL_DEFINITIONS,
    // Memory snowball (team chat C6, PO-1199): remember / correct / the
    // decision ledger always (document threads too); the channel knowledge
    // view and the watcher follow the channels switch.
    ...MEMORY_TOOL_DEFINITIONS.filter((t) => config.EXPERIMENTAL_AGENT_STREAM || !MEMORY_CHANNEL_TOOLS.has(t.name)),
  ];
}

/**
 * A tool as tools/list shows it to this key. A tool that also writes is
 * offered to a read-only key as what that key can do with it: a narrower
 * schema and read-only hints (AC-AX-06). Both MCP addresses use it.
 */
export function toolOffer(tool: { name: string; description: string; inputSchema: unknown }, capability: "read" | "write") {
  const view = capability === "read" ? readKeyToolView(tool.name) : undefined;
  if (!view) return { title: toolTitle(tool.name), description: tool.description, inputSchema: toolShape(tool.name, tool.inputSchema), annotations: toolAnnotations(tool.name) };
  // On /mcp the tool also takes a nest.
  const nest = (tool.inputSchema as { properties?: { nest?: unknown } }).properties?.nest;
  const schema = nest ? { ...view.schema, properties: { nest, ...view.schema.properties } } : view.schema;
  return { title: view.annotations.title, description: view.description, inputSchema: toolShape(tool.name, schema), annotations: view.annotations };
}

/**
 * A read-only key calling a tool it is not offered (PO-1190, AC-AX-06). The
 * SDK answers an unregistered name "Tool … not found", which sends an agent
 * looking for a tool that exists; say what is actually wrong. Only for a
 * single tools/call naming a tool this endpoint really defines — an unknown
 * name stays unknown — and nothing is executed. One code path for every MCP
 * endpoint: per nest, server-level and the /mcp/nests/<id> deep link.
 */
export async function readOnlyKeyRefusal(
  req: Request,
  defines: (name: string) => boolean,
  explain?: (name: string, args: Record<string, unknown>) => Promise<string | null>,
): Promise<Response | null> {
  const msg = await peekJsonRpc(req);
  if (!msg || msg.method !== "tools/call") return null;
  const params = msg.params as { name?: unknown; arguments?: Record<string, unknown> } | undefined;
  const name = params?.name;
  if (typeof name !== "string" || MCP_READ_TOOLS.has(name)) return null;
  if (!defines(name)) return null;
  const named = (await explain?.(name, params?.arguments ?? {})) ?? null;
  const text =
    name === ASK_NEST_TOOL
      ? askReadOnlyRefusal("key")
      : named
        ? `${named} ${READ_ONLY_KEY_REFUSAL}`
        : `${READ_ONLY_KEY_REFUSAL} ("${name}" writes.)`;
  return Response.json({
    jsonrpc: "2.0",
    id: msg.id ?? null,
    result: toCallToolResult(toolError(text, "UNAUTHORIZED_ACTION")),
  });
}

/** A dual tool as a read-only key sees it: the read part, with read-only hints. */
const READ_KEY_VIEWS: Record<string, (typeof READ_KEY_TOOL_VIEWS)[string]> = {
  ...READ_KEY_TOOL_VIEWS,
  ...CHAT_READ_KEY_TOOL_VIEWS,
  ...HIRE_READ_KEY_TOOL_VIEWS,
  ...NEST_EMAIL_READ_KEY_VIEWS,
  ...SERVICE_DESK_READ_KEY_VIEWS,
  ...MEMORY_READ_KEY_TOOL_VIEWS,
  ...DISTILL_READ_KEY_TOOL_VIEWS,
};
export function readKeyToolView(name: string): (typeof READ_KEY_TOOL_VIEWS)[string] | undefined {
  return Object.hasOwn(READ_KEY_VIEWS, name) ? READ_KEY_VIEWS[name] : undefined;
}

function createMcpServerForNest(
  nestId: string,
  userId: string,
  userEmail: string,
  baseUrl: string,
  apiKeyId: string | null,
  apiKeyLabel: string | null,
  c: Context<AuthEnv>,
  headless = false,
  capability: "read" | "write" = "write",
  /** A person holding a full credential who administers this nest — gates
   *  MCP_ADMIN_TOOLS (each call is re-checked in the service layer). */
  isNestAdmin = false,
  /** Returned in the `initialize` result — CONTEXT.md plus the nest's
   *  always-include documents (connect-instructions.ts). */
  instructions?: string,
  /** Tools this identity is not offered. */
  withheld: ReadonlySet<string> = new Set(),
): McpServer {
  const server = new McpServer(
    { name: `contextnest-${nestId}`, title: "ContextNest", version: SERVICE_VERSION },
    { capabilities: { tools: {} }, ...(instructions ? { instructions } : {}) },
  );

  const allDefs = nestToolDefinitions();
  // A headless access key is offered only the tools it may call (CU-wdqcq0314u);
  // handleToolCall refuses the rest regardless.
  const toolDefs = headless
    ? allDefs.filter((t) => HEADLESS_READER_TOOLS.has(t.name))
    : allDefs;

  for (const tool of toolDefs) {
    // A read-only key is only ADVERTISED the read tools, so tools/list tells
    // the agent the truth. runTool still refuses a write tool on its own
    // (the SDK answers an unregistered name with an error before that).
    if (capability === "read" && !MCP_READ_TOOLS.has(tool.name)) continue;
    // The document stream exists only while its experimental switch is on.
    if (tool.name === STREAM_TOOL && !streamToolEnabled()) continue;
    // Admin tools are only advertised to the people who may use them.
    if (MCP_ADMIN_TOOLS.has(tool.name) && !isNestAdmin) continue;
    if (withheld.has(tool.name)) continue;
    // `client` is validated against the engine's own schema in handleToolCall.
    server.registerTool(tool.name, toolOffer(tool, capability), async (args: Record<string, any>) => {
      const engine = await engineCache.get(nestId);
      // Caller attribution (§9.4.2), resolved HERE rather than when the server
      // was built: the `initialize` handshake completes inside the transport,
      // so `clientInfo` only exists once a call is being served. A `client`
      // sent with the tool call itself still wins, per key, in handleToolCall.
      // `attributeRequest` also stashes this on the request for the REST trace
      // middleware; that is inert here, since app.ts skips `/mcp` paths and the
      // MCP row is written by the tool logger with the FULLY merged client (the
      // tool call's own `client` wins over what is derived here).
      const client = attributeRequest(c, undefined, connectionClient(server));
      // Audit logging happens inside handleToolCall (covers per-nest +
      // server-level MCP, and thrown calls).
      const out = await handleToolCall(tool.name, args, {
        storage: engine.storage,
        queryEngine: engine.query,
        versionManager: engine.versions,
        nestId,
        userId,
        userEmail,
        baseUrl,
        apiKeyId,
        apiKeyLabel,
        client,
        capability,
        contributorCredential: credentialMayContribute(c),
        ownCredential: credentialMayContribute(c, { allowNestScope: true }),
        surface: "nest_mcp",
        // An unscoped credential may read its cross-nest queue here, as it
        // could from GET /me/work (context_my_work).
        crossNest: !c.get("nestScope"),
      });
      return toCallToolResult(out);
    });
  }

  return server;
}

/**
 * Stateless transport: POST only. No standalone SSE stream and no session to
 * delete, so GET/DELETE (and anything else) answer 405 — the spec's "no stream
 * offered". Serving GET instead built a full server, opened an SSE stream and
 * closed it at once — clients reconnected in a tight loop and pinned prod's
 * CPU (Nov 2026 incident). OPTIONS never gets here: cors() answers it first.
 */
export const mcpNoStream = (c: Context) =>
  c.json(
    { jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed." }, id: null },
    405,
    { Allow: "POST" },
  );

// POST /nests/:nestId/mcp
mcpRoutes.post("/", async (c) => {
  const nestId = c.req.param("nestId")!;
  const userId = c.get("userId");
  if (c.get("keyCapability") === "read") {
    const refused = await readOnlyKeyRefusal(
      c.req.raw,
      (name) => nestToolDefinitions().some((t) => t.name === name),
      // Converting names the document the key can't change (PO-1854 EX-18).
      async (name, args) =>
        name === CONVERT_TOOL
          ? convertReadKeyRefusal(nestId, { userId, userEmail: (await getCaller(userId)).email }, args)
          : null,
    );
    if (refused) return refused;
  }
  const caller = await getCaller(userId);
  // The connect message carries the nest's rules (CU-wdqcq05rn0). Resolved
  // only for the initialize request — every tool call rebuilds this server.
  const instructions = (await isInitializeRequest(c.req.raw))
    ? await nestConnectInstructions(
        nestId,
        { userId, userEmail: caller.email },
        { headless: caller.headless },
      )
    : undefined;
  // Create a fresh server per request (stateless) with the current user's identity
  const server = createMcpServerForNest(
    nestId,
    userId,
    caller.email,
    requestBaseUrl(c.req.url),
    c.get("apiKeyId") ?? null,
    c.get("apiKeyLabel") ?? null,
    c,
    caller.headless,
    c.get("keyCapability") ?? "write",
    caller.person &&
      (c.get("keyCapability") ?? "write") === "write" &&
      (c.get("nestPermission") === "owner" || c.get("nestPermission") === "admin"),
    instructions,
    await withheldTools(c.req.raw, caller.email),
  );

  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });

  await server.server.connect(transport);

  try {
    const response = await transport.handleRequest(c.req.raw);
    return response;
  } finally {
    await transport.close();
    await server.server.close();
  }
});
mcpRoutes.all("/", mcpNoStream);
