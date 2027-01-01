/** po-1998: the task panel reads the census and the open task, never the nest's full list. */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClientProvider } from "@tanstack/react-query";
import { TaskDetails } from "./TaskDetails";
import { createQueryClient, keys } from "../../lib/queries";

const NEST = "nest-1";
const render = (props: Partial<Parameters<typeof TaskDetails>[0]> = {}) => {
  const qc = createQueryClient();
  qc.setQueryData(keys.settings(NEST), { task_rules: { stage_order: ["backlog", "done"] }, done_tags: ["done"] } as any);
  qc.setQueryData(keys.census(NEST), { census: null, tagNames: ["gtm", "stage:backlog", "stage:icebox"] } as any);
  const html = renderToStaticMarkup(
    <QueryClientProvider client={qc}>
      <TaskDetails nestId={NEST} nodeId="nodes/t" tags={["stage:backlog"]} due="2020-01-01" canEdit {...props} />
    </QueryClientProvider>,
  );
  return { html, qc };
};

describe("po-1998: TaskDetails without the full node list", () => {
  it("EX-2: offers a stage in use outside the nest's order, and does not ask for the full list", () => {
    const { html, qc } = render();
    expect(html).toContain('<option value="icebox">');
    expect(qc.getQueryCache().find({ queryKey: keys.nodesMeta(NEST) })).toBeUndefined();
  });

  it("EX-3: a completed task with a past due date is not overdue; an open one is", () => {
    expect(render({ completedAt: "2026-12-01T00:00:00.000Z" }).html).not.toContain("task-overdue");
    expect(render().html).toContain("task-overdue");
  });

  it("EX-4: a task not saved yet offers the same stages", () => {
    expect(render({ nodeId: undefined, onChange: () => {} }).html).toContain('<option value="icebox">');
  });
});
