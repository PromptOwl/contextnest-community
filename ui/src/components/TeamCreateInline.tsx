/**
 * TeamCreateInline — make a team from the people already in this nest
 * (PO-1853 EX-10, friction audit F-3). The nest's people are listed with
 * checkboxes and "Select all"; a name and one "Create team" make the team,
 * each person keeping their nest role, and share the nest with it. Nothing
 * already typed is typed again, and nobody leaves for the Teams page.
 */
import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Loader2, Plus } from "lucide-react";
import { toast } from "sonner";
import * as api from "../lib/api";
import { keys, reads } from "../lib/queries";
import { EmptyState } from "./EmptyState";

interface Props {
  nestId: string;
  /** Fired after the team is created and shared. */
  onShared: () => void | Promise<void>;
  /** The caller's own address: they own the team, so they are not listed. */
  me?: string;
}

export function TeamCreateInline({ nestId, onShared, me }: Props) {
  const [name, setName] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const qc = useQueryClient();
  const roster = useQuery(reads.mentionable(nestId));
  const people = useMemo(
    () => (roster.data?.people ?? []).filter((p) => p.member !== false && p.email.toLowerCase() !== (me ?? "").toLowerCase()),
    [roster.data, me],
  );
  const all = people.length > 0 && people.every((p) => picked.has(p.email));
  const toggle = (email: string) =>
    setPicked((cur) => {
      const next = new Set(cur);
      if (!next.delete(email)) next.add(email);
      return next;
    });

  const create = async () => {
    const trimmed = name.trim();
    if (!trimmed || picked.size === 0) return;
    setBusy(true);
    try {
      const { team } = await api.createTeamFromNest(nestId, trimmed, [...picked]);
      setName("");
      setPicked(new Set());
      await Promise.all([
        qc.invalidateQueries({ queryKey: keys.teamList() }),
        qc.invalidateQueries({ queryKey: keys.nestTeams(nestId) }),
      ]);
      toast.success(`Made "${team.name}" with ${team.members.length} ${team.members.length === 1 ? "person" : "people"}.`);
      await onShared();
    } catch (err: any) {
      toast.error(err?.message || "Couldn't make the team");
    } finally {
      setBusy(false);
    }
  };

  if (roster.isSuccess && people.length === 0) {
    return (
      <EmptyState
        compact
        title="A team is made from people in this nest."
        hint="Invite people first, then pick them here."
        testId="team-create-empty"
      />
    );
  }

  return (
    <div className="space-y-2" data-testid="team-create-inline">
      <p className="text-xs text-muted-foreground">Make a team from people in this nest. Each keeps their role here.</p>
      <label className="flex items-center gap-2 text-sm font-medium">
        <Checkbox
          checked={all}
          onCheckedChange={(v) => setPicked(v === true ? new Set(people.map((p) => p.email)) : new Set())}
          data-testid="team-create-select-all"
        />
        Select all ({people.length})
      </label>
      <ul className="max-h-48 space-y-1 overflow-y-auto pl-1" aria-label="People in this nest">
        {people.map((p) => (
          <li key={p.email}>
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={picked.has(p.email)} onCheckedChange={() => toggle(p.email)} data-testid="team-create-person" data-email={p.email} />
              <span className="min-w-0 truncate">{p.name?.trim() || p.email}</span>
              {p.name?.trim() && <span className="min-w-0 truncate text-xs text-muted-foreground">{p.email}</span>}
            </label>
          </li>
        ))}
      </ul>
      <div className="flex items-center gap-2">
        <Input
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void create();
          }}
          placeholder="Team name, for example Finance"
          className="h-8"
          aria-label="New team name"
          data-testid="team-create-name"
        />
        <Button size="sm" onClick={() => void create()} disabled={busy || !name.trim() || picked.size === 0} data-testid="team-create-submit">
          {busy ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <Plus className="h-4 w-4 mr-1" />}
          Create team
        </Button>
      </div>
    </div>
  );
}
