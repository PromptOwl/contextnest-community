/**
 * Personal DMs in Slack (PO-2195): the Block Kit for contract.ts
 * PersonalMessage. Pure. The words are core/personal-model.ts's; this file adds
 * layout and escaping, so a title can't become a mention or a link.
 */
import type { PersonalMessage } from "../../contract.js";
import { personalText } from "../../core/personal-model.js";
import { ACTION, esc } from "./blockkit.js";
import { context, safeUrl, section, urlButton, type Block } from "./dm-blocks.js";

export function renderPersonal(msg: PersonalMessage): { text: string; blocks: Block[] } {
  const text = esc(personalText(msg));
  const blocks: Block[] = [section(text)];
  const item = msg.kind === "item" ? msg.model : null;
  if (item) blocks.push(context([`${esc(item.nest)} · Turn these messages off on your Account page.`]));
  const url = safeUrl(msg.kind === "item" ? msg.model.link : msg.myWorkUrl);
  if (url) blocks.push({ type: "actions", block_id: "personal_open", elements: [urlButton(item ? "Open in ContextNest" : "Open My Work", ACTION.reviewOpen, url)] });
  return { text, blocks };
}
