/**
 * The nest agent in a channel (epic cold-start-in-channels).
 *
 * Story 1 (PO-1549): `OpenerCard`, a new channel's first message. It lists
 * what the server named for THIS reader (only documents every member can
 * read), what is open about each, and up to two questions. A question goes
 * into the composer, unsent, so the person can change it (EX-2). It says it
 * will suggest things only while the channel's watch is active (EX-8).
 */
import { useState } from "react";
import { Loader2, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { ChannelOpener, ChannelOpenerDoc } from "../../lib/api";
import { useChannelNav } from "./channel-nav";

const COUNT = ["No documents", "One document", "Two documents", "Three documents"];

function docState(d: ChannelOpenerDoc): string {
  if (d.status === "in_review") return "in review";
  return d.owner ? `approved, owner ${d.owner}` : "no owner named";
}

/** The three ways to start an empty channel (EX-3): each goes into the composer. */
export const EMPTY_STARTS: Array<{ label: string; text: string }> = [
  { label: "Start from a document", text: "[[" },
  { label: "Share a link", text: "https://" },
  { label: "Ask a question", text: "What do we already know about " },
];

export function OpenerCard({ opener, messageId }: { opener: ChannelOpener; messageId: string }) {
  const nav = useChannelNav();
  const [retrying, setRetrying] = useState(false);
  const ask = (text: string) => nav?.ask?.(text);
  const n = opener.docs.length;

  return (
    <div className="mt-1 max-w-[40rem] rounded-lg border bg-background p-4 text-sm leading-6" data-testid="channel-opener">
      {opener.state === "error" ? (
        <>
          <p className="font-medium">I could not look through {opener.nest} just now.</p>
          <p className="text-muted-foreground">The channel works as usual. Try again to see what {opener.nest} already knows about #{opener.channel}.</p>
          {nav?.retryOpener && (
            <Button
              variant="outline"
              size="sm"
              className="mt-3"
              disabled={retrying}
              onClick={() => {
                setRetrying(true);
                void nav.retryOpener!(messageId).finally(() => setRetrying(false));
              }}
              data-testid="opener-retry"
            >
              {retrying ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden /> : <RotateCcw className="mr-1.5 h-3.5 w-3.5" aria-hidden />}
              Try again
            </Button>
          )}
        </>
      ) : n === 0 ? (
        <>
          <p className="font-medium">Nothing in {opener.nest} matches #{opener.channel} yet.</p>
          <p className="text-muted-foreground">Start from a document, a link or a question.</p>
          <div className="mt-3 flex flex-wrap gap-2">
            {EMPTY_STARTS.map((s) => (
              <Button key={s.label} variant="outline" size="sm" onClick={() => ask(s.text)} data-testid="opener-start">
                {s.label}
              </Button>
            ))}
          </div>
        </>
      ) : (
        <>
          <p className="font-medium">This channel starts with what {opener.nest} already knows</p>
          <p className="mt-1">
            {COUNT[n] ?? `${n} documents`} {n === 1 ? "looks" : "look"} related to {opener.channel}:
          </p>
          <ul className="mt-1 list-disc pl-5" data-testid="opener-docs">
            {opener.docs.map((d) => (
              <li key={d.id}>
                <button
                  type="button"
                  className="text-primary underline underline-offset-2 hover:no-underline"
                  onClick={() => nav?.openNode(d.id)}
                  data-testid="opener-doc"
                >
                  {d.title}
                </button>
                <span>, {docState(d)}</span>
              </li>
            ))}
          </ul>
          {opener.questions.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-2">
              {opener.questions.map((q) => (
                <Button key={q.text} variant="outline" size="sm" onClick={() => ask(q.text)} data-testid="opener-question">
                  {q.text}
                </Button>
              ))}
            </div>
          )}
        </>
      )}
      {/* Every state, the same as the server's text (EX-8: only while the watch is active). */}
      {opener.listening && (
        <p className="mt-2" data-testid="opener-listening">
          When you settle something worth keeping, I will suggest it here. I save nothing until one of you approves.
        </p>
      )}
    </div>
  );
}
