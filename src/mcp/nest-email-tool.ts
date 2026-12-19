/**
 * Email settings over MCP (Email a nest):
 *
 * - `context_nest_email`: this nest. Your own emails about it (`mode`, or
 *   rollup 1's `subscribed` shorthand: false → off, true → inherit), and the
 *   nest's "Email the nest" switch (`email_replies`, owner or admin).
 *   The twin of GET/PUT /nests/:id/email/me and the settings' email_replies.
 * - `context_email_settings`: your account (prd-s4 §12): how often you get
 *   email, your time zone, and per-nest overrides. The twin of
 *   GET/PATCH /me/email-settings. Server level and per nest; a nest-scoped
 *   key (and the per-nest endpoint) sees only that nest.
 *
 * Community-only: emails, their preferences and reply addresses are this
 * edition's tables, which the engine does not model. Schemas are generated
 * from zod (no inline literal, lint:mcp-schemas).
 *
 * Both are in MCP_READ_TOOLS so a read-only key can read; a write is refused
 * here for a read-only key.
 */
import { z } from "zod";
import { mcpInputSchema } from "../workflow/agent-event-schema.js";
import { isNestEmailMode, nestMode, NEST_MODE_REFUSAL, setNestMode, type NestEmailMode } from "../notify/email-prefs.js";
import { emailSettingsText, emailSettingsView, findMemberNest, SCOPED_KEY_ACCOUNT_REFUSAL, updateEmailSettings } from "../notify/email-settings.js";
import { nestEmailReplies, repliesAvailable, setNestEmailReplies } from "../email-nest/replies.js";
import { READ_ONLY_KEY_REFUSAL } from "./channel-tools.js";
import { mayManageNestEmail, NEST_EMAIL_NOT_MEMBER } from "../email-nest/member.js";
import { toolError, type McpToolContext, type ToolResult } from "./tools.js";

export const NEST_EMAIL_TOOL = "context_nest_email";
export const EMAIL_SETTINGS_TOOL = "context_email_settings";

const MODES = "digest, digest_twice, now, off";

export const NestEmailInput = z.object({
  mode: z
    .string()
    .optional()
    .describe(`How often you get emails about this nest: ${MODES}, or inherit (your account setting). Yourself only. Omit to read.`),
  subscribed: z
    .boolean()
    .optional()
    .describe("Shorthand: false sets this nest to off, true back to your account setting."),
  email_replies: z
    .boolean()
    .optional()
    .describe("The nest's \"Email the nest\" switch: whether people may ask it by replying to its emails. Owner or admin only."),
});

export const NEST_EMAIL_TOOL_DEFINITION = {
  name: NEST_EMAIL_TOOL,
  description:
    "Reads or sets email for this nest. `mode` (or the `subscribed` shorthand) is how often YOU get emails about it (yourself only). " +
    "`email_replies` is the nest's switch for asking it by replying to its emails (owner or admin). " +
    "Omit everything to read both, and whether replies are available to you. Writes need a read-write credential. Mirrors GET/PUT /nests/:id/email/me and PATCH /nests/:id/settings.",
  inputSchema: mcpInputSchema(NestEmailInput),
};

export const EmailSettingsInput = z.object({
  mode: z.string().optional().describe(`How often you get email: ${MODES}. Omit to keep it.`),
  time_zone: z.string().optional().describe("Your IANA time zone, such as America/New_York (set here, it is kept over the browser's)."),
  nest: z.string().optional().describe("A nest (id or name) to override, with nest_mode. On a nest's own endpoint it is that nest."),
  nest_mode: z.string().optional().describe(`That nest's setting: ${MODES}, or inherit.`),
});

export const EMAIL_SETTINGS_TOOL_DEFINITION = {
  name: EMAIL_SETTINGS_TOOL,
  description:
    "Reads or changes how often you get email from ContextNest: a morning digest (digest), morning and afternoon (digest_twice), " +
    "grouped as things need you (now), or off; your time zone; and per-nest overrides (nest + nest_mode). " +
    "Omit everything to read. Answers to questions you email always arrive. Mirrors GET/PATCH /me/email-settings.",
  inputSchema: mcpInputSchema(EmailSettingsInput),
};

