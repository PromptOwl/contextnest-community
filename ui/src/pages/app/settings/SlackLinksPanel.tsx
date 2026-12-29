/**
 * Server settings → Surfaces → Slack links (PO-1762). Who connected which
 * Slack account, and an administrator's Revoke. It acts at once: it is not
 * part of the page's draft and Save.
 */
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { listSurfacesLinks, revokeSurfacesLink, type SurfacesLink } from "../../../lib/api";

const personOf = (l: SurfacesLink) => l.community_name || l.community_email || l.community_user_id;
const slackOf = (l: SurfacesLink) => (l.slack_name ? `@${l.slack_name}` : l.surface_user_id);

export function SlackLinkRows({
  links,
  error,
  busy,
  onRevoke,
}: {
  links: SurfacesLink[] | null;
  error: boolean;
  busy: string | null;
  onRevoke: (link: SurfacesLink) => void;
}) {
  if (error) {
    return (
      <p className="text-sm text-destructive" data-testid="slack-links-error">
        Couldn't load Slack links. Reload to try again.
      </p>
    );
  }
  if (!links) return <p className="text-sm text-muted-foreground">Loading…</p>;
  const slack = links.filter((l) => l.surface === "slack");
  const rows = [...slack.filter((l) => l.status === "active"), ...slack.filter((l) => l.status !== "active")];
  if (rows.length === 0) {
    return (
      <p className="text-sm text-muted-foreground" data-testid="slack-links-empty">
        No one has connected Slack yet.
      </p>
    );
  }
  return (
    <ul className="max-h-96 divide-y divide-border overflow-y-auto">
      {rows.map((l) => (
        <li key={l.id} className="flex items-center justify-between gap-4 py-3" data-testid={`slack-link-row-${l.id}`}>
          <div className="min-w-0">
            <div className="truncate text-sm font-medium">{personOf(l)}</div>
            <div className="truncate text-xs text-muted-foreground">{[slackOf(l), l.team_name || l.team_id].filter(Boolean).join(" · ")}</div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Badge variant={l.status === "active" ? "secondary" : "outline"} data-testid={`slack-link-status-${l.id}`}>
              {l.status === "active" ? "Active" : "Revoked"}
            </Badge>
            {l.status === "active" && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy === l.id}
                onClick={() => onRevoke(l)}
                aria-label={`Revoke the Slack link for ${personOf(l)}`}
                data-testid={`slack-link-revoke-${l.id}`}
              >
                Revoke
              </Button>
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}

export function SlackLinksPanel() {
  const { data, isError, refetch } = useQuery({ queryKey: ["surfaces-links"], queryFn: listSurfacesLinks });
  const [asking, setAsking] = useState<SurfacesLink | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const revoke = async (link: SurfacesLink) => {
    setBusy(link.id);
    try {
      await revokeSurfacesLink(link.id);
      toast.success("The Slack link is revoked.");
      await refetch();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "That didn't work. Try again.");
    } finally {
      setBusy(null);
    }
  };

  return (
    <Card data-testid="slack-links-card">
      <CardHeader>
        <CardTitle className="text-base">Slack links</CardTitle>
        <CardDescription>
          People who connected their Slack account to ContextNest. Revoke a link
          when it is wrong or the Slack account belongs to someone else.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <SlackLinkRows links={data ?? null} error={isError && !data} busy={busy} onRevoke={setAsking} />
      </CardContent>
      <AlertDialog open={!!asking} onOpenChange={(o) => !o && setAsking(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Revoke this Slack link?</AlertDialogTitle>
            <AlertDialogDescription>
              {asking && `${personOf(asking)} (${slackOf(asking)}) stops getting Slack DMs from ContextNest at once, and can't act from Slack. `}
              They can connect again from their Account page.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="slack-link-revoke-cancel">Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => asking && void revoke(asking)} data-testid="slack-link-revoke-confirm">
              Revoke
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}
