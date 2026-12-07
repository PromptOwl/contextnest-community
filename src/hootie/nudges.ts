/**
 * Event nudges (PO-1654): the inbox rows behind Hootie's short cards on Home.
 *
 * Most events already write an inbox row where they happen: a review asked of
 * you (review_requested), a task given to you (assigned), an @mention
 * (mention), a reply on your thread (comment_reply). Two did not:
 *
 *   external_edit  a document you wrote was edited outside the app: written
 *                  when the drift scan stages the edit (external-edit-service),
 *                  for the document's author, only if they can still open it;
 *   task_due       a task of yours is due or overdue: written when you open
 *                  Home (the moment we know you are here), once per task and
 *                  due date. There is no timer: a due date passing is not an
 *                  event the server sees, and nothing polls for it.
 *
 * No model is called. Home's chat turns new rows into cards (the briefing's
 * own lines), and the bell lists them like any notification.
 */
import { getDb } from "../db/client.js";
import { insertNotification } from "../notify/inbox.js";
import type { BriefLine } from "./briefing-types.js";
import { refreshSystemDocs, words } from "./system-nest.js";

/** The inbox wording is a document in the Hootie system nest (cards/nudges). */
const msg = (key: string, vars: Record<string, string>) => words("cards/nudges", "messages", key, vars);

async function exists(email: string, kind: string, subjectId: string, message: string): Promise<boolean> {
  return !!(await getDb().get(
    "SELECT 1 AS x FROM notifications WHERE LOWER(user_email) = LOWER(?) AND kind = ? AND subject_id = ? AND message = ? LIMIT 1",
    [email, kind, subjectId, message],
  ));
}

/** Due and overdue tasks in this person's briefing → one inbox row each. */
export async function notifyDueTasks(email: string, lines: BriefLine[], today: string): Promise<number> {
  let n = 0;
  for (const l of lines) {
    if (l.kind !== "task" || !l.due || l.due > today) continue;
    const message = msg(l.due < today ? "task_overdue" : "task_due_today", { title: l.title, due: l.due });
    try {
      if (await exists(email, "task_due", l.node_id, message)) continue;
      await insertNotification({ nestId: l.nest_id, userEmail: email, kind: "task_due", subjectId: l.node_id, message }, { nodeId: l.node_id });
      n++;
    } catch (err) {
      console.error("[hootie] due-task notification failed", l.nest_id, l.node_id, err);
    }
  }
  return n;
}

/**
 * A document's file changed behind the server's back and the scan staged it:
 * tell the person who wrote it, if they can still open it. Best-effort, like
 * every fan-out: a failure here never fails the scan.
 */
export async function notifyExternalEdit(nestId: string, nodeId: string): Promise<void> {
  try {
    await refreshSystemDocs().catch(() => undefined);
    const { ownersOf } = await import("./briefing.js");
    const owner = (await ownersOf([{ nest: nestId, node: nodeId }])).get(`${nestId}\u0000${nodeId}`);
    if (!owner) return;
    const user = (await getDb().get("SELECT id FROM users WHERE LOWER(email) = LOWER(?)", [owner])) as { id: string } | undefined;
    if (!user) return;
    const { canOpenNode } = await import("../governance/mention-notify.js");
    if (!(await canOpenNode(nestId, nodeId, user.id, owner).catch(() => false))) return;
    const row = (await getDb().get("SELECT title FROM node_index WHERE nest_id = ? AND node_id = ?", [nestId, nodeId])) as { title: string } | undefined;
    const message = msg("external_edit", { title: row?.title || nodeId });
    // The scan only stages (created) once per edit; an unread row already
    // saying so is enough for a second edit before the first was read.
    const unread = await getDb().get(
      "SELECT 1 AS x FROM notifications WHERE LOWER(user_email) = LOWER(?) AND kind = 'external_edit' AND subject_id = ? AND nest_id = ? AND read_at IS NULL LIMIT 1",
      [owner, nodeId, nestId],
    );
    if (unread) return;
    await insertNotification({ nestId, userEmail: owner, kind: "external_edit", subjectId: nodeId, message }, { nodeId });
  } catch (err) {
    console.error("[hootie] external-edit notification failed", nestId, nodeId, err);
  }
}
