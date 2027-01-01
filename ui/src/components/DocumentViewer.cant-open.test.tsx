/**
 * po-2094: a link to a node the reader can't open reads "1 item you can't open"
 * in a sentence and on its own line, as on a checklist line (PO-1855).
 */
import { describe, expect, it } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { keys } from "../lib/queries";
import { DocumentViewer } from "./DocumentViewer";
import { EmbedScopeContext } from "./WikiEmbed";

const NEST = "n1";
const OPEN = { id: "nodes/plans/open-task", title: "Open task", type: "task" };
const HIDDEN = "[[nodes/finance/pricing-review|Pricing review]]";
const MASK = "1 item you can&#x27;t open";

function render(content: string, { readsAll = false, nodes = [OPEN] as unknown[] | null } = {}) {
  const qc = new QueryClient();
  if (nodes) qc.setQueryData(keys.nodes(NEST), { nodes });
  const scope = { nestId: NEST, depth: 0, ancestors: [], openLink: () => {}, canEditTasks: readsAll, readsAll };
  return renderToStaticMarkup(
    <QueryClientProvider client={qc}>
      <EmbedScopeContext.Provider value={scope}>
        <DocumentViewer content={content} previewFor={() => null} />
      </EmbedScopeContext.Provider>
    </QueryClientProvider>,
  );
}

const PLACES = [
  ["in a sentence", `Prices are in ${HIDDEN} for now.`],
  ["on its own line", HIDDEN],
  ["on a checklist line", `- [ ] ${HIDDEN}`],
  ["as a contextnest:// link", "See [Pricing review](contextnest://nodes/finance/pricing-review)."],
] as const;

describe("po-2094 a link the reader can't open", () => {
  for (const [where, content] of PLACES) {
    it(`${where}: says so, with no title, id, + or link`, () => {
      const html = render(content);
      expect(html).toContain(MASK);
      expect(html).not.toMatch(/pricing.review/i);
      expect(html).not.toContain("wiki-link");
      expect(html).not.toContain("wiki-embed-toggle");
    });

    it(`${where}: keeps the title out while the nest's list loads or has failed`, () => {
      const html = render(content, { nodes: null });
      expect(html).toContain("…");
      expect(html).not.toMatch(/pricing.review/i);
      expect(html).not.toContain(MASK);
    });

    it(`${where}: stays a broken link for someone who writes across the nest`, () => {
      const html = render(content, { readsAll: true });
      expect(html).toContain("wiki-link-broken");
      expect(html).toContain("Pricing review");
      expect(html).not.toContain(MASK);
    });
  }

  it("a link they can open stays a link with its +, also to a section", () => {
    for (const target of [OPEN.id, `${OPEN.id}#Details`]) {
      const html = render(`See [[${target}|Open task]].`);
      expect(html).toContain("Open task");
      expect(html).toContain("wiki-embed-toggle");
      expect(html).not.toContain(MASK);
    }
  });
});
