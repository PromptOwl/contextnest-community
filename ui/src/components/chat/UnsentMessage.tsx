/**
 * A message the list does not have yet (PO-1540): on its way, or not sent.
 * It stands where it will appear and says what happened, in words that are
 * true: "Not sent" only when it certainly is not there.
 */
import { cn } from "@/lib/utils";
import { dropMessage, retryMessage, type OutgoingMessage } from "../../lib/chat-send";
import type { MentionMember } from "../MarkdownEditor/picker-match";
import { MessageRow } from "./MessageRow";

const SAYS: Record<OutgoingMessage["state"], string> = {
  waiting: "Sending…",
  sent: "",
  refused: "Not sent.",
  offline: "Not sent. There is no connection.",
  unknown: "The server did not answer. This may or may not have been sent.",
};

export function UnsentMessage({ message: m, people }: { message: OutgoingMessage; people: MentionMember[] }) {
  const name = people.find((p) => p.email.toLowerCase() === m.me.toLowerCase())?.name || m.me;
  const stopped = m.state !== "waiting" && m.state !== "sent";
  return (
    <MessageRow
      testId="chat-unsent"
      first
      last
      message={{ id: m.nonce, author: m.me, author_name: name, actor: { human: name, agent: null, label: name }, body: m.body, created_at: m.at }}
      className={stopped ? undefined : "opacity-60"}
    >
      <p className="mt-0.5 flex flex-wrap items-center gap-x-3 text-xs">
        <span role="status" className={cn(stopped ? "font-medium text-destructive" : "text-muted-foreground")}>
          {SAYS[m.state]} {m.reason}
        </span>
        {stopped && (
          <>
            <button type="button" onClick={() => retryMessage(m)} className="font-medium text-primary hover:underline">
              Retry
            </button>
            <button type="button" onClick={() => dropMessage(m.nonce)} className="font-medium text-muted-foreground hover:text-foreground hover:underline">
              Delete
            </button>
          </>
        )}
      </p>
    </MessageRow>
  );
}
