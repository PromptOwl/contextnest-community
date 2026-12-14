/**
 * The Google Drive tab of the Distill page: one folder or one file of the
 * person's Drive. A folder gives its 20 last-changed Docs, text and Markdown
 * files. The server reads them with the Drive connection of the person.
 */
import { useDeferredValue, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { FileText, Folder, HardDrive, Loader2, Users } from "lucide-react";
import * as api from "../../lib/api";
import { distillPath } from "../../lib/distill";
import { relTime } from "../../lib/dates";
import type { SourcePanelProps } from "../../lib/distill-sources";
import { ConnectionCard } from "../connections/ConnectionCard";
import { PickList, type PickFilter, type PickSort } from "./PickList";

type DriveItem = api.DriveFileView;
const DRIVE_SORTS: PickSort<DriveItem>[] = [
  { id: "changed", label: "Last changed", compare: (a, b) => b.modified_at.localeCompare(a.modified_at) },
  { id: "name", label: "Name (A to Z)", compare: (a, b) => a.name.localeCompare(b.name) },
  { id: "name-desc", label: "Name (Z to A)", compare: (a, b) => b.name.localeCompare(a.name) },
  { id: "oldest", label: "Oldest change", compare: (a, b) => a.modified_at.localeCompare(b.modified_at) },
];
const DRIVE_FILTERS: PickFilter<DriveItem>[] = [
  { id: "mine", label: "Mine", test: (f) => !f.shared },
  { id: "shared", label: "Shared with me", test: (f) => f.shared },
  { id: "folders", label: "Folders", test: (f) => f.kind === "folder" },
];
const isFolder = (f: DriveItem) => f.kind === "folder";
const driveText = (f: DriveItem) => f.name;
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

const CONNECTIONS_KEY = ["connections"] as const;

export function GdriveSourcePanel({ nestId, busy, problem, onStart, submitLabel }: SourcePanelProps) {
  const qc = useQueryClient();
  const [q, setQ] = useState("");
  const search = useDeferredValue(q.trim());
  const [picked, setPicked] = useState<api.DriveFileView | null>(null);
  const [disconnecting, setDisconnecting] = useState(false);

  const connections = useQuery({ queryKey: CONNECTIONS_KEY, queryFn: () => api.listConnections() });
  const connection = connections.data?.providers.find((p) => p.id === "google");
  const usable = !!connection?.connected && !connection.error;
  const files = useQuery({
    queryKey: [...CONNECTIONS_KEY, "google", "files", search],
    queryFn: () => api.listDriveFiles(search),
    enabled: usable,
    placeholderData: (previous) => previous,
  });
  const connectHref = api.connectUrl("google", distillPath({ into: nestId, source: "gdrive" }));

  const disconnect = async () => {
    setDisconnecting(true);
    try {
      await api.disconnectProvider("google");
      setPicked(null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Google Drive was not disconnected.");
    } finally {
      setDisconnecting(false);
      void qc.invalidateQueries({ queryKey: CONNECTIONS_KEY });
    }
  };

  if (connections.isLoading) return <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" aria-label="Loading" />;
  if (!connection || (!connection.enabled && !connection.connected)) {
    return (
      <p className="text-sm text-muted-foreground" data-testid="distill-gdrive-off">
        Google Drive is not set up on this server. Ask a server admin to add the Google client in Server settings.
      </p>
    );
  }

  return (
    <div className="space-y-4">
      <ConnectionCard
        name="Google Drive"
        icon={HardDrive}
        connection={connection}
        connectHref={connectHref}
        description="Connect your Google account to distill a Drive folder or file. The server reads only, and only when a distill runs."
        disconnecting={disconnecting}
        onDisconnect={() => void disconnect()}
      />

      {usable && (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (picked) onStart({ kind: "gdrive", id: picked.id, name: picked.name });
          }}
        >
          {picked ? (
            <div className="flex items-center gap-2 rounded-md border px-3 py-2 text-sm" data-testid="distill-gdrive-picked">
              {picked.kind === "folder" ? <Folder className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden /> : <FileText className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />}
              <span className="min-w-0 flex-1 truncate">{picked.name}</span>
              <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => setPicked(null)}>
                Change
              </Button>
            </div>
          ) : (
            <div className="space-y-1.5">
              <Label htmlFor="distill-gdrive-search">Folder or file</Label>
              <Input id="distill-gdrive-search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search folders and files, yours and shared, for example Meet Recordings" autoComplete="off" disabled={busy} />
              {files.isError && (
                <p className="text-xs text-destructive" role="alert">
                  {(files.error as Error).message}
                </p>
              )}
              {!!files.data?.files.length && (
                <PickList
                  items={files.data.files}
                  keyOf={(f) => f.id}
                  textOf={driveText}
                  sorts={DRIVE_SORTS}
                  filters={DRIVE_FILTERS}
                  first={isFolder}
                  render={(f) => (
                    <>
                      {f.kind === "folder" ? <Folder className="h-4 w-4 shrink-0 text-muted-foreground" aria-label="Folder" /> : <FileText className="h-4 w-4 shrink-0 text-muted-foreground" aria-label="File" />}
                      <span className="min-w-0 flex-1 truncate">{f.name}</span>
                      {f.shared && (
                        <span className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground" title="Shared with you, or in a shared drive">
                          <Users className="h-3 w-3" aria-hidden /> Shared
                        </span>
                      )}
                      <span className="shrink-0 text-xs text-muted-foreground">{relTime(f.modified_at)}</span>
                    </>
                  )}
                  onPick={setPicked}
                  disabled={busy}
                  label="Your Drive"
                  title="Your Drive"
                  testId="distill-gdrive-files"
                />
              )}
              {files.data && !files.data.files.length && <p className="text-xs text-muted-foreground">No folder or readable file matches.</p>}
            </div>
          )}
          <p className="text-xs text-muted-foreground">A folder gives its 20 last-changed Google Docs, text and Markdown files. The text goes to the model that this nest uses.</p>
          <Button type="submit" disabled={!nestId || !picked || busy}>
            {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden />}
            {submitLabel ?? "Distill"}
          </Button>
          {(problem?.code === "connection_error" || problem?.code === "connection_missing") && connection.enabled && (
            <Button asChild variant="outline" className="ml-2" data-testid="distill-next-step">
              <a href={connectHref}>Reconnect Google Drive</a>
            </Button>
          )}
        </form>
      )}
    </div>
  );
}
