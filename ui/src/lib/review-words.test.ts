/**
 * #768 walk 4 (W4-1, W4-2): the review surfaces say Publish, never Approve.
 * Glossary (community-glossary): the reviewer's button reads "Publish";
 * "approve" is the API and MCP word only. Each walk found one more leftover
 * ("Approved by", then "Approved and published", then "Can approve:"), so
 * this lint reads every user-visible string on those screens — string
 * literals that read as words, and JSX text — and fails on any "approv".
 * Code identifiers, API fields, test ids and MCP tool names are not text and
 * are not checked.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));

/** The screens where a person submits, reviews or publishes a document. */
const REVIEW_SURFACES = [
  "ui/src/components/MyWorkReviewPane.tsx",
  "ui/src/components/DocumentEditor.tsx",
  "ui/src/components/DocStream.tsx",
  "ui/src/components/OrgContribution.tsx",
  "ui/src/components/CollaboratorManager.tsx",
  "ui/src/components/NestSettingsModal.tsx",
  "ui/src/components/PublishDialog.tsx",
  "ui/src/components/board/CardParts.tsx",
  "ui/src/components/governance/ReviewPane.tsx",
  "ui/src/components/governance/ReviewActions.tsx",
  "ui/src/components/governance/ReviewQueue.tsx",
  "ui/src/components/governance/VersionHistory.tsx",
  "ui/src/components/governance/StewardModal.tsx",
  "ui/src/components/governance/version-hints.ts",
  "ui/src/components/nest/NestStream.tsx",
  "ui/src/components/nest/DocumentsTab.tsx",
  "ui/src/components/nest/StewardsTab.tsx",
  "ui/src/components/nest/CollaboratorsTab.tsx",
  "ui/src/pages/app/my-work/page.tsx",
  "ui/src/pages/app/my-drafts/page.tsx",
  "ui/src/lib/review-pane.ts",
  "ui/src/lib/share-link.ts",
];

/** Text that may keep the word, each with the reason. */
const ALLOWED: Array<[file: string, text: string]> = [
  // An archive request is not a document review (glossary: Deletion request).
  ["ui/src/pages/app/my-work/page.tsx", "Approve"],
  ["ui/src/components/nest/DocumentsTab.tsx", "Delete (needs admin approval)"],
  // An outside edit is accepted, not published by a reviewer (External edit).
  ["ui/src/components/governance/VersionHistory.tsx", "External Edit Approved"],
];

function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1").replace(/\{\s*\}/g, "");
}

/** Every piece of text a person could read: one-line quoted strings that
 *  contain a space or start with a capital (interpolations dropped), and JSX
 *  text between tags or braces. */
export function visibleText(src: string): string[] {
  const code = stripComments(src);
  const out: string[] = [];
  for (const m of code.matchAll(/"((?:[^"\\\n]|\\.)*)"|`((?:[^`\\\n]|\\.)*)`/g)) {
    const s = (m[1] ?? m[2] ?? "").replace(/\$\{[^}]*\}/g, " ");
    if (/\s/.test(s.trim()) || /^[A-Z]/.test(s)) out.push(s);
  }
  for (const m of code.matchAll(/[>}]([^<>{}]*[A-Za-z][^<>{}]*)(?=[<{])/g)) {
    const s = m[1].trim();
    // Code between two braces or angle brackets is not text.
    if (s && !/[=;"`]|=>|&&|\|\||\?\.|\.\.\.|\w\(/.test(s)) out.push(s);
  }
  return out;
}

describe("#768 W4: review surfaces never say approve", () => {
  it.each(REVIEW_SURFACES)("%s has no user-visible approve", (file) => {
    const allowed = ALLOWED.filter(([f]) => f === file).map(([, t]) => t);
    const hits = visibleText(readFileSync(ROOT + file, "utf8")).filter(
      (s) => /approv/i.test(s) && !allowed.includes(s),
    );
    expect(hits).toEqual([]);
  });

  it("catches the leftovers walks 3 and 4 found", () => {
    const src = `toast.success("Approved and published");
      <span>Can approve:{" "}</span>
      <strong>You can't approve your own changes.</strong>
      label: \`Approved by \${name}\`,`;
    expect(visibleText(src).filter((s) => /approv/i.test(s))).toHaveLength(4);
  });

  it("leaves code alone", () => {
    const src = `if (kind === "approve") await api.approveNode(a, b);
      const verdict: "approved" | "rejected" = x;
      <Button data-testid="review-pane-approve" onClick={() => decide("approve")}>`;
    expect(visibleText(src).filter((s) => /approv/i.test(s))).toEqual([]);
  });
});
