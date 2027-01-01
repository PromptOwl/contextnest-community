/**
 * Personal DMs (PO-2195): an assignment, a comment, a reply or a mention
 * reaches the person as a DM from the Nest app, as well as in their inbox.
 *
 * Surface-neutral. The inbox already decided who hears about what; this
 * service only decides whether that row is also a DM: the admin switch
 * (`personal_dm`), the person's own switch for that type, a linked account, and
 * access to the document, checked again now. Delivery, the message log and the
 * burst rule are dm-delivery.ts, shared with review DMs. A new surface takes
 * part by implementing `sendPersonal` on its connector.
 */
import { v4 as uuid } from "uuid";
import { getDb } from "../../db/client.js";
import { canOpenNode } from "../../governance/mention-notify.js";
import { docLink } from "../../governance/title-resolver.js";
import { isServiceAddress } from "../../shared/service-address.js";
import type { ApprovalMessageRef, PersonalMessage } from "../contract.js";
import { dmSwitchFor, personalText } from "../core/personal-model.js";
import { logCaught } from "../log.js";
import type { InboxEvent } from "../personal-dm-hook.js";
import { dmErrorCode, dmLinks, dmTransport, foldBurst, logDm, myWorkUrl, overBurst, type BurstSort, type DmLink } from "./dm-delivery.js";
import { getSettings } from "./settings-service.js";

const iso = () => new Date().toISOString();

async function send(link: DmLink, msg: PersonalMessage, replace: ApprovalMessageRef | null = null): Promise<ApprovalMessageRef> {
  const t = await dmTransport(link.install_id, "sendPersonal");
  return t.connector.sendPersonal(t.install, link.surface_user_id, msg, replace);
}

const PERSONAL_BURST: BurstSort = {
  table: "surface_personal_dms",
  item: "item",
  step: "dm",
  what: "Notifications summary",
  text: (count) => personalText({ kind: "summary", count, myWorkUrl: null }),
  put: (link, count, replace) => send(link, { kind: "summary", count, myWorkUrl: myWorkUrl() }, replace),
};

/** Send one inbox row as a DM to each account the person linked. Returns how many went out. */
export async function sendPersonalDm(evt: InboxEvent): Promise<number> {
  const sw = dmSwitchFor(evt.kind, evt.nodeId);
  if (!sw || !evt.nestId || !evt.nodeId || isServiceAddress(evt.userEmail)) return 0;
  if (!(await getSettings()).personal_dm) return 0;
  const db = getDb();
  const user = (await db.get("SELECT id, email, is_service FROM users WHERE LOWER(email) = LOWER(?)", [evt.userEmail])) as
    | { id: string; email: string; is_service: number | null }
    | undefined;
  if (!user || user.is_service) return 0;
  const links = (await dmLinks(user.id, "sendPersonal")).filter((l) => l[sw]);
  if (!links.length || !(await canOpenNode(evt.nestId, evt.nodeId, user.id, user.email))) return 0;
  const nest = ((await db.get("SELECT name FROM nests WHERE id = ?", [evt.nestId])) as { name?: string } | undefined)?.name || evt.nestId;
  const msg: PersonalMessage = { kind: "item", model: { text: evt.text, nest, link: docLink(evt.nestId, evt.nodeId) || null } };
  let sent = 0;
  for (const link of links) if (await sendOne(evt, user.email.toLowerCase(), link, msg)) sent++;
  return sent;
}

async function sendOne(evt: InboxEvent, email: string, link: DmLink, msg: PersonalMessage): Promise<boolean> {
  const db = getDb();
  const id = uuid();
  const now = Date.now();
  const at = new Date(now).toISOString();
  const claimed = await db.run(
    `INSERT INTO surface_personal_dms (id, install_id, kind, notification_id, community_user_id, surface_user_id, link_id, state, created_at, updated_at)
     VALUES (?, ?, 'item', ?, ?, ?, ?, 'sending', ?, ?) ON CONFLICT DO NOTHING`,
    [id, link.install_id, evt.id, link.community_user_id, link.surface_user_id, link.id, at, at],
  );
  if (!claimed.changes) return false; // this row already went to this account
  if (await overBurst(PERSONAL_BURST, link, now)) {
    await db.run("UPDATE surface_personal_dms SET state = 'batched', updated_at = ? WHERE id = ?", [iso(), id]);
    await foldBurst(PERSONAL_BURST, link, email, now);
    return false;
  }
  const log = { surface: link.surface, email, nestId: evt.nestId, nodeId: evt.nodeId, what: `Notification: ${evt.kind}`, text: personalText(msg) };
  try {
    const out = await send(link, msg);
    await db.run("UPDATE surface_personal_dms SET state = 'sent', conversation_id = ?, message_id = ?, updated_at = ? WHERE id = ?", [out.conversation_id, out.message_id, iso(), id]);
    await logDm({ ...log, ok: true });
    return true;
  } catch (err) {
    const code = dmErrorCode(link.surface, err);
    logCaught("dm", err, { install: link.install_id, call: "personal_dm" }, "warn");
    await db.run("UPDATE surface_personal_dms SET state = 'failed', error = ?, updated_at = ? WHERE id = ?", [code, iso(), id]);
    await logDm({ ...log, ok: false, error: code });
    return false;
  }
}
