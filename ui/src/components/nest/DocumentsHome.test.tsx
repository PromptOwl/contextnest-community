/** po-1213: the top of Documents — lede, summary line, "Recently edited" feed, empty nest. */
import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { DocumentsHome, EmptyNest, LastEditText, type RecentItem } from "./DocumentsHome";

const people = [{ email: "priya@larkspur.example", name: "Priya Raman" }];
const now = new Date().toISOString();

const render = (recent: RecentItem[], extra: Partial<Parameters<typeof DocumentsHome>[0]> = {}) =>
  renderToStaticMarkup(
    <DocumentsHome
      description="Larkspur's account playbook."
      stats={{ total: 12 }}
      folderCount={3}
      editedThisWeek={4}
      recent={recent}
      people={people}
      onOpenDocument={() => {}}
      {...extra}
    />,
  );

describe("AC-NH-02: DocumentsHome", () => {
  it("Given a nest, then the lede and the summary line sit at the top", () => {
    const h = render([]);
    expect(h).toContain('data-testid="nest-home-description"');
    expect(h).toContain("Larkspur&#x27;s account playbook.");
    expect(h).toContain('data-testid="nest-home-facts"');
    expect(h).toMatch(/12 documents/);
  });

  it("Given no recent edits, then there is no feed", () => {
    expect(render([])).not.toContain('data-testid="nest-recent-feed"');
  });

  it("Given an agent's edit, then the feed item reads '<human> via <agent>' with the time and full date on hover", () => {
    const h = render([
      {
        id: "accounts/acme",
        title: "Acme",
        updated_at: now,
        last_edit: { edited_by: "priya@larkspur.example", edited_at: now, client: { agent: "deal-desk" } },
      },
    ]);
    expect(h).toContain('data-testid="recent-item-accounts/acme"');
    expect(h).toContain("Acme");
    expect(h).toContain("accounts");
    expect(h).toMatch(/data-testid="last-editor"[^>]*>Priya Raman via deal-desk</);
    expect(h).toMatch(/<time[^>]*dateTime="[^"]+"[^>]*title="[^"]+"/);
  });

  it("Given a reader who gets no last_edit (public), then the item shows the time and names nobody", () => {
    const h = render([{ id: "a", title: "A", updated_at: now }]);
    expect(h).toContain('data-testid="recent-item-a"');
    expect(h).not.toContain('data-testid="last-editor"');
    expect(h).toContain("<time");
  });

  it("Given a governed nest with pending items and a Stream, then the pending count is a link to it", () => {
    const h = render([], {
      governance: { pending: 2, approved: 5, needsDecision: 2 },
      onOpenStream: () => {},
    });
    expect(h).toMatch(/<button[^>]*>.*2 in review/s);
  });
});

describe("AC-NH-03: LastEditText (rows, cards and the feed)", () => {
  it("Given an editor and a time, then editor · time", () => {
    const h = renderToStaticMarkup(<LastEditText edit={{ editor: "Priya Raman via deal-desk", at: now }} />);
    expect(h).toMatch(/Priya Raman via deal-desk<\/span><span aria-hidden="true">·<\/span><time/);
  });

  it("Given a time alone, then no separator dangles", () => {
    const h = renderToStaticMarkup(<LastEditText edit={{ editor: null, at: now }} />);
    expect(h).not.toContain("·");
    expect(h).toContain("<time");
  });

  it("po-1610: a list row's editor wraps instead of being cut off", () => {
    const row = renderToStaticMarkup(<LastEditText edit={{ editor: "Taimur via qa-po1213-agent", at: now }} wrap />);
    expect(row).toContain('class="min-w-0 break-words"');
    expect(row).not.toContain("truncate");
    const card = renderToStaticMarkup(<LastEditText edit={{ editor: "Taimur", at: now }} />);
    expect(card).toContain('class="truncate"');
  });
});

describe("AC-NH-05 / PO-1853 EX-6: an empty nest says what a nest holds, with the first steps for the role", () => {
  const all = { onNewDocument: () => {}, onImport: () => {}, onAddWithAI: () => {}, onInvite: () => {} };
  it("PO-1853 EX-6: Priya (owner) sees what a nest holds, New document and Invite people", () => {
    const h = renderToStaticMarkup(<EmptyNest role="owner" {...all} />);
    expect(h).toContain("A nest holds your team&#x27;s documents");
    for (const s of ["New document", "Import files", "Add with AI", "Invite people"]) expect(h).toContain(s);
  });
  it("Given an editor, the writing steps but not Invite people", () => {
    const h = renderToStaticMarkup(<EmptyNest role="write" {...all} />);
    expect(h).toContain("New document");
    expect(h).not.toContain("Invite people");
  });
  it("PO-1853 EX-7: a reader gets the line and no step he cannot take", () => {
    const h = renderToStaticMarkup(<EmptyNest role="read" {...all} />);
    expect(h).toContain("Nothing has been written here yet.");
    for (const s of ["New document", "Import files", "Add with AI", "Invite people"]) expect(h).not.toContain(s);
  });
});
