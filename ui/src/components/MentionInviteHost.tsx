/**
 * "Dana can't edit this document" (PO-1625, PO-1788).
 *
 * Shown right after a write that named someone who lacks the access it
 * implies (request() in lib/api dispatches MENTION_INVITE_EVENT from the
 * response). The naming itself granted nothing. For each person the writer
 * picks one of the choices open to them:
 *   - Add to this document: the document share (POST /grants), edit level.
 *   - Add to the nest: the one add-to-the-nest step (lib/add-to-nest.ts,
 *     PO-1853 EX-9): the ordinary nest share at the offer's level, and into
 *     the channel when the offer came from one. Billing confirm,
 *     notification and the escalation cap all apply.
 *   - Ask an owner: when no add choice is open (an access request).
 *   - Not now: nothing; the popup does not come back for them on that
 *     document this session.
 * Several people named at once share one card, with "Apply to all".
 *
 * A small card above the composer, at the right, not a modal: the write
 * already went out, and Not now (or Escape) leaves things as they are. A
 * surface that claims the offer (the channel Members sheet, walk W-1) shows
 * the same card, InviteOfferCard, in place instead.
 */
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Loader2, UserPlus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import * as api from "@/lib/api";
import { addToNest } from "@/lib/add-to-nest";
import { cn } from "@/lib/utils";
import {
  MENTION_INVITE_EVENT,
  isClaimed,
  DOCUMENT_SHARED_EVENT,
  type DocumentShared,
  isNotNow,
  markNotNow,
  shortName,
  type MentionInviteOffer,
  type NamedPerson,
  type ShareChoice,
} from "@/lib/mention-invite";

export interface OfferRow {
  nestId: string;
  nodeId: string;
  nestLevel: "read" | "write";
  person: NamedPerson;
}

/** An offer as the card's rows, one per person. */
export const offerRows = (offer: MentionInviteOffer): OfferRow[] =>
  offer.people.map((person) => ({ nestId: offer.nestId, nodeId: offer.nodeId, nestLevel: offer.nestLevel, person }));

type Choice = ShareChoice | "ask";

const rowKey = (r: OfferRow) => `${r.nestId}\n${r.nodeId}\n${r.person.email.toLowerCase()}`;
const choicesOf = (r: OfferRow): Choice[] => (r.person.can_add.length ? r.person.can_add : ["ask"]);
const isDocument = (r: OfferRow) => r.nestLevel === "write";

const LABEL: Record<Choice, string> = {
  document: "Add to this document",
  nest: "Add to the nest",
  ask: "Ask an owner",
};

async function run(r: OfferRow, choice: Choice): Promise<string> {
  const { nestId, nodeId, person } = r;
  const name = shortName(person);
  if (choice === "nest") return addToNest({ nestId, nodeId, level: r.nestLevel, person });
  // The billing confirm names them as this popup does (walk-through W-7).
  const names = api.namesOf([{ email: person.email, name: person.display_name }]);
  if (choice === "document") {
    await api.createGrant(nestId, { target_type: "document", target: nodeId, email: person.email, role: "write" }, names);
    window.dispatchEvent(new CustomEvent<DocumentShared>(DOCUMENT_SHARED_EVENT, { detail: { nestId, nodeId, email: person.email } }));
    return `${name} can now edit this document`;
  }
  // Someone already in the nest: ask that they may edit this document (PO-1788).
  await api.requestInvite(nestId, person.email, undefined, person.in_nest ? nodeId : undefined);
  return `Asked an owner about ${name}`;
}

/** The page-level card, for offers no open surface has claimed (lib/mention-invite). */
export function MentionInviteHost() {
  const [rows, setRows] = useState<OfferRow[]>([]);

  useEffect(() => {
    const on = (e: Event) => {
      const offer = (e as CustomEvent<MentionInviteOffer>).detail;
      // A claimed offer is shown where it was made (the Members sheet, walk W-1).
      if (!offer || isClaimed(offer)) return;
      setRows((q) => {
        const have = new Set(q.map(rowKey));
        const add = offerRows(offer).filter((r) => !have.has(rowKey(r)) && !isNotNow(r.nestId, r.nodeId, r.person.email));
        return add.length ? [...q, ...add] : q;
      });
    };
    window.addEventListener(MENTION_INVITE_EVENT, on);
    return () => window.removeEventListener(MENTION_INVITE_EVENT, on);
  }, []);

  const drop = useCallback((done: OfferRow[]) => {
    const gone = new Set(done.map(rowKey));
    setRows((q) => q.filter((r) => !gone.has(rowKey(r))));
  }, []);

  const notNow = useCallback(
    (which: OfferRow[]) => {
      for (const r of which) markNotNow(r.nestId, r.nodeId, r.person.email);
      drop(which);
    },
    [drop],
  );

  return <InviteOfferCard rows={rows} onDone={drop} onNotNow={notNow} className="fixed bottom-28 right-6 z-50 w-[min(92vw,480px)] shadow-lg" />;
}

