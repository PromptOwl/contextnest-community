/**
 * Collaborators tab — who can access the nest. The roster and the
 * visibility control fetch for themselves (CollaboratorManager,
 * NestVisibilityControl); this is the tab's chrome around them.
 */
import { useState } from "react";
import { toast } from "sonner";
import { useQuery } from "@tanstack/react-query";
import { reads } from "../../lib/queries";
import { CollaboratorManager } from "../CollaboratorManager";
import { NestVisibilityControl } from "../NestVisibilityControl";
import { HeadlessAccessPanel } from "../HeadlessAccessPanel";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

interface Props {
  nestId: string;
  nestName: string;
  /** Owner / admin — may change visibility. */
  canManage: boolean;
  canManageGovernance: boolean;
  stewardshipEnabled: boolean;
  currentUserEmail: string;
  callerPermission?: string;
  onOpenSettings: () => void;
  /** Access changed — the nest page re-reads its caps. */
  onChanged: () => void;
}

export function CollaboratorsTab({
  nestId,
  nestName,
  canManage,
  canManageGovernance,
  stewardshipEnabled,
  currentUserEmail,
  callerPermission,
  onOpenSettings,
  onChanged,
}: Props) {
  // Bumped by the visibility picker's "Share with a team…" to open the
  // add control on Team.
  const [teamRequest, setTeamRequest] = useState(0);
  // po-1774: a one-on-one's shared nest lists no collaborators; say who reads it instead.
  const oneOnOne = useQuery(reads.nest(nestId)).data?.one_on_one;
  if (oneOnOne) return <OneOnOneNote {...oneOnOne} />;
  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-lg">Collaborators</CardTitle>
        {/* Two lines, not one paragraph — the stewardship caveat read as an
            aside and was missed (CU-wdqcq018qu). */}
        <CardDescription className="space-y-1">
          <span className="block">
            <strong className="font-medium text-foreground">Who can access this nest</strong>{" "}
            — visibility and access for people and teams. Sharing grants viewer, editor or
            admin access.
          </span>
          <StewardshipNote
            stewardshipEnabled={stewardshipEnabled}
            canManageGovernance={canManageGovernance}
            onOpenSettings={onOpenSettings}
          />
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {/* Visibility lives here rather than only in the Share dialog, so
            access management is one surface (CU-wdqcpzzzy6). */}
        {canManage && (
          <NestVisibilityControl
            nestId={nestId}
            onChanged={onChanged}
            onError={(msg) => msg && toast.error(msg)}
            onShareWithTeam={() => setTeamRequest((n) => n + 1)}
          />
        )}
        {/* API-only access keys (CU-wdqcq0314u) — another answer to "who can
            read this nest", so it sits with visibility. */}
        {canManage && (
          <HeadlessAccessPanel nestId={nestId} onError={(msg) => msg && toast.error(msg)} />
        )}
        <CollaboratorManager
          nestId={nestId}
          nestName={nestName}
          onChanged={onChanged}
          currentUserEmail={currentUserEmail}
          callerPermission={callerPermission}
          showTeams
          teamRequest={teamRequest}
          reviewers={stewardshipEnabled && canManageGovernance}
        />
      </CardContent>
    </Card>
  );
}

/** Who reads a one-on-one's shared nest (PO-1556): the conversation's two
 *  people, kept in step with it. Nobody is added here (po-1774). */
export function OneOnOneNote({ stopped, people }: { stopped: boolean; people: Array<{ email: string; name: string | null }> }) {
  const names = people.map((p) => p.name || p.email);
  const who = names.length === 2 ? `${names[0]} and ${names[1]}` : names.join(", ");
  return (
    <Card data-testid="one-on-one-note">
      <CardHeader className="pb-3">
        <CardTitle className="text-lg">Collaborators</CardTitle>
        <CardDescription className="space-y-1">
          <span className="block">
            {stopped
              ? "This shared nest was stopped. It is read-only: nothing new is saved here."
              : "This nest is shared by the two people in a direct conversation."}
          </span>
          {who && (
            <span className="block">
              {stopped ? "Both people in the conversation can still read it: " : "The people in the conversation read it: "}
              <strong className="font-medium text-foreground">{who}</strong>.
            </span>
          )}
          <span className="block">Its readers come from the conversation, so nobody is added here.</span>
        </CardDescription>
      </CardHeader>
    </Card>
  );
}

/**
 * The stewardship line under Collaborators. With stewardship off it points at
 * where the switch lives now (PO-1635): Review settings, in Setup's Who can
 * read it section, the section this panel opens in. Only an owner or admin
 * can open it, so only they get the button.
 */
export function StewardshipNote({
  stewardshipEnabled,
  canManageGovernance,
  onOpenSettings,
}: {
  stewardshipEnabled: boolean;
  canManageGovernance: boolean;
  onOpenSettings: () => void;
}) {
  return (
    <span className="block">
      <strong className="font-medium text-foreground">Stewardship</strong> — sharing
      does not make anyone a steward.
      {stewardshipEnabled ? (
        canManageGovernance
          ? " Use the Reviewer switch to let someone publish documents across the nest; narrower stewards (a tag or one document) are under Stewards, below."
          : " Nest owners and admins assign stewards."
      ) : canManageGovernance ? (
        // Naming the setting without a way to reach it left the reader
        // hunting through a menu (CU-wdqcq01e75).
        <>
          {" "}
          Turn on Stewardship &amp; review in{" "}
          <button
            type="button"
            onClick={onOpenSettings}
            data-testid="collaborators-open-review-settings"
            className="font-medium text-foreground underline underline-offset-2 hover:no-underline"
          >
            Review settings
          </button>
          , under Who can read it, to use stewards.
        </>
      ) : (
        " Stewardship & review is off for this nest — an owner or admin can turn it on in Setup → Who can read it → Review settings."
      )}
    </span>
  );
}
