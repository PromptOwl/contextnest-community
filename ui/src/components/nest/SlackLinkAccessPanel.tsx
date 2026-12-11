/**
 * SlackLinkAccessPanel — what a Slack account link from a card in this nest
 * does to nest access (PO-1624, decided by Misha 2026-12-04). UI twin of
 * `slack_link_access` on PATCH /nests/:id/settings and MCP
 * `context_surfaces_link_access_update`. Owner / nest admin only (the host
 * gates it; the server re-checks). Saves on change, like SystemsPanel.
 */
import { useEffect, useState } from "react";
import { Link2, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Label } from "@/components/ui/label";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import * as api from "../../lib/api";

export const SLACK_LINK_ACCESS_OPTIONS: Array<{ value: api.SlackLinkAccess; label: string; help: string }> = [
  {
    value: "ask_owner",
    label: "Ask an owner",
    help: "The person is not added. The owner and admins get an access request to approve or deny.",
  },
  {
    value: "automatic",
    label: "Add as viewer",
    help: "The person can read this nest as soon as they link.",
  },
  {
    value: "off",
    label: "Do not give access",
    help: "Linking never changes who can open this nest. Share it from Collaborators.",
  },
];

export function SlackLinkAccessPanel({ nestId }: { nestId: string }) {
  const [mode, setMode] = useState<api.SlackLinkAccess | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    api
      .getNestSettings(nestId)
      .then((s) => {
        if (!cancelled) setMode(s.slack_link_access ?? "ask_owner");
      })
      .catch(() => {
        if (!cancelled) setMode("ask_owner");
      });
    return () => {
      cancelled = true;
    };
  }, [nestId]);

  const change = async (next: api.SlackLinkAccess) => {
    const prev = mode;
    setMode(next);
    setBusy(true);
    try {
      const saved = await api.updateNestSettings(nestId, { slack_link_access: next });
      setMode(saved.slack_link_access ?? next);
      toast.success("Saved");
    } catch (err: any) {
      setMode(prev);
      toast.error(err?.message || "Couldn't save this setting");
    } finally {
      setBusy(false);
    }
  };

  const current = SLACK_LINK_ACCESS_OPTIONS.find((o) => o.value === mode);
  return (
    <div className="rounded-lg border p-4 space-y-3" data-testid="slack-link-access-panel">
      <div className="space-y-1">
        <Label htmlFor="slack-link-access" className="flex items-center gap-2 text-sm font-medium">
          <Link2 className="h-4 w-4" /> Slack account links
        </Label>
        <p className="text-xs text-muted-foreground">
          When someone links their Slack account from a card in this nest and cannot open the nest yet.
          A private DM nest or a channel's own nest never gives access.
        </p>
      </div>
      <div className="flex items-center gap-2">
        <Select value={mode ?? undefined} onValueChange={(v) => void change(v as api.SlackLinkAccess)} disabled={!mode || busy}>
          <SelectTrigger id="slack-link-access" className="w-[220px]" aria-label="Slack account links">
            <SelectValue placeholder="Loading…" />
          </SelectTrigger>
          <SelectContent>
            {SLACK_LINK_ACCESS_OPTIONS.map((o) => (
              <SelectItem key={o.value} value={o.value}>
                {o.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {busy && <Loader2 className="h-4 w-4 animate-spin" />}
      </div>
      {current && <p className="text-xs text-muted-foreground" data-testid="slack-link-access-help">{current.help}</p>}
    </div>
  );
}