/**
 * The card itself: per person the choices open to the writer, Not now, and
 * "Apply to all" for two or more. Rendered by the host at page level, or in
 * place by a surface that claimed the offer. Escape is Not now for everyone.
 */
export function InviteOfferCard({
  rows,
  onDone,
  onNotNow,
  className,
}: {
  rows: OfferRow[];
  /** The rows whose choice went through. */
  onDone: (done: OfferRow[]) => void;
  onNotNow: (which: OfferRow[]) => void;
  className?: string;
}) {
  const [busy, setBusy] = useState(false);
  // Which button is working, for its spinner: "<row key>\n<choice>" or "all\n<choice>".
  const [working, setWorking] = useState<string | null>(null);

  useEffect(() => {
    if (rows.length === 0) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) onNotNow(rows);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [rows, busy, onNotNow]);

  if (rows.length === 0) return null;

  const act = async (targets: OfferRow[], choice: Choice, from: string) => {
    setBusy(true);
    setWorking(`${from}\n${choice}`);
    const done: OfferRow[] = [];
    try {
      for (const r of targets) {
        try {
          toast.success(await run(r, choice));
          done.push(r);
        } catch (err: any) {
          toast.error(err?.message || `Couldn't add ${shortName(r.person)}`);
        }
      }
    } finally {
      onDone(done);
      setBusy(false);
      setWorking(null);
    }
  };

  const first = rows[0];
  const onDoc = rows.every(isDocument);
  const title =
    rows.length === 1
      ? `${shortName(first.person)} ${first.person.in_nest && isDocument(first) ? "can't edit this document" : "isn't in this nest"}.`
      : `${rows.length} people you named ${onDoc ? "can't edit this document" : "aren't in this nest"}.`;
  const allChoices = (["document", "nest"] as const).filter((c) => rows.some((r) => r.person.can_add.includes(c)));

  return (
    <div
      role="region"
      aria-label="Add someone you named"
      data-testid="mention-invite-prompt"
      className={cn("rounded-lg border bg-background p-4", className)}
    >
      <div className="flex items-start gap-3">
        <UserPlus className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
        <div className="min-w-0 flex-1 space-y-3">
          <div>
            <p className="text-sm font-medium" data-testid="mention-invite-line">
              {title}
            </p>
            <p className="mt-0.5 text-xs text-muted-foreground">Naming them granted nothing. Choose what they get.</p>
          </div>
          <ul className="space-y-3">
            {rows.map((r) => (
              <li key={rowKey(r)} data-testid="mention-invite-row" data-email={r.person.email} className="space-y-1.5">
                <p className="text-sm">{r.person.display_name}</p>
                <p className="truncate text-xs text-muted-foreground">{r.person.email}</p>
                {/* Its own line, never cut off: it is why only Ask an owner may be offered (walk-through W-5). */}
                <p className="text-xs text-muted-foreground" data-testid="mention-invite-reason">
                  {r.person.in_nest ? "In this nest, can't edit this document." : "Not in this nest."}
                  {r.person.can_add.length === 0 ? " You can't share, so an owner decides." : ""}
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  {choicesOf(r).map((c, i) => (
                    <Button
                      key={c}
                      size="sm"
                      variant={i === 0 ? "default" : "outline"}
                      disabled={busy}
                      onClick={() => void act([r], c, rowKey(r))}
                      data-testid={`mention-invite-${c}`}
                    >
                      {working === `${rowKey(r)}\n${c}` && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
                      {LABEL[c]}
                    </Button>
                  ))}
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => onNotNow([r])} data-testid="mention-invite-skip">
                    Not now
                  </Button>
                </div>
              </li>
            ))}
          </ul>
          {rows.length > 1 && allChoices.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 border-t pt-3" data-testid="mention-invite-all">
              <span className="text-xs text-muted-foreground">Apply to all:</span>
              {allChoices.map((c) => (
                <Button
                  key={c}
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void act(rows.filter((r) => r.person.can_add.includes(c)), c, "all")}
                  data-testid={`mention-invite-all-${c}`}
                >
                  {working === `all\n${c}` && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
                  {LABEL[c]}
                </Button>
              ))}
            </div>
          )}
        </div>
        <button
          type="button"
          aria-label="Not now for everyone"
          onClick={() => onNotNow(rows)}
          disabled={busy}
          data-testid="mention-invite-dismiss"
          className="rounded p-0.5 text-muted-foreground hover:text-foreground"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}