type ReadKeyView = {
  description: string;
  schema: { type: "object"; properties: Record<string, unknown> };
  annotations: { title: string; readOnlyHint: boolean; destructiveHint: boolean; openWorldHint: boolean };
};

const READ_ONLY_ARG = "Setting it needs a read-write key; this key reads only.";

/** What a read-only key is offered: the reads, with read-only hints (AC-AX-06). */
export const NEST_EMAIL_READ_KEY_VIEWS: Record<string, ReadKeyView> = {
  [NEST_EMAIL_TOOL]: {
    description: "Reads your emails about this nest and its \"Email the nest\" switch (this key is read-only: it cannot change them).",
    // The write arguments stay declared so a set is refused in words, not silently dropped.
    schema: {
      type: "object" as const,
      properties: {
        mode: { type: "string", description: READ_ONLY_ARG },
        subscribed: { type: "boolean", description: READ_ONLY_ARG },
        email_replies: { type: "boolean", description: READ_ONLY_ARG },
      },
    },
    annotations: { title: "Read nest email settings", readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  [EMAIL_SETTINGS_TOOL]: {
    description: "Reads how often you get email, your time zone and your per-nest overrides (this key is read-only: it cannot change them).",
    schema: {
      type: "object" as const,
      properties: {
        mode: { type: "string", description: READ_ONLY_ARG },
        time_zone: { type: "string", description: READ_ONLY_ARG },
        nest: { type: "string", description: "A nest (id or name)." },
        nest_mode: { type: "string", description: READ_ONLY_ARG },
      },
    },
    annotations: { title: "Read email settings", readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
};

const given = (v: unknown) => v !== undefined && v !== null;

/** Whether a call writes (the OAuth scope and the read-only key both ask this). */
export function emailToolWrites(toolName: string, args?: Record<string, unknown>): boolean {
  if (toolName === NEST_EMAIL_TOOL) return given(args?.subscribed) || given(args?.mode) || given(args?.email_replies);
  if (toolName === EMAIL_SETTINGS_TOOL) return given(args?.mode) || given(args?.time_zone) || given(args?.nest_mode);
  return false;
}

export const AGENTS_NO_EMAIL = "Agents don't receive email.";
const ONLY_ADMIN = "Only the owner or an admin of this nest can turn email to it on or off.";

export async function runNestEmailTool(args: Record<string, any>, ctx: McpToolContext): Promise<ToolResult> {
  // Only a person added to the nest reads or sets their own email for it (prd.md
  // §11, §21 A4; prd-s4 §11): not a public or org-visible reader, not a server
  // admin through the override. The replies switch alone is the nest's setting,
  // with its own rule below (owner, admin, license-admin).
  const member = await mayManageNestEmail(ctx.nestId, ctx.userId);
  const repliesOnly = given(args.email_replies) && !given(args.mode) && !given(args.subscribed);
  if (!member && !repliesOnly) return toolError(NEST_EMAIL_NOT_MEMBER, "UNAUTHORIZED_ACTION");
  const read = async (prefix?: string): Promise<ToolResult> => {
    const mode = await nestMode(ctx.userId, ctx.nestId);
    const email_replies = await nestEmailReplies(ctx.nestId);
    const available = await repliesAvailable(ctx.nestId, ctx.userId);
    const you = mode === "off" ? "You don't get emails about this nest." : mode === "inherit" ? "You get emails about this nest (your account setting)." : `You get emails about this nest: ${mode}.`;
    const replies = email_replies ? (available ? "You can ask it by replying to its emails." : "Email to this nest is on.") : "Email to this nest is off.";
    return { text: [prefix, you, replies].filter(Boolean).join(" "), data: { mode, subscribed: mode !== "off", email_replies, available } };
  };
  if (!emailToolWrites(NEST_EMAIL_TOOL, args)) return read();
  if (given(args.subscribed) && typeof args.subscribed !== "boolean") return toolError("subscribed must be true or false.", "VALIDATION_FAILED");
  if (given(args.mode) && !isNestEmailMode(args.mode)) return toolError(NEST_MODE_REFUSAL, "VALIDATION_FAILED");
  if (given(args.email_replies) && typeof args.email_replies !== "boolean") return toolError("email_replies must be true or false.", "VALIDATION_FAILED");
  if (ctx.capability === "read") return toolError(READ_ONLY_KEY_REFUSAL, "UNAUTHORIZED_ACTION");
  if (given(args.email_replies)) {
    // The same rule as PATCH /nests/:id/settings: the owner, an admin, or the license-admin.
    const { resolveNestPermission } = await import("../shared/access.js");
    const { isLicenseAdminUserId } = await import("../auth/license.js");
    const permission = await resolveNestPermission(ctx.nestId, ctx.userId).catch(() => "none");
    const admin = permission === "owner" || permission === "admin" || (await isLicenseAdminUserId(ctx.userId));
    if (!admin) return toolError(ONLY_ADMIN, "UNAUTHORIZED_ACTION");
  }
  if (given(args.mode) || given(args.subscribed)) {
    const { agentPrincipalOf } = await import("../agents/principals.js");
    if (await agentPrincipalOf(ctx.userId)) return toolError(AGENTS_NO_EMAIL, "UNAUTHORIZED_ACTION");
    const mode: NestEmailMode = given(args.mode) ? (args.mode as NestEmailMode) : args.subscribed ? "inherit" : "off";
    await setNestMode(ctx.userId, ctx.nestId, mode);
  }
  if (given(args.email_replies)) await setNestEmailReplies(ctx.nestId, args.email_replies === true);
  if (!member) {
    const on = args.email_replies === true;
    return { text: `Saved. Email to this nest is ${on ? "on" : "off"}.`, data: { email_replies: on } };
  }
  return read("Saved.");
}

/**
 * `context_email_settings`. `onlyNestId`: the per-nest endpoint, or a
 * nest-scoped key at server level: only that nest is shown or changed.
 */
export async function runEmailSettingsTool(
  args: Record<string, any>,
  ctx: { userId: string; capability?: "read" | "write"; onlyNestId: string | null; perNest: boolean; keyScoped: boolean },
): Promise<ToolResult> {
  const { agentPrincipalOf } = await import("../agents/principals.js");
  if (await agentPrincipalOf(ctx.userId)) return toolError(AGENTS_NO_EMAIL, "UNAUTHORIZED_ACTION");
  const show = async (prefix = ""): Promise<ToolResult> => {
    const view = await emailSettingsView(ctx.userId, ctx.onlyNestId);
    const data = {
      mode: view.mode,
      time_zone: view.time_zone,
      time_zone_source: view.time_zone_source,
      effective_zone: view.effective_zone,
      nests: view.nests.map((n) => ({ nest: n.nest, name: n.name, mode: n.mode, effective: n.effective })),
    };
    return { text: `${prefix}${emailSettingsText(view)}`, data };
  };
  if (!emailToolWrites(EMAIL_SETTINGS_TOOL, args)) return show();
  if (ctx.capability === "read") return toolError(READ_ONLY_KEY_REFUSAL, "UNAUTHORIZED_ACTION");
  // A nest-scoped key changes only its nest's mode, never the account's (SF-2).
  if (ctx.keyScoped && (given(args.mode) || given(args.time_zone))) return toolError(SCOPED_KEY_ACCOUNT_REFUSAL, "UNAUTHORIZED_ACTION");
  let nestId: string | null = null;
  if (given(args.nest_mode)) {
    const ref = typeof args.nest === "string" ? args.nest.trim() : "";
    if (ctx.perNest && (!ref || ref === ctx.onlyNestId) && ctx.onlyNestId && (await mayManageNestEmail(ctx.onlyNestId, ctx.userId))) nestId = ctx.onlyNestId;
    else {
      const found = ref ? await findMemberNest(ctx.userId, ref, ctx.onlyNestId) : null;
      if (!found) {
        return toolError(`Nest not found or not accessible: "${ref}". Use nest_index to see what these credentials can read.`, "DOCUMENT_NOT_FOUND");
      }
      nestId = found.id;
    }
  }
  const r = await updateEmailSettings(ctx.userId, { mode: args.mode, time_zone: args.time_zone, source: "manual", nest: nestId, nest_mode: args.nest_mode });
  if ("error" in r) return toolError(r.error, "VALIDATION_FAILED");
  return show("Saved. ");
}
