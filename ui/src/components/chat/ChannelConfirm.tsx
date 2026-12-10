/**
 * The confirm card under a Hootie answer in a channel (src/hootie/confirm.ts):
 * the same card as on Home, for the person Hootie answered. Everyone else
 * sees one quiet line: it waits on them, or it's closed.
 */
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { confirmHootie, type ChannelMessage } from "@/lib/api";
import { hootieChanged } from "@/lib/hootie-changes";
import { ConfirmCardView } from "../HootieCard";

export function ChannelConfirm({ confirm, askedBy }: { confirm: NonNullable<ChannelMessage["confirm"]>; askedBy: string | null }) {
  const qc = useQueryClient();
  // The card as first shown: kept while this row is on screen, so the asker
  // sees what their Confirm did after the thread re-reads it as closed.
  const [shown] = useState(confirm.card);
  const card = confirm.card ?? shown;
  if (card)
    return (
      <ConfirmCardView
        card={card}
        send={confirmHootie}
        onChanged={() => {
          void qc.invalidateQueries();
          hootieChanged();
        }}
      />
    );
  const changes = `${confirm.count} proposed change${confirm.count === 1 ? "" : "s"}`;
  return (
    <p className="mt-1 text-xs text-muted-foreground" data-testid="channel-confirm-line">
      {confirm.open ? `${changes}, waiting on ${askedBy ?? "the person who asked"} to confirm` : `${changes}, closed`}
    </p>
  );
}
