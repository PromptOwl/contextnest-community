/**
 * ShareNestDialog — surface the nest sharing controls the backend already
 * exposes (see src/nests/sharing-routes.ts):
 *   - PATCH /visibility        → private ↔ public
 *   - GET    /collaborators    → who has access
 *   - POST   /collaborators    → add a person by email at read/write/admin
 *   - PATCH  /collaborators/:id → change their permission
 *   - DELETE /collaborators/:id → revoke access
 *
 * Collaborators are intentionally distinct from stewards: this is plain
 * access sharing (viewer/editor/admin), not the approval-workflow steward
 * role. That's why sharing a private nest no longer requires stewardship.
 *
 * All actions are admin-gated server-side (the /collaborators and
 * /visibility paths require "admin" — see src/app.ts). Non-admins who
 * reach this dialog get a friendly error rather than a silent no-op.
 */
import { useEffect, useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  Tabs, TabsContent, TabsList, TabsTrigger,
} from "@/components/ui/tabs";
import { Users, AlertCircle } from "lucide-react";
import { CollaboratorManager } from "./CollaboratorManager";
import { NestVisibilityControl } from "./NestVisibilityControl";
import { TeamShareManager } from "./TeamShareManager";
import { useAuth } from "../auth/AuthContext";
import { CopyLinkRow } from "./CopyLinkRow";
import * as api from "../lib/api";
import { nestPath } from "../lib/nest-url";
import { useNestMeta, keys } from "../lib/queries";
import { useQueryClient } from "@tanstack/react-query";

export interface ShareNestLinksProps {
  nestId: string;
  origin: string;
  visibility?: api.NestVisibility;
  readerMode?: boolean;
  publicDocsUrl?: string | null;
  documentUrl?: string;
}

/**
 * Copy-link rows shown at the top of ShareNestDialog:
 *  - Document link when opened from a document.
 *  - Nest link otherwise (always), plus Public docs link when the nest is
 *    public with reader mode on and has a live docs site.
 */
export function ShareNestLinks({
  nestId,
  origin,
  visibility = "private",
  readerMode = false,
  publicDocsUrl,
  documentUrl,
}: ShareNestLinksProps) {
  if (documentUrl) {
    return (
      <CopyLinkRow
        url={documentUrl}
        hint="The link opens for people who can see this nest: its visibility and the access below decide who."
      />
    );
  }

  const nestUrl = `${origin}${nestPath(nestId)}`;
  const nestHint =
    visibility === "public"
      ? "Anyone with the link can open this public nest."
      : visibility === "org"
        ? "Anyone in this organization can open this nest."
        : "Anyone with the link still needs access. Only people with access can open it.";
  const nestToast =
    visibility === "public"
      ? "Nest link copied"
      : "Nest link copied — it opens only for people with access";

  return (
    <div className="space-y-3">
      <CopyLinkRow
        url={nestUrl}
        label="Nest link"
        hint={nestHint}
        toastMessage={nestToast}
        testId="share-nest-copy-link"
      />
      {visibility === "public" && readerMode && publicDocsUrl && (
        <CopyLinkRow
          url={publicDocsUrl}
          label="Public docs link"
          hint="Anyone on the web can read the published docs site."
          toastMessage="Public docs link copied"
          testId="share-docs-copy-link"
        />
      )}
    </div>
  );
}

interface ShareNestDialogProps {
  nestId: string;
  nestName: string;
  onClose: () => void;
  /** Fired after any change so the parent can refresh its nest/list state. */
  onChanged: () => void;
  /** Whether the nest runs the stewardship workflow. Stewards can only be
   *  assigned when it does, so pointing at them otherwise sends the reader
   *  looking for a tab that isn't rendered. Passed in — the caller already
   *  holds the nest settings, and this dialog need not fetch them again. */
  stewardshipEnabled?: boolean;
  /** Opened from a document: its link, offered first. Absent elsewhere. */
  documentUrl?: string;
  /** Which tab opens first: People unless the caller asks for Teams
   *  (PO-1853 EX-11, Person first everywhere). */
  initialTab?: "people" | "teams";
}

