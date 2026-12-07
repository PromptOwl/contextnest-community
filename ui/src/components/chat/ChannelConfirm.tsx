/**
 * The confirm card under a Hootie answer in a channel (src/hootie/confirm.ts):
 * the same card as on Home, for the person Hootie answered. Everyone else
 * sees one quiet line: it waits on them, or it's closed.
 */
import { useQueryClient } from "@tanstack/react-query";
import { confirmHootie, type ChannelMessage } from "@/lib/api";
import { ConfirmCardView } from "../HootieCard";

export function ChannelConfirm({ confirm, askedBy }: { confirm: NonNullable<ChannelMessage["confirm"]>; askedBy: string | null }) {
  const qc = useQueryClient();
  if (confirm.card) return <ConfirmCardView card={confirm.card} send={confirmHootie} onChanged={() => void qc.invalidateQueries()} />;
  const changes = `${confirm.count} proposed change${confirm.count === 1 ? "" : "s"}`;
  return (
    <p className="mt-1 text-xs text-muted-foreground" data-testid="channel-confirm-line">
      {confirm.open ? `${changes}, waiting on ${askedBy ?? "the person who asked"} to confirm` : `${changes}, closed`}
    </p>
  );
}
