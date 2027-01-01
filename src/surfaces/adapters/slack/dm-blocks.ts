/** Block Kit pieces shared by the DMs the Nest app sends: approvals and personal DMs. */
import { LIMITS, clip, validateBlocks } from "./blockkit.js";

export type Block = Record<string, any>;

export const safeUrl = (u: string | null | undefined) => (u && /^https:\/\/[^\s<>|]+$/.test(u) ? u : null);
export const section = (text: string): Block => ({ type: "section", text: { type: "mrkdwn", text: clip(text, LIMITS.sectionText) } });
export const context = (lines: string[]): Block => ({ type: "context", elements: lines.slice(0, LIMITS.contextElements).map((t) => ({ type: "mrkdwn", text: clip(t, 2000) })) });
export const urlButton = (text: string, actionId: string, url: string): Block => ({ type: "button", text: { type: "plain_text", text: clip(text, LIMITS.buttonText), emoji: true }, action_id: actionId, url });

/** Every DM is checked against Slack's limits before it is sent. */
export const dmBlocksValid = (blocks: Block[]): boolean => validateBlocks(blocks, "message").length === 0;
