/**
 * Account page → Slack card (PO-1762, PRD D1, D8). A person connects their
 * own Slack account with Sign in with Slack, so review requests can reach
 * them as Slack DMs. Three states per connected workspace: Connect Slack;
 * connected with a switch for each type of DM and Disconnect; Reconnect after an
 * administrator removed the link. Hidden when no workspace is connected.
 */
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import {
  disconnectSlack,
  getSlackConnection,
  setSlackDmSwitch,
  slackConnectStartUrl,
  type SlackConnection,
  type SlackDmSwitch,
  type SlackWorkspaceConnection,
} from "../lib/api";

const sinceDate = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
};

/** The words the card shows for one workspace. Pure, so the tests read it directly. */
export function slackStatusText(w: SlackWorkspaceConnection, several: boolean): string {
  const where = w.team_name ?? w.team_id ?? "your Slack workspace";
  if (w.state === "connected" && w.connection) {
    const since = sinceDate(w.connection.since);
    return `Connected as @${w.connection.slack_name} in ${where}${since ? ` since ${since}` : ""}.`;
  }
  if (w.state === "needs_reconnect") return `An administrator removed your Slack connection${several ? ` in ${where}` : ""}. Reconnect to get review requests in Slack again.`;
  return `Get review requests as Slack DMs and decide them there. You sign in to Slack${several ? ` (${where})` : ""} to connect your account. ContextNest keeps no Slack password or token.`;
}

const personal = (data: SlackConnection) => !!data.personal_dm;

/** The person's switches, in the order the card shows them (PO-2195). */
const SWITCHES: Array<{ key: SlackDmSwitch; label: string; testid: string; shown: (data: SlackConnection, c: NonNullable<SlackWorkspaceConnection["connection"]>) => boolean }> = [
  { key: "approvals_dm", label: "Review requests", testid: "dm-switch", shown: () => true },
  { key: "dm_all_reviews", label: "Every review I can approve, not only the ones sent to me", testid: "dm-all-reviews", shown: (_, c) => c.approvals_dm },
  { key: "dm_assigned", label: "Assignments", testid: "dm-assigned", shown: personal },
  { key: "dm_comments", label: "Comments and replies", testid: "dm-comments", shown: personal },
  { key: "dm_mentions", label: "Mentions", testid: "dm-mentions", shown: personal },
];

export function SlackConnectionRows({
  data,
  busy,
  onConnect,
  onToggle,
  onDisconnect,
}: {
  data: SlackConnection | null;
  busy: string | null;
  onConnect: (installId: string) => void;
  onToggle: (installId: string, key: SlackDmSwitch, on: boolean) => void;
  onDisconnect: (installId: string) => void;
}) {
  if (!data?.available) return null;
  const several = data.workspaces.length > 1;
  return (
    <>
      {data.workspaces.map((w) => {
        const testid = (s: string) => `slack-connection-${s}${several ? `-${w.install_id}` : ""}`;
        return (
          <div key={w.install_id} className="flex items-start justify-between gap-4 border-b border-border py-5" data-testid={testid("setting")}>
            <div className="min-w-0 space-y-2">
              <div className="text-sm font-medium">{several ? `Slack: ${w.team_name ?? w.team_id ?? "workspace"}` : "Slack"}</div>
              <p className="text-sm text-muted-foreground" data-testid={testid("status")}>
                {slackStatusText(w, several)}
              </p>
              {w.state === "connected" && w.connection && (
                <div className="space-y-2">
                  <p className="text-sm">Send me a Slack DM for:</p>
                  {SWITCHES.filter((s) => s.shown(data, w.connection!)).map((s) => (
                    <label key={s.key} className="flex items-center gap-2 text-sm">
                      <Switch
                        checked={!!w.connection![s.key]}
                        disabled={busy === w.install_id}
                        onCheckedChange={(on) => onToggle(w.install_id, s.key, on)}
                        data-testid={testid(s.testid)}
                        aria-label={s.label}
                      />
                      {s.label}
                    </label>
                  ))}
                  {!data.personal_dm && (
                    <p className="text-xs text-muted-foreground">An administrator can turn on Slack DMs for assignments, comments and mentions.</p>
                  )}
                </div>
              )}
            </div>
            {w.state === "connected" ? (
              <Button variant="outline" size="sm" disabled={busy === w.install_id} onClick={() => onDisconnect(w.install_id)} data-testid={testid("disconnect")}>
                Disconnect
              </Button>
            ) : (
              <Button variant="outline" size="sm" disabled={busy === w.install_id} onClick={() => onConnect(w.install_id)} data-testid={testid("connect")}>
                {w.state === "needs_reconnect" ? "Reconnect" : "Connect Slack"}
              </Button>
            )}
          </div>
        );
      })}
    </>
  );
}

export function SlackConnectionSetting() {
  const [data, setData] = useState<SlackConnection | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const load = useCallback(() => {
    // Slack off on this server (404) or not reachable: the card stays hidden.
    getSlackConnection().then(setData, () => setData(null));
  }, []);
  useEffect(() => {
    load();
    const params = new URLSearchParams(window.location.search);
    if (params.get("slack") === "connected") {
      toast.success("Slack is connected. Review requests will come to you as Slack DMs.");
      params.delete("slack");
      const q = params.toString();
      window.history.replaceState(window.history.state, "", `${window.location.pathname}${q ? `?${q}` : ""}${window.location.hash}`);
    }
  }, [load]);

  const act = async (installId: string, run: () => Promise<unknown>, ok: string) => {
    setBusy(installId);
    try {
      await run();
      toast.success(ok);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "That didn't work. Try again.");
    } finally {
      setBusy(null);
      load();
    }
  };

  return (
    <SlackConnectionRows
      data={data}
      busy={busy}
      onConnect={(id) => window.location.assign(slackConnectStartUrl(id))}
      onToggle={(id, key, on) => void act(id, () => setSlackDmSwitch(id, key, on), on ? "Saved. You get these as Slack DMs." : "Saved. These no longer come as Slack DMs.")}
      onDisconnect={(id) => void act(id, () => disconnectSlack(id), "Slack is disconnected. You get no more Slack DMs.")}
    />
  );
}
