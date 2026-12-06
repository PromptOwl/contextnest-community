/**
 * Hootie's confirm card (PO-1644; One nest shape EX-33..EX-35): a change
 * Hootie proposed shows what runs, where, for whom and the exact text, with
 * one Confirm, Edit and Cancel; changes proposed together share one card; a
 * removal is marked and asks twice.
 */
import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ConfirmCardView } from "./HootieCard";

const send = vi.fn();
const base = { kind: "confirm" as const, batch: "b1", strong: false, expires_at: "2026-12-05T12:30:00.000Z" };

describe("the confirm card", () => {
  it("one change: what, where, the fields, and Confirm / Edit / Cancel", () => {
    const html = renderToStaticMarkup(
      <ConfirmCardView
        send={send}
        card={{
          ...base,
          actions: [
            {
              id: "a1",
              tool: "context_create",
              title: "Create document",
              nest_id: "n-jun",
              nest_name: "Juniper rollout",
              effect: "add",
              fields: [
                { key: "title", label: "Title", value: "Follow up with Granite", editable: true },
                { key: "content", label: "Content", value: "Call their ops lead.", editable: true, long: true },
              ],
            },
          ],
        }}
      />,
    );
    expect(html).toContain("Confirm this change");
    expect(html).toContain("Create document");
    expect(html).toContain("· Juniper rollout");
    expect(html).toContain("Follow up with Granite");
    expect(html).toMatch(/data-testid="hootie-confirm"[^>]*>.*Confirm</);
    expect(html).toContain('data-testid="hootie-confirm-edit"');
    expect(html).toContain('data-testid="hootie-confirm-cancel"');
    expect(send).not.toHaveBeenCalled();
  });

  it("a message names who it reaches and its mentions", () => {
    const html = renderToStaticMarkup(
      <ConfirmCardView
        send={send}
        card={{
          ...base,
          actions: [
            {
              id: "a1",
              tool: "send_message",
              title: "Send a direct message",
              nest_id: "n-jun",
              nest_name: "Juniper rollout",
              effect: "add",
              recipients: ["Dana Okafor (dana@fernhill.test)", "Mentions: @Sam"],
              fields: [{ key: "body", label: "Body", value: "Can you take this? @Sam", editable: true, long: true }],
            },
          ],
        }}
      />,
    );
    expect(html).toContain("To Dana Okafor (dana@fernhill.test)");
    expect(html).toContain("Mentions: @Sam");
    expect(html).toContain("Can you take this? @Sam");
  });

  it("changes proposed together: one card, each with its own tick, Confirm counts them", () => {
    const one = (id: string, title: string) => ({ id, tool: "context_create", title: "Create document", nest_id: "n", nest_name: "Juniper rollout", effect: "add" as const, fields: [{ key: "title", label: "Title", value: title, editable: true }] });
    const html = renderToStaticMarkup(<ConfirmCardView send={send} card={{ ...base, actions: [one("a1", "FAQ"), one("a2", "Room")] }} />);
    expect(html).toContain("2 changes to confirm");
    expect(html.match(/type="checkbox"/g)).toHaveLength(2);
    expect(html).toContain("Confirm 2");
  });

  it("a removal is marked, and a text change shows now and after", () => {
    const html = renderToStaticMarkup(
      <ConfirmCardView
        send={send}
        card={{
          ...base,
          strong: true,
          actions: [
            { id: "a1", tool: "context_delete", title: "Delete documents", nest_id: "n", nest_name: "Juniper rollout", effect: "remove", fields: [{ key: "id", label: "Id", value: "Old kickoff notes", editable: false }] },
            {
              id: "a2",
              tool: "context_update",
              title: "Update document",
              nest_id: "n",
              nest_name: "Juniper rollout",
              effect: "change",
              fields: [{ key: "content", label: "Content", value: "90 days", editable: true, long: true }],
              diff: { before: "60 days", after: "90 days" },
            },
          ],
        }}
      />,
    );
    expect(html).toContain("text-destructive");
    expect(html).toContain("Old kickoff notes");
    expect(html).toContain('data-testid="hootie-confirm-diff"');
    expect(html).toContain("60 days");
    expect(html).toContain("90 days");
  });
});
