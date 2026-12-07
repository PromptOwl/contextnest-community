/**
 * Who can see this nest, beside its name (PO-1559). The owner or an admin
 * gets the visibility menu there; everyone else, and everyone on an archived
 * nest, gets a label for the same three tiers, private included. Nothing
 * shows until the nest read lands, so the "private" default never flashes.
 */
import type { ReactNode } from "react";
import { Building2, Globe, Lock } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import type { NestVisibility } from "../lib/api";

const LABEL: Record<NestVisibility, { text: string; title: string; icon: typeof Lock; className: string }> = {
  private: {
    text: "Private",
    title: "Only people added to this nest can read it",
    icon: Lock,
    className: "text-muted-foreground",
  },
  org: {
    text: "Organization",
    title: "Everyone signed in to this deployment can read this nest",
    icon: Building2,
    className: "border-blue-200 bg-blue-50 text-blue-700",
  },
  public: {
    text: "Public",
    title: "Anyone with the URL can read this nest",
    icon: Globe,
    className: "border-green-200 bg-green-50 text-green-700",
  },
};

export function NestHeaderVisibility({
  ready,
  canManage,
  visibility,
  menu,
}: {
  /** The nest read has landed (not a background refetch). */
  ready: boolean;
  /** Owner or admin, and the nest is not archived. */
  canManage: boolean;
  visibility: NestVisibility;
  /** The visibility menu, for those who may change it. */
  menu: ReactNode;
}) {
  if (!ready) return null;
  if (canManage) return <>{menu}</>;
  // An unknown tier reads as Private on purpose: the most restrictive wording.
  const l = LABEL[visibility] ?? LABEL.private;
  const Icon = l.icon;
  return (
    <Badge variant="outline" className={`shrink-0 gap-1 ${l.className}`} title={l.title} data-testid="nest-visibility-label">
      <Icon className="h-3 w-3" aria-hidden />
      {l.text}
    </Badge>
  );
}
