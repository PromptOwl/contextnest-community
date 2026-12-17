/** The connection of a person to one source provider: its state, connect, refresh and disconnect. */
import type { ReactNode } from "react";
import { Check, Loader2, TriangleAlert, Unplug, type LucideIcon } from "lucide-react";
import { relTime } from "../../lib/dates";
import type { ConnectionView } from "../../lib/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

export function ConnectionCard({
  name,
  icon: Icon,
  connection,
  connectHref,
  description,
  disconnecting,
  onDisconnect,
  children,
}: {
  name: string;
  icon: LucideIcon;
  connection: ConnectionView;
  /** A browser navigation. It connects, and it also refreshes. */
  connectHref: string;
  /** What a connection adds, for a person who has none. */
  description: string;
  disconnecting: boolean;
  onDisconnect: () => void;
  children?: ReactNode;
}) {
  const { connected, error, stale } = connection;
  return (
    <div className="space-y-3 rounded-md border p-4" data-testid={`connection-card-${connection.id}`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <Icon className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden />
          <div className="min-w-0">
            <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
              <span className="truncate">{connected ? connection.account_label : name}</span>
              {connected && !error && !stale && (
                <Badge variant="secondary" className="gap-1">
                  <Check className="h-3 w-3" aria-hidden /> Connected
                </Badge>
              )}
              {connected && (error || stale) && (
                <Badge variant={error ? "destructive" : "outline"} className="gap-1">
                  <TriangleAlert className="h-3 w-3" aria-hidden /> {error ? "Error" : "Refresh needed"}
                </Badge>
              )}
            </p>
            <p className="text-xs text-muted-foreground">
              {!connected ? description : (error ?? `Access checked ${relTime(connection.verified_at)}.${stale ? " Refresh before you distill a private repository." : ""}`)}
            </p>
          </div>
        </div>
        <div className="flex shrink-0 gap-2">
          {connection.enabled && (
            <Button asChild size="sm" variant={connected && !error && !stale ? "outline" : "default"}>
              <a href={connectHref} data-testid={`connection-connect-${connection.id}`}>
                {!connected ? `Connect ${name}` : error ? `Reconnect ${name}` : "Refresh"}
              </a>
            </Button>
          )}
          {connected && (
            <Button size="sm" variant="ghost" disabled={disconnecting} onClick={onDisconnect}>
              {disconnecting ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden /> : <Unplug className="mr-1.5 h-3.5 w-3.5" aria-hidden />}
              Disconnect
            </Button>
          )}
        </div>
      </div>
      {children}
    </div>
  );
}
