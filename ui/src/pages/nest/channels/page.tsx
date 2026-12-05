import { useQuery } from "@tanstack/react-query";
import { Settings as SettingsIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAuth } from "../../../auth/AuthContext";
import { ChatPage } from "../../../components/chat/ChatPage";
import { NestViewSwitch } from "../../../components/nest/NestViewSwitch";
import { deriveNestCaps } from "../../../lib/nest-caps";
import { nestSetupAllowed } from "../../../lib/nest-tabs";
import { useNestPage } from "../../../lib/nest-page-context";
import { reads } from "../../../lib/queries";

/**
 * The nest's Chat view (PO-1627, One nest shape): the nest's name, the
 * Chat / Documents / Stream switch and Setup on one row above the channels,
 * the row the nest page has too, so the three views are one click apart.
 */
function NestChatHeader() {
  const nest = useNestPage();
  const { isAdmin } = useAuth();
  const meta = useQuery(reads.nest(nest.nestId)).data;
  const caps = meta
    ? deriveNestCaps({
        roles: meta.roles ?? [],
        permission: meta.permission ?? null,
        myStewards: (meta.myStewards ?? []) as any,
        isOwner: nest.isOwner,
        isAdmin,
        isArchived: nest.isArchived || !!(meta.nest as any)?.archived_at,
      })
    : null;
  // Setup is for people who can change the nest; a read-only member gets the
  // three views and no Setup (EX-6).
  const canSeeSetup = !!caps && nestSetupAllowed({ isReadOnly: caps.isReadOnly, grantOnly: !!(meta as any)?.grant_only });
  // What waits on this viewer's decision (PO-1629): the same count the nest page shows.
  const decisions = useQuery({ ...reads.nestDecisionCount(nest.nestId), enabled: !!meta && !(meta as any)?.grant_only });
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b px-4 py-2" data-testid="nest-chat-header">
      <h1 className="min-w-0 truncate text-base font-semibold" title={nest.nestName}>
        {nest.nestName}
      </h1>
      <NestViewSwitch
        value="chat"
        chatAvailable
        streamCount={decisions.data?.needs_decision ?? 0}
        onSelect={(v) => nest.openNest({ tab: v })}
        className="max-sm:order-last max-sm:w-full"
      />
      {canSeeSetup && (
        <Button
          variant="outline"
          size="sm"
          className="ml-auto"
          onClick={() => nest.openNest({ tab: "setup" })}
          data-testid="nest-setup"
        >
          <SettingsIcon className="h-3.5 w-3.5 sm:mr-1.5" />
          <span className="max-sm:sr-only">Setup</span>
        </Button>
      )}
    </div>
  );
}

export default function ChatNestPage() {
  const nest = useNestPage();
  return (
    <>
      <NestChatHeader />
      <ChatPage
        // One mount per nest: drafts and open dialogs belong to the nest they were started in.
        key={nest.nestId}
        nestId={nest.nestId}
        nestName={nest.nestName}
        onBack={nest.leaveNest}
        channel={nest.channel ?? null}
        thread={nest.thread ?? null}
        onLocation={(loc, opts) => nest.setChannelLocation?.(loc, opts)}
        onOpenNode={nest.openDocument}
        onOpenDocumentThread={nest.openDocumentThread}
      />
    </>
  );
}
