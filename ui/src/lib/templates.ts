/**
 * Templates admin (PO-1620): the pure logic behind the server admin's
 * Templates page. React-free so it unit-tests in the node-only vitest setup.
 *
 * Templates are seeds: Built-in ones ship with the server, the rest live in
 * library nests (governed, so publishing is approving in the library's review
 * queue). Nothing here names a template's content.
 */
import type { Recipe } from "./recipes";

export type TemplateStatus = "published" | "draft" | "retired" | "marketplace" | "invalid";

export interface TemplateRow {
  id: string;
  recipe_id: string | null;
  title: string;
  description: string | null;
  version: number | null;
  source: "bundled" | "library";
  library_nest_id: string | null;
  scope: "org" | "marketplace";
  retired: boolean;
  status: TemplateStatus;
  pending_reviews: number;
  gets: Recipe["gets"] | null;
  error?: string;
}

export interface TemplateLibrary {
  nest_id: string;
  name: string | null;
  governed: boolean;
  templates: TemplateRow[];
}

export interface TemplateAdminView {
  built_in: TemplateRow[];
  libraries: TemplateLibrary[];
  marketplace: { available: boolean };
}

export interface RetireResult {
  template_id: string;
  library_nest_id: string;
  retired: boolean;
  status: "draft" | "unchanged";
  manifest_id: string;
  review_id: string | null;
}

/** The status chip: a word and a tone. */
export function statusLabel(t: Pick<TemplateRow, "status">): { text: string; tone: "ok" | "muted" | "warn" } {
  switch (t.status) {
    case "published":
      return { text: "Published", tone: "ok" };
    case "draft":
      return { text: "Draft, not published", tone: "muted" };
    case "retired":
      return { text: "Retired", tone: "muted" };
    case "marketplace":
      return { text: "Marketplace (not served)", tone: "muted" };
    default:
      return { text: "Does not load", tone: "warn" };
  }
}

/** Where a template's documents are: its manifest in the library nest. */
export const templateDocLink = (t: Pick<TemplateRow, "library_nest_id" | "id">): string | null =>
  t.library_nest_id ? `/nest/${t.library_nest_id}?doc=${encodeURIComponent(`nodes/seeds/${t.id}/seed`)}` : null;

/** Publishing is approving: the library's review queue. */
export const reviewQueueLink = (nestId: string): string => `/nest/${nestId}?tab=review`;

/** May the admin retire it (or bring it back) here? Library templates that load, only. */
export const canRetire = (t: Pick<TemplateRow, "source" | "status">): boolean => t.source === "library" && (t.status === "published" || t.status === "retired");

/** One line for the result of a retire click. */
export function retireMessage(r: RetireResult): string {
  if (r.status === "unchanged") return `${r.template_id} is already ${r.retired ? "retired" : "offered"}.`;
  return r.retired
    ? `Retiring ${r.template_id} is in the library's review queue. Publish it there to take it off the New nest picker.`
    : `Bringing back ${r.template_id} is in the library's review queue. Publish it there to offer it again.`;
}
