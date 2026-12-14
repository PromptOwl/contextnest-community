/**
 * "Dana can't edit this document" (PO-1625, PO-1788).
 *
 * Shown right after a write that named someone who lacks the access it
 * implies (request() in lib/api dispatches MENTION_INVITE_EVENT from the
 * response). The naming itself granted nothing. For each person the writer
 * picks one of the choices open to them:
 *   - Add to this document: the document share (POST /grants), edit level.
 *   - Add to the nest: the ordinary nest share at the offer's level. A new
 *     person is POST /collaborators; a collaborator who reads gets the level
 *     change (PATCH /collaborators/:id). Billing confirm, notification and
 *     the escalation cap all apply: these are the Collaborators tab's calls.
 *   - Ask an owner: when no add choice is open (an access request).
 *   - Not now: nothing; the popup does not come back for them on that
 *     document this session.
 * Several people named at once share one card, with "Apply to all".
 *
 * A small card above the composer, at the right, not a modal: the write
 * already went out, and Not now (or Escape) leaves things as they are.
 */
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Loader2, UserPlus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import * as api from "@/lib/api";
import {
  MENTION_INVITE_EVENT,
  DOCUMENT_SHARED_EVENT,
  type DocumentShared,
  isNotNow,
  markNotNow,
  shortName,
  type MentionInviteOffer,
  type NamedPerson,
  type ShareChoice,
} from "@/lib/mention-invite";

interface Row {
  nestId: string;
  nodeId: string;
  nestLevel: "read" | "write";
  person: NamedPerson;
}

type Choice = ShareChoice | "ask";

const rowKey = (r: Row) => `${r.nestId}\n${r.nodeId}\n${r.person.email.toLowerCase()}`;
const choicesOf = (r: Row): Choice[] => (r.person.can_add.length ? r.person.can_add : ["ask"]);
const isDocument = (r: Row) => r.nestLevel === "write";

const LABEL: Record<Choice, string> = {
  document: "Add to this document",
  nest: "Add to the nest",
  ask: "Ask an owner",
};

async function run(r: Row, choice: Choice): Promise<string> {
  const { nestId, nodeId, person } = r;
  const name = shortName(person);
  // The billing confirm names them as this popup does (walk-through W-7).
  const names = api.namesOf([{ email: person.email, name: person.display_name }]);
  if (choice === "document") {
    await api.createGrant(nestId, { target_type: "document", target: nodeId, email: person.email, role: "write" }, names);
    window.dispatchEvent(new CustomEvent<DocumentShared>(DOCUMENT_SHARED_EVENT, { detail: { nestId, nodeId, email: person.email } }));
    return `${name} can now edit this document`;
  }
  if (choice === "nest") {
    const level = r.nestLevel;
    // A collaborator who reads gets the level change; anyone else a new share.
    const row = person.in_nest
      ? ((await api.listCollaborators(nestId)).collaborators ?? []).find(
          (c: { email?: string }) => (c.email || "").toLowerCase() === person.email.toLowerCase(),
        )
      : undefined;
    if (row?.id) await api.updateCollaborator(nestId, row.id, level, names);
    else await api.addCollaborator(nestId, { email: person.email, permission: level }, names);
    return `${name} can now ${level === "write" ? "view and edit" : "view"} this nest`;
  }
  // Someone already in the nest: ask that they may edit this document (PO-1788).
  await api.requestInvite(nestId, person.email, undefined, person.in_nest ? nodeId : undefined);
  return `Asked an owner about ${name}`;
}

export function MentionInviteHost() {
  const [rows, setRows] = useState<Row[]>([]);
  const [busy, setBusy] = useState(false);
  // Which button is working, for its spinner: "<row key>\n<choice>" or "all\n<choice>".
  const [working, setWorking] = useState<string | null>(null);

  useEffect(() => {
    const on = (e: Event) => {
      const offer = (e as CustomEvent<MentionInviteOffer>).detail;
      if (!offer) return;
      setRows((q) => {
        const have = new Set(q.map(rowKey));
        const add = offer.people
          .map((person) => ({ nestId: offer.nestId, nodeId: offer.nodeId, nestLevel: offer.nestLevel, person }))
          .filter((r) => !have.has(rowKey(r)) && !isNotNow(r.nestId, r.nodeId, r.person.email));
        return add.length ? [...q, ...add] : q;
      });
    };
    window.addEventListener(MENTION_INVITE_EVENT, on);
    return () => window.removeEventListener(MENTION_INVITE_EVENT, on);
  }, []);

  const drop = useCallback((done: Row[]) => {
    const gone = new Set(done.map(rowKey));
    setRows((q) => q.filter((r) => !gone.has(rowKey(r))));
  }, []);

  const notNow = useCallback(
    (which: Row[]) => {
      for (const r of which) markNotNow(r.nestId, r.nodeId, r.person.email);
      drop(which);
    },
    [drop],
  );

  useEffect(() => {
    if (rows.length === 0) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) notNow(rows);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [rows, busy, notNow]);

  if (rows.length === 0) return null;

  const act = async (targets: Row[], choice: Choice, from: string) => {
    setBusy(true);
    setWorking(`${from}\n${choice}`);
    const done: Row[] = [];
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
      drop(done);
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
      className="fixed bottom-28 right-6 z-50 w-[min(92vw,480px)] rounded-lg border bg-background p-4 shadow-lg"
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
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => notNow([r])} data-testid="mention-invite-skip">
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
          onClick={() => notNow(rows)}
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
