/**
 * Hootie's confirm card (PO-1644; One nest shape EX-33..EX-35): a change
 * Hootie proposed shows what runs, where, for whom and the exact text, with
 * one Confirm, Edit and Cancel; changes proposed together share one card; a
 * removal is marked and asks twice.
 */
import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ConfirmCardView, removalWarning } from "./HootieCard";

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

  it("FU-3/FU-5: an access change is marked and says who it changes; the card shows names, not addresses", () => {
    const html = renderToStaticMarkup(
      <ConfirmCardView
        send={send}
        card={{
          ...base,
          strong: true,
          actions: [
            {
              id: "a1",
              tool: "context_set_visibility",
              title: "Change who can see Fernhill",
              nest_id: "n",
              nest_name: "Fernhill",
              effect: "access",
              caution: "This changes who can see Fernhill: anyone signed in to this server could open it.",
              fields: [{ key: "visibility", label: "Who can open it", value: "org", editable: false }],
            },
            { id: "a2", tool: "context_update", title: "Reassign task", nest_id: "n", nest_name: "Fernhill", effect: "change", fields: [{ key: "assignee", label: "Assign to", value: "Dana Okafor", editable: false }] },
          ],
        }}
      />,
    );
    expect(html).toContain('data-testid="hootie-confirm-caution"');
    expect(html).toContain("This changes who can see Fernhill: anyone signed in to this server could open it.");
    expect(html).toContain("Reassign task");
    expect(html).toContain("Assign to");
    expect(html).toContain("Dana Okafor");
    // Asked twice: the first button arms, styled as a warning.
    const button = html.match(/<button[^>]*data-testid="hootie-confirm"[^>]*>/)?.[0] ?? "";
    expect(button).toContain("destructive");
  });

  it("PO-1653: a page proposal shows its live preview in the artifact sandbox, never with the host origin", () => {
    const html = renderToStaticMarkup(
      <ConfirmCardView
        send={send}
        card={{
          ...base,
          actions: [
            {
              id: "a1",
              tool: "context_create",
              title: "Create the page for Customer follow-ups",
              nest_id: "n-fern",
              nest_name: "Fernhill",
              effect: "add",
              fields: [{ key: "app", label: "App", value: "Customer follow-ups", editable: false }],
              preview: { html: "<!doctype html><p>Birch Ltd</p>" },
            },
          ],
        }}
      />,
    );
    const frame = /<iframe[^>]*data-testid="hootie-confirm-preview"[^>]*>/.exec(html)?.[0] ?? "";
    // PO-1700: no popups, and the page comes after the no-network policy.
    expect(frame).toContain('sandbox="allow-scripts allow-modals"');
    expect(frame).not.toContain("allow-same-origin");
    expect(frame).toContain("connect-src &#x27;none&#x27;");
    expect(frame.indexOf("Content-Security-Policy")).toBeLessThan(frame.indexOf("Birch Ltd"));
    expect(frame).toContain("Birch Ltd");
  });
});

describe("the second step of a removal (PO-1955 W3)", () => {
  const remove = { effect: "remove" as const };
  const undo = "The schedule moves to Deleted. You can restore it, paused.";
  const CANT = "This removes something. It can't be undone from here.";
  it("says how to undo it when the server says that it can be undone", () => {
    expect(removalWarning([{ ...remove, undo }])).toBe(undo);
    expect(removalWarning([{ ...remove, undo }, { ...remove, undo }])).toBe(undo);
  });
  it("keeps the warning when any one of them can't be undone", () => {
    expect(removalWarning([remove])).toBe(CANT);
    expect(removalWarning([{ ...remove, undo }, remove])).toBe(CANT);
    expect(removalWarning([{ ...remove, undo }, { effect: "access" }])).toBe(CANT);
  });
});
