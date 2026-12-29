/**
 * Mark a task done, or open again, the way every surface does it: the nest's
 * done tags (settings.done_tags) and stage group (task rules). One rule for
 * Home's rail, My Work and a task line's checkbox in a document (PO-1854).
 */
import type { QueryClient } from "@tanstack/react-query";
import * as api from "./api";
import { reads } from "./queries";
import { markDoneTags } from "./my-work-tasks";
import { stageNamespace, withStage } from "./task-details";

const bare = (t: string) => t.replace(/^#/, "").toLowerCase();

/** The tags of a task opened again: out of every done tag, back in the nest's default stage. */
export function reopenTags(tags: readonly string[], ns: string, doneTags: readonly string[], defaultStage?: string): string[] {
  const done = new Set(doneTags.map(bare));
  const rest = tags.filter((t) => !done.has(bare(t)));
  const stage = defaultStage ? bare(defaultStage) : "";
  const i = stage.indexOf(":");
  return i > 0 && stage.slice(0, i) === ns ? withStage(rest, ns, stage.slice(i + 1)) : rest;
}

export async function setTaskDone(qc: QueryClient, nestId: string, nodeId: string, done: boolean): Promise<void> {
  const [settings, { node }] = await Promise.all([
    qc.fetchQuery(reads.settings(nestId)) as Promise<any>,
    api.getNode(nestId, nodeId),
  ]);
  const rules = settings?.task_rules;
  const ns = stageNamespace(rules);
  const doneTags: string[] = settings?.done_tags ?? ["done"];
  const tags = done
    ? markDoneTags(node?.tags ?? [], ns, doneTags, rules?.stage_order)
    : reopenTags(node?.tags ?? [], ns, doneTags, rules?.default_stage_tag);
  await api.updateNode(nestId, nodeId, { tags });
}
