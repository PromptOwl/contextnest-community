import { useQuery } from "@tanstack/react-query";
import { Settings as SettingsIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAuth } from "../../../auth/AuthContext";
import { ChatPage } from "../../../components/chat/ChatPage";
import { NestViewSwitch } from "../../../components/nest/NestViewSwitch";
import { NestPageHeader } from "../../../components/NestPageHeader";
import { NestPinButton } from "../../../components/NestPinButton";
import { deriveNestCaps } from "../../../lib/nest-caps";
import { nestSetupAllowed, nestStreamAllowed } from "../../../lib/nest-tabs";
import { useNestPage } from "../../../lib/nest-page-context";
import { reads } from "../../../lib/queries";

/**
 * The nest's Chat view (PO-1627, One nest shape): the nest's name, the
 * Chat / Documents / Stream switch and Setup on one row above the channels,
 * drawn by the same NestPageHeader the nest page uses, so the name keeps its
 * size and place across the three views (follow-up 2026-12-05).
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
    // The nest page's own padding (App gives Documents and Stream px-8 py-6;
    // Chat runs edge to edge), so the name sits in the same place (PO-1627).
    <div className="border-b px-8 pt-6" data-testid="nest-chat-header">
      <NestPageHeader
        nestName={nest.nestName}
        onBack={nest.leaveNest}
        badges={<NestPinButton nestId={nest.nestId} variant="header" />}
        switcher={
          <NestViewSwitch
            value="chat"
            chatAvailable
            streamAvailable={nestStreamAllowed({ grantOnly: !!(meta as any)?.grant_only, isReaderView: false })}
            // What waits on this viewer's decision (PO-1629): the same count the nest page shows.
            streamCount={decisions.data?.needs_decision ?? 0}
            onSelect={(v) => nest.openNest({ tab: v })}
          />
        }
      >
        {canSeeSetup && (
          <Button variant="outline" size="sm" onClick={() => nest.openNest({ tab: "setup" })} data-testid="nest-setup">
            <SettingsIcon className="h-3.5 w-3.5 sm:mr-1.5" />
            <span className="max-sm:sr-only">Setup</span>
          </Button>
        )}
      </NestPageHeader>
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