export function ShareNestDialog({
  nestId,
  nestName,
  onClose,
  onChanged,
  stewardshipEnabled = false,
  documentUrl,
  initialTab,
}: ShareNestDialogProps) {
  const { adminStatus } = useAuth();
  const [tab, setTab] = useState<"people" | "teams">(initialTab ?? "people");
  const currentEmail = adminStatus?.me?.email?.toLowerCase() ?? "";
  const [error, setError] = useState<string | null>(null);
  const qc = useQueryClient();
  const meta = useNestMeta(nestId);
  const nestMeta = (meta.data as any)?.nest;
  const visibility = (nestMeta?.visibility as api.NestVisibility | undefined) ?? "private";
  const readerMode = !!nestMeta?.reader_mode;
  const showDocsLink = !documentUrl && visibility === "public" && readerMode;
  const [publicDocsUrl, setPublicDocsUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!showDocsLink) {
      setPublicDocsUrl(null);
      return;
    }
    let cancelled = false;
    api.getNestSite(nestId).then(
      (info) => {
        if (!cancelled) setPublicDocsUrl(info.live && info.url ? info.url : null);
      },
      () => {
        if (!cancelled) setPublicDocsUrl(null);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [nestId, showDocsLink]);

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="flex max-h-[90vh] flex-col sm:max-w-[560px]">
        <DialogHeader className="shrink-0">
          <DialogTitle className="flex items-center gap-2">
            <Users className="h-4 w-4" />
            Share nest: {nestName}
          </DialogTitle>
          <DialogDescription>
            Sharing applies to the <strong>whole nest</strong> — every
            document in it. Sharing grants plain access; it does not make
            anyone a steward.{" "}
            {stewardshipEnabled ? (
              <>To restrict who can touch an individual document, assign
              stewards instead, under Stewards in Setup → Who can read it → Manage people.</>
            ) : (
              <>Per-document control comes from stewards, which need
              Stewardship &amp; review turned on in Setup → Who can read it → Review settings.</>
            )}
          </DialogDescription>
        </DialogHeader>

        <div className="-mx-4 min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-1 sm:-mx-6 sm:px-6">
          {error && (
            <Alert variant="destructive">
              <AlertCircle className="h-4 w-4" />
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}

          <ShareNestLinks
            nestId={nestId}
            origin={typeof window !== "undefined" ? window.location.origin : ""}
            visibility={visibility}
            readerMode={readerMode}
            publicDocsUrl={publicDocsUrl}
            documentUrl={documentUrl}
          />

          {/* Visibility — same control the Collaborators tab renders. */}
          <NestVisibilityControl
            nestId={nestId}
            onChanged={() => {
              void qc.invalidateQueries({ queryKey: keys.nest(nestId) });
              onChanged();
            }}
            onError={setError}
            onShareWithTeam={() => setTab("teams")}
          />

          {/* People and Teams split into tabs so the dialog stays short no
              matter how many collaborators or teams a nest has. Only the
              active tab's list renders. */}
          <Tabs value={tab} onValueChange={(v) => setTab(v as "people" | "teams")}>
            <TabsList className="grid grid-cols-2 w-full">
              <TabsTrigger value="people">People</TabsTrigger>
              <TabsTrigger value="teams">Teams</TabsTrigger>
            </TabsList>
            <TabsContent value="people" className="mt-3">
              <CollaboratorManager
                nestId={nestId}
                nestName={nestName}
                onChanged={onChanged}
                currentUserEmail={currentEmail}
              />
            </TabsContent>
            <TabsContent value="teams" className="mt-3">
              <TeamShareManager nestId={nestId} onChanged={onChanged} />
            </TabsContent>
          </Tabs>
        </div>

        <DialogFooter className="shrink-0">
          <Button variant="outline" onClick={onClose}>
            Done
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
