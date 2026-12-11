/**
 * "Your apps" on Home (PO-1613): what the person pinned for themselves
 * ("Pin to my Home"), across every nest they can still read. Since PO-1634
 * that is every tile kind: apps (open as the app, full screen), views,
 * tables, artifacts and boards, each with its nest's name. Nothing while the
 * document pins switch is off. With no apps, one line says how to build the
 * first one (PO-1615), acting on the first nest the person can write to.
 *
 * `variant="rail"` is the Apps section of the Home rail (PO-1628): the rail
 * draws the heading, the tiles sit three to a row, and it never draws nothing:
 * with no apps and no way to build one here it says so in one line.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useAuth } from "../auth/AuthContext";
import * as api from "../lib/api";
import { keys, reads } from "../lib/queries";
import { useAppNav } from "../lib/app-nav";
import { appsEmptyActions, homeAppsTarget, hootieAvailable, HOOTIE_APP_QUESTION } from "../lib/app-pins";
import { hootieOpenEvent } from "../lib/hootie-panel";
import { RAIL_EMPTY } from "../lib/home-rail";
import { AppsEmptyLine, AppTile } from "./nest/DocPins";

export function HomeApps({ nests = [], variant = "row" }: { nests?: Array<{ id: string; name?: string | null }>; variant?: "row" | "rail" }) {
  const rail = variant === "rail";
  const none = rail ? <p className="text-sm text-muted-foreground" data-testid="home-apps-none">{RAIL_EMPTY.apps}</p> : null;
  const { docPinsEnabled, hootieEnabled, runnerKeyConfigured, isAdmin } = useAuth();
  const nav = useAppNav();
  const qc = useQueryClient();
  const { data } = useQuery({ ...reads.homeApps(), enabled: docPinsEnabled });
  if (!docPinsEnabled || !data) return none;
  if (data.apps.length === 0) {
    // The nests Home lists (pending invites left out), in its order.
    const target = homeAppsTarget(nests);
    const actions = target
      ? appsEmptyActions({ docPinsEnabled, appCount: 0, canWrite: target.canWrite && !!nav.openNewDocument, hootieEnabled: hootieAvailable({ hootieEnabled, runnerKeyConfigured, isAdmin }) })
      : null;
    if (!target || !actions) return none;
    const askHootie = () => {
      nav.openNest(target.nestId, target.nestName, target.isOwner, false);
      // After the nest page mounts, so Hootie opens scoped to it.
      setTimeout(() => window.dispatchEvent(hootieOpenEvent(HOOTIE_APP_QUESTION)), 0);
    };
    const line = (
      <AppsEmptyLine
        onAskHootie={actions.askHootie ? askHootie : undefined}
        onNewApp={actions.newApp ? () => nav.openNewDocument?.(target.nestId, target.nestName, target.isOwner) : undefined}
      />
    );
    if (rail) return <div data-testid="home-apps-empty">{line}</div>;
    return (
      <section className="space-y-2" data-testid="home-apps-empty" aria-label="Your apps">
        <h2 className="text-sm font-medium text-muted-foreground">Your apps</h2>
        <AppsEmptyLine
          onAskHootie={actions.askHootie ? askHootie : undefined}
          onNewApp={actions.newApp ? () => nav.openNewDocument?.(target.nestId, target.nestName, target.isOwner) : undefined}
        />
      </section>
    );
  }

  const unpin = async (a: api.HomeApp) => {
    try {
      await api.unpinDoc(a.nest_id, a.node_id, "user");
    } catch (e) {
      toast.error(e instanceof Error && e.message ? e.message : "Couldn't unpin");
    } finally {
      void qc.invalidateQueries({ queryKey: keys.homeApps() });
      void qc.invalidateQueries({ queryKey: keys.docPins(a.nest_id) });
    }
  };

  const tiles = data.apps.map((a) => (
    <AppTile
      key={`${a.nest_id}:${a.node_id}`}
      nestId={a.nest_id}
      nodeId={a.node_id}
      kind={a.kind ?? "app"}
      title={a.title}
      subtitle={a.nest_name}
      onUnpin={() => void unpin(a)}
      unpinLabel={`Unpin ${a.title} from my Home`}
      className={rail ? "w-auto min-w-0" : undefined}
    />
  ));
  if (rail) return <div className="grid grid-cols-3 gap-2" data-testid="home-apps">{tiles}</div>;
  return (
    <section className="space-y-2" data-testid="home-apps" aria-label="Your apps">
      <h2 className="text-sm font-medium text-muted-foreground">Your apps</h2>
      <div className="flex flex-wrap gap-2">{tiles}</div>
    </section>
  );
}
