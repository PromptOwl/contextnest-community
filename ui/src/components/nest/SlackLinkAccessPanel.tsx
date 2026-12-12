/**
 * SlackLinkAccessPanel — what a Slack account link from a card in this nest
 * does to nest access (PO-1624, decided by Misha 2026-12-04). UI twin of
 * `slack_link_access` on PATCH /nests/:id/settings and MCP
 * `context_surfaces_link_access_update`. Owner / nest admin only (the host
 * gates it; the server re-checks). The choice is saved with the rest of the
 * dialog by Save Settings, and Cancel drops it (walk-through W-8: it used to
 * save, and say "Saved", the moment it was picked).
 */
import { Link2 } from "lucide-react";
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

export function SlackLinkAccessPanel({
  value,
  onChange,
  disabled,
}: {
  /** The choice on screen; null while the settings load. */
  value: api.SlackLinkAccess | null;
  onChange: (next: api.SlackLinkAccess) => void;
  disabled?: boolean;
}) {
  const current = SLACK_LINK_ACCESS_OPTIONS.find((o) => o.value === value);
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
      <Select value={value ?? undefined} onValueChange={(v) => onChange(v as api.SlackLinkAccess)} disabled={!value || disabled}>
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
      {current && <p className="text-xs text-muted-foreground" data-testid="slack-link-access-help">{current.help}</p>}
    </div>
  );
}
