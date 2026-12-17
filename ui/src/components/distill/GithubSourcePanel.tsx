/**
 * The GitHub tab of the Distill page. A public repository needs no connection.
 * With a connection the same field also searches the repositories of the person.
 */
import { useDeferredValue, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ExternalLink, Github, Loader2, Lock } from "lucide-react";
import * as api from "../../lib/api";
import { distillPath, repoName } from "../../lib/distill";
import type { SourcePanelProps } from "../../lib/distill-sources";
import { ConnectionCard } from "../connections/ConnectionCard";
import { PickList, type PickFilter, type PickSort } from "./PickList";

const REPO_SORTS: PickSort<api.ConnectedRepo>[] = [
  { id: "name", label: "Name (A to Z)", compare: (a, b) => a.full_name.localeCompare(b.full_name) },
  { id: "name-desc", label: "Name (Z to A)", compare: (a, b) => b.full_name.localeCompare(a.full_name) },
];
const REPO_FILTERS: PickFilter<api.ConnectedRepo>[] = [
  { id: "private", label: "Private", test: (r) => r.private },
  { id: "public", label: "Public", test: (r) => !r.private },
];
const repoText = (r: api.ConnectedRepo) => r.full_name;
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

const CONNECTIONS_KEY = ["connections"] as const;
const LINK = "inline-flex items-center gap-1 underline-offset-2 hover:underline";

export function GithubSourcePanel({ nestId, initial, busy, problem, onStart, submitLabel }: SourcePanelProps) {
  const qc = useQueryClient();
  const [repo, setRepo] = useState(initial.repo);
  const [ref, setRef] = useState(initial.ref);
  const [disconnecting, setDisconnecting] = useState(false);
  const [disconnected, setDisconnected] = useState(false);

  const connections = useQuery({ queryKey: CONNECTIONS_KEY, queryFn: () => api.listConnections() });
  const connection = connections.data?.providers.find((p) => p.id === "github");
  const name = repoName(repo);
  const search = useDeferredValue(name);
  const repos = useQuery({
    queryKey: [...CONNECTIONS_KEY, "github", "repos", search],
    queryFn: () => api.listConnectedRepos(search),
    enabled: !!connection?.connected,
    placeholderData: (previous) => previous,
  });
  const picked = repos.data?.repos.find((r) => r.full_name.toLowerCase() === name.toLowerCase());
  const connectHref = api.connectUrl("github", distillPath({ into: nestId, source: "github", repo: repo.trim(), ref: ref.trim() }));

  const disconnect = async () => {
    setDisconnecting(true);
    try {
      await api.disconnectProvider("github");
      setDisconnected(true);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "GitHub was not disconnected.");
    } finally {
      setDisconnecting(false);
      void qc.invalidateQueries({ queryKey: CONNECTIONS_KEY });
    }
  };

  return (
    <div className="space-y-4">
      {connection && (connection.enabled || connection.connected) && (
        <ConnectionCard
          name="GitHub"
          icon={Github}
          connection={connection}
          connectHref={connectHref}
          description="Connect an account to distill a private repository. The app reads only, and only the repositories that you select on GitHub."
          disconnecting={disconnecting}
          onDisconnect={() => void disconnect()}
        >
          {connection.connected && connection.manage_url && (
            <a className={`${LINK} text-xs text-muted-foreground`} href={connection.manage_url} target="_blank" rel="noopener noreferrer">
              Add or remove repositories on GitHub <ExternalLink className="h-3 w-3" aria-hidden />
            </a>
          )}
          {disconnected && !connection.connected && (
            <p className="text-xs text-muted-foreground" role="status">
              Disconnected. The app is still installed on GitHub.{" "}
              <a className="underline" href="https://github.com/settings/installations" target="_blank" rel="noopener noreferrer">
                Remove it on GitHub
              </a>
              .
            </p>
          )}
        </ConnectionCard>
      )}

      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          onStart({ kind: "github", repo: repo.trim(), ...(ref.trim() ? { ref: ref.trim() } : {}) });
        }}
      >
        <div className="grid gap-3 sm:grid-cols-[2fr_1fr]">
          <div className="space-y-1.5">
            <Label htmlFor="distill-github-repo">Repository</Label>
            <Input
              id="distill-github-repo"
              value={repo}
              onChange={(e) => setRepo(e.target.value)}
              placeholder={connection?.connected ? "Search your repositories, or paste a URL" : "owner/repo or a GitHub URL"}
              autoComplete="off"
              disabled={busy}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="distill-github-ref">Branch or tag (optional)</Label>
            <Input id="distill-github-ref" value={ref} onChange={(e) => setRef(e.target.value)} placeholder={picked?.default_branch || "Default branch"} autoComplete="off" disabled={busy} />
          </div>
        </div>

        {connection?.connected && !picked && !!repos.data?.repos.length && (
          <PickList
            items={repos.data.repos}
            keyOf={(r) => r.full_name}
            textOf={repoText}
            sorts={REPO_SORTS}
            filters={REPO_FILTERS}
            render={(r) => (
              <>
                <span className="truncate">{r.full_name}</span>
                {r.private && <Lock className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-label="Private" />}
              </>
            )}
            onPick={(r) => setRepo(r.full_name)}
            disabled={busy}
            label="Your repositories"
            title="Your repositories"
            testId="distill-github-repos"
          />
        )}
        {repos.data?.truncated && connection?.connected && !picked && (
          <p className="text-xs text-muted-foreground">
            This list stops at 1,000 repositories. To see a missing one,{" "}
            <a className="underline" href={connection.manage_url ?? "https://github.com/settings/installations"} target="_blank" rel="noopener noreferrer">
              select fewer repositories on GitHub
            </a>
            , then refresh.
          </p>
        )}
        {picked?.private && (
          <p className="flex gap-2 rounded-md border bg-muted/40 p-3 text-xs" role="note" data-testid="distill-private-notice">
            <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
            Selected files go to the model this nest uses. Each person with access to drafts in this nest can read the result.
          </p>
        )}

        <Button type="submit" disabled={!nestId || !repo.trim() || busy}>
          {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden />}
          {submitLabel ?? "Distill"}
        </Button>
        <NextStep code={problem?.code ?? null} connection={connection} connectHref={connectHref} />
      </form>
    </div>
  );
}

/** The next step for a refusal, when GitHub can give one. */
function NextStep({ code, connection, connectHref }: { code: string | null; connection: api.ConnectionView | undefined; connectHref: string }) {
  if (!connection?.enabled) return null;
  const label =
    code === "github_repo_not_found"
      ? connection.connected
        ? "Refresh the GitHub connection"
        : "Connect GitHub"
      : code === "connection_stale"
        ? "Refresh the GitHub connection"
        : code === "connection_error"
          ? "Reconnect GitHub"
          : null;
  if (!label) return null;
  return (
    <Button asChild variant="outline" className="ml-2" data-testid="distill-next-step">
      <a href={connectHref}>{label}</a>
    </Button>
  );
}
