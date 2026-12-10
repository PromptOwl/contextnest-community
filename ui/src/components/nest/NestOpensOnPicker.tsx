/**
 * Setup › Where it opens (PO-1627, One nest shape; mock frame 5, section 5):
 * which of the three views a nest opens on. Owners and admins pick; everyone
 * else who reaches Setup sees the choice. Saves on click, like the other
 * per-nest switches (PATCH /nests/:id/settings `opens_on`).
 */
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import * as api from "../../lib/api";
import { keys } from "../../lib/queries";
import { NEST_VIEW_KEYS, NEST_VIEW_LABELS, nestOpensOn, type NestViewKey } from "../../lib/nest-tabs";

interface Props {
  nestId: string;
  nestName: string;
  /** The stored choice (null until the nest has loaded: Documents). */
  value: string | null;
  canEdit: boolean;
  /** Chat is on in this nest; when it isn't, the Chat choice says so. */
  chatOffered: boolean;
  onSaved: (view: NestViewKey) => void;
  /** Inside the Setup page, which titles the section itself (PO-1635). */
  bare?: boolean;
}

export function NestOpensOnPicker({ nestId, nestName, value, canEdit, chatOffered, onSaved, bare }: Props) {
  const qc = useQueryClient();
  const current = nestOpensOn(value);
  const [saving, setSaving] = useState<NestViewKey | null>(null);

  const pick = async (view: NestViewKey) => {
    if (!canEdit || view === current || saving) return;
    setSaving(view);
    try {
      const out = await api.updateNestSettings(nestId, { opens_on: view });
      onSaved(nestOpensOn(out.opens_on ?? view));
      await Promise.all([
        qc.invalidateQueries({ queryKey: keys.nest(nestId) }),
        qc.invalidateQueries({ queryKey: keys.settings(nestId) }),
      ]);
      toast.success(`${nestName} now opens on ${NEST_VIEW_LABELS[view]}`);
    } catch (e) {
      toast.error((e as Error | undefined)?.message || "Could not change where the nest opens");
    } finally {
      setSaving(null);
    }
  };

  return (
    <section aria-labelledby={bare ? "setup-opens-on-title" : "setup-opens-on"} className="space-y-3" data-testid="nest-opens-on">
      {!bare && (
        <div className="space-y-1">
          <h2 id="setup-opens-on" className="text-base font-semibold">
            Where it opens
          </h2>
          <p className="text-sm text-muted-foreground">What people see first when they open {nestName}.</p>
        </div>
      )}
      <div role="radiogroup" aria-label="Where it opens" className="flex flex-wrap gap-2">
        {NEST_VIEW_KEYS.map((v) => {
          const checked = current === v;
          return (
            <button
              key={v}
              type="button"
              role="radio"
              aria-checked={checked}
              disabled={!canEdit || !!saving}
              onClick={() => void pick(v)}
              data-testid={`nest-opens-on-${v}`}
              className={cn(
                "inline-flex h-10 items-center gap-2.5 rounded-md border px-3.5 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default",
                checked ? "border-primary font-medium text-foreground ring-1 ring-primary" : "text-muted-foreground",
                canEdit && !checked && "hover:border-foreground/30 hover:text-foreground",
              )}
            >
              <span
                aria-hidden
                className={cn(
                  "flex h-4 w-4 items-center justify-center rounded-full border",
                  checked ? "border-primary" : "border-muted-foreground/50",
                )}
              >
                {checked && <span className="h-2 w-2 rounded-full bg-primary" />}
              </span>
              {NEST_VIEW_LABELS[v]}
            </button>
          );
        })}
      </div>
      {!canEdit && <p className="text-xs text-muted-foreground">Only an owner or admin of this nest can change it.</p>}
      {canEdit && current === "chat" && !chatOffered && (
        <p className="text-xs text-muted-foreground">Chat is off in this nest, so people land on Documents until it is turned on.</p>
      )}
    </section>
  );
}
