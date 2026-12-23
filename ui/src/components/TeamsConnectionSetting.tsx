/**
 * Account page → Teams card (PO-2014; the Slack card's pattern). A person
 * connects their own Microsoft account, so review requests reach them as
 * Teams messages. Connect Teams; connected with the message switch, the
 * install prompt and Disconnect; Reconnect after an administrator removed the
 * link. Hidden when Teams is off or not connected on this server.
 */
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { disconnectTeams, getTeamsConnection, setTeamsApprovalsDm, teamsConnectStartUrl, type TeamsConnection } from "../lib/api";

const sinceDate = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
};

/** The words the card shows. Pure, so tests can read it directly. */
export function teamsStatusText(t: TeamsConnection): string {
  const where = t.tenant_name ?? "your organization";
  if (t.state === "connected" && t.connection) {
    const since = sinceDate(t.connection.since);
    return `Connected in ${where}${since ? ` since ${since}` : ""}.`;
  }
  if (t.state === "needs_reconnect") return "An administrator removed your Teams connection. Reconnect to get review requests in Teams again.";
  return "Get review requests as Teams messages and decide them there. You sign in with Microsoft to connect your account. ContextNest keeps no Microsoft password or token.";
}

/** The card itself, props only (the Slack card's seam), so tests render it directly. */
export function TeamsConnectionRows({
  data,
  busy,
  onConnect,
  onToggle,
  onDisconnect,
}: {
  data: TeamsConnection | null;
  busy: string | boolean | null;
  onConnect: () => void;
  onToggle: (on: boolean) => void;
  onDisconnect: () => void;
}) {
  const off = !!busy;
  if (!data?.available) return null;
  const connected = data.state === "connected" && !!data.connection;
  return (
    <div className="flex items-start justify-between gap-4 border-b border-border py-5" data-testid="teams-connection-setting">
      <div className="min-w-0 space-y-2">
        <div className="text-sm font-medium">Teams</div>
        <p className="text-sm text-muted-foreground" data-testid="teams-connection-status">
          {teamsStatusText(data)}
        </p>
        {connected && (
          <label className="flex items-center gap-2 text-sm">
            <Switch
              checked={data.connection!.approvals_dm}
              disabled={off}
              onCheckedChange={onToggle}
              data-testid="teams-connection-dm-switch"
              aria-label="Teams notifications"
            />
            Teams notifications {data.connection!.approvals_dm ? "on" : "off"}
          </label>
        )}
        {connected && data.install_url && (
          <p className="text-sm text-muted-foreground" data-testid="teams-connection-install">
            {data.install_prompt}{" "}
            <a className="underline" href={data.install_url} target="_blank" rel="noreferrer">
              Install the Nest app
            </a>
          </p>
        )}
      </div>
      {connected ? (
        <Button variant="outline" size="sm" disabled={off} onClick={onDisconnect} data-testid="teams-connection-disconnect">
          Disconnect
        </Button>
      ) : (
        <Button variant="outline" size="sm" disabled={off} onClick={onConnect} data-testid="teams-connection-connect">
          {data.state === "needs_reconnect" ? "Reconnect" : "Connect Teams"}
        </Button>
      )}
    </div>
  );
}

export function TeamsConnectionSetting() {
  const [data, setData] = useState<TeamsConnection | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => {
    // Teams off on this server (404) or not reachable: the card stays hidden.
    getTeamsConnection().then(setData, () => setData(null));
  }, []);
  useEffect(() => {
    load();
    const params = new URLSearchParams(window.location.search);
    if (params.get("teams") === "connected") {
      toast.success("Teams is connected. Review requests will come to you as Teams messages.");
      params.delete("teams");
      const q = params.toString();
      window.history.replaceState(window.history.state, "", `${window.location.pathname}${q ? `?${q}` : ""}${window.location.hash}`);
    }
  }, [load]);

  const act = async (run: () => Promise<unknown>, ok: string) => {
    setBusy(true);
    try {
      await run();
      toast.success(ok);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "That didn't work. Try again.");
    } finally {
      setBusy(false);
      load();
    }
  };

  return (
    <TeamsConnectionRows
      data={data}
      busy={busy}
      onConnect={() => window.location.assign(teamsConnectStartUrl())}
      onToggle={(on) => void act(() => setTeamsApprovalsDm(on), on ? "Teams notifications are on." : "Teams notifications are off. Review requests come by email.")}
      onDisconnect={() => void act(() => disconnectTeams(), "Teams is disconnected. You get no more Teams messages.")}
    />
  );
}
