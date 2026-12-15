/**
 * LifecycleStatusBadge — ported from packages/ui-components/src/DocumentViewer/LifecycleStatusBadge.tsx
 */
import React from "react";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { isSentBack, lifecycleStatusHint, statusWord, type ResolutionKind } from "@/lib/lifecycle-status";
import { FileEdit, Clock, CheckCircle2, XCircle, FileWarning, Undo2 } from "lucide-react";

export type DocumentLifecycleStatus =
  | "draft"
  | "pending_review"
  | "approved"
  | "published"
  | "rejected"
  | "external_edit_pending";

interface LifecycleStatusBadgeProps {
  status: DocumentLifecycleStatus;
  approvedVersion?: number | null;
  currentVersion?: number;
  showIcon?: boolean;
  size?: "sm" | "default";
  className?: string;
  /** How the last review ended: a draft whose review was sent back
   *  ("changes") reads Sent back, styled as a verdict. */
  resolutionKind?: ResolutionKind | null;
  /** Tooltip; defaults to the generic meaning of the status. */
  title?: string;
  "data-testid"?: string;
}

const statusConfig: Record<
  DocumentLifecycleStatus,
  {
    icon: React.ComponentType<{ className?: string }>;
    className: string;
  }
> = {
  draft: {
    icon: FileEdit,
    className: "bg-gray-100 text-gray-700 border-gray-200",
  },
  pending_review: {
    icon: Clock,
    className: "bg-amber-100 text-amber-700 border-amber-200",
  },
  approved: {
    icon: CheckCircle2,
    className: "bg-green-100 text-green-700 border-green-200",
  },
  published: {
    icon: CheckCircle2,
    className: "bg-green-100 text-green-700 border-green-200",
  },
  rejected: {
    icon: XCircle,
    className: "bg-red-100 text-red-700 border-red-200",
  },
  external_edit_pending: {
    icon: FileWarning,
    className: "bg-orange-100 text-orange-700 border-orange-200",
  },
};

/** Sent back is a verdict, but not the final one: amber, as Request changes
 *  is, never Rejected's red (glossary; #768 W3-7). */
const SENT_BACK = { icon: Undo2, className: "bg-amber-50 text-amber-800 border-amber-300" };

export function isDocumentLifecycleStatus(s: unknown): s is DocumentLifecycleStatus {
  return typeof s === "string" && s in statusConfig;
}

export function LifecycleStatusBadge({
  status,
  approvedVersion,
  currentVersion,
  showIcon = true,
  size = "default",
  className,
  title,
  resolutionKind,
  "data-testid": testId,
}: LifecycleStatusBadgeProps) {
  const sentBack = isSentBack(status, resolutionKind);
  const config = sentBack ? SENT_BACK : statusConfig[status] || statusConfig.draft;
  const Icon = config.icon;

  const showVersionInfo =
    (status === "approved" || status === "published") &&
    approvedVersion &&
    currentVersion &&
    approvedVersion < currentVersion;

  return (
    <Badge
      variant="outline"
      title={title ?? lifecycleStatusHint(status, { sentBack })}
      data-testid={testId}
      className={cn(
        "!rounded-sm",
        config.className,
        size === "sm" && "text-[10px] px-1.5 py-0",
        className,
      )}
    >
      {showIcon && (
        <Icon className={cn("mr-1", size === "sm" ? "h-3 w-3" : "h-3.5 w-3.5")} />
      )}
      {statusWord(status, resolutionKind)}
      {showVersionInfo && (
        <span className="ml-1 text-[10px] opacity-75">(v{approvedVersion})</span>
      )}
    </Badge>
  );
}

export function AIEligibilityBadge({
  approvedVersion,
  className,
}: {
  approvedVersion: number | null;
  className?: string;
}) {
  const eligible = approvedVersion !== null;
  return (
    <Badge
      variant="outline"
      className={cn(
        eligible
          ? "bg-blue-100 text-blue-700 border-blue-200"
          : "bg-gray-100 text-gray-500 border-gray-200",
        "text-[10px] px-1.5 py-0",
        className,
      )}
    >
      {eligible ? "AI Ready" : "Not AI Ready"}
    </Badge>
  );
}
