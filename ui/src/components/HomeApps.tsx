/**
 * "Your apps" on Home (PO-1613): the views that are apps the person pinned
 * for themselves ("Pin to my Home"), across every nest they can still read.
 * Each tile opens the view as the app, full screen. Nothing while the
 * document pins switch is off, and nothing when there are no apps.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useAuth } from "../auth/AuthContext";
import * as api from "../lib/api";
import { keys, reads } from "../lib/queries";
import { AppTile } from "./nest/DocPins";

export function HomeApps() {
  const { docPinsEnabled } = useAuth();
  const qc = useQueryClient();
  const { data } = useQuery({ ...reads.homeApps(), enabled: docPinsEnabled });
  if (!docPinsEnabled || !data || data.apps.length === 0) return null;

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

  return (
    <section className="space-y-2" data-testid="home-apps" aria-label="Your apps">
      <h2 className="text-sm font-medium text-muted-foreground">Your apps</h2>
      <div className="flex flex-wrap gap-2">
        {data.apps.map((a) => (
          <AppTile
            key={`${a.nest_id}:${a.node_id}`}
            nestId={a.nest_id}
            nodeId={a.node_id}
            title={a.title}
            subtitle={a.nest_name}
            onUnpin={() => void unpin(a)}
            unpinLabel={`Unpin ${a.title} from my Home`}
          />
        ))}
      </div>
    </section>
  );
}
