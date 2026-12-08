/**
 * Add an agent (PO-1557), from Chat > My agents and the chat @-picker. Hires
 * it through POST /nests/:id/hire: an agent you run gets its own key, shown
 * once with its setup, then the page waits for its first contact; "one of
 * ours" lists the catalog, with the reason when one is unavailable.
 */
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertCircle } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { hireAgent, hireCatalog, listHired, type HiredAgent } from "../lib/api";
import { relTime } from "../lib/dates";
import { agentHandle, agentSetup, contactState, type AgentTool } from "../lib/register-agent";

type Nest = { id: string; name: string };
type Done = { hired: HiredAgent; created: boolean; api_key?: string };

export function AddAgentDialog({
  open,
  onOpenChange,
  nests,
  defaultNest,
  initialName = "",
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Only nests the person may add an agent to (writers). */
  nests: Nest[];
  defaultNest?: string | null;
  /** The @-picker passes what was typed after the @. */
  initialName?: string;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[520px]">
        <DialogHeader>
          <DialogTitle>Add an agent</DialogTitle>
          <DialogDescription>Connect an agent you run, like Claude Code or Grok, or add one of ours.</DialogDescription>
        </DialogHeader>
        {/* Dialog content unmounts when closed, so each open starts a fresh form. */}
        <AddAgentBody nests={nests} defaultNest={defaultNest} initialName={initialName} onClose={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}

function AddAgentBody({ nests, defaultNest, initialName, onClose }: { nests: Nest[]; defaultNest?: string | null; initialName: string; onClose: () => void }) {
  const [picked, setNest] = useState(defaultNest ?? "");
  const [mode, setMode] = useState<"mine" | "ours">("mine");
  const [name, setName] = useState(initialName);
  const [tool, setTool] = useState<AgentTool>("claude-code");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<Done | null>(null);
  const nest = nests.some((n) => n.id === picked) ? picked : (nests[0]?.id ?? "");
  const nestName = nests.find((n) => n.id === nest)?.name ?? "the nest";
  const catalog = useQuery({ queryKey: ["hire-catalog", nest], queryFn: () => hireCatalog(nest), enabled: mode === "ours" && !!nest });

  const hire = async (body: Parameters<typeof hireAgent>[1]) => {
    setBusy(true);
    setError(null);
    try {
      setDone(await hireAgent(nest, body));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't add the agent.");
    } finally {
      setBusy(false);
    }
  };

  if (done) return <AddedStep nest={nest} nestName={nestName} tool={tool} done={done} onClose={onClose} />;

  return (
    <div className="space-y-3">
      {nests.length > 1 ? (
        <div className="space-y-1.5">
          <Label htmlFor="add-agent-nest">Nest</Label>
          <select id="add-agent-nest" className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={nest} onChange={(e) => setNest(e.target.value)}>
            {nests.map((n) => (
              <option key={n.id} value={n.id}>
                {n.name}
              </option>
            ))}
          </select>
        </div>
      ) : (
        <p className="text-sm">
          Nest: <span className="font-medium">{nestName}</span>
        </p>
      )}
      <div className="flex gap-2" role="radiogroup" aria-label="Which agent">
        <Button type="button" size="sm" variant={mode === "mine" ? "default" : "outline"} role="radio" aria-checked={mode === "mine"} onClick={() => setMode("mine")}>
          I already have one
        </Button>
        <Button type="button" size="sm" variant={mode === "ours" ? "default" : "outline"} role="radio" aria-checked={mode === "ours"} onClick={() => setMode("ours")} data-testid="add-agent-ours">
          One of ours
        </Button>
      </div>
      {error && (
        <Alert variant="destructive">
          <AlertCircle className="h-4 w-4" />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {mode === "mine" ? (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            void hire({ kind: "key", handle: agentHandle(name), name: name.trim() });
          }}
        >
          <div className="space-y-1.5">
            <Label htmlFor="add-agent-name">Name</Label>
            <Input id="add-agent-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Grok" maxLength={63} required data-testid="add-agent-name" />
            {agentHandle(name) && <p className="text-xs text-muted-foreground">People reach it as @{agentHandle(name)}.</p>}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="add-agent-tool">It runs in</Label>
            <select id="add-agent-tool" className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={tool} onChange={(e) => setTool(e.target.value as AgentTool)}>
              <option value="claude-code">Claude Code</option>
              <option value="other">Another MCP client (Grok, Cursor, a script)</option>
            </select>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy || !agentHandle(name) || !nest} data-testid="add-agent-submit">
              {busy ? "Adding…" : "Add"}
            </Button>
          </DialogFooter>
        </form>
      ) : (
        <ul className="space-y-2" data-testid="add-agent-catalog">
          {catalog.isLoading && <li className="text-sm text-muted-foreground">Loading…</li>}
          {(catalog.data?.catalog ?? [])
            .filter((c) => c.kind === "hootie" || c.kind === "watcher")
            .map((c) => (
              <li key={c.kind} className="rounded-md border p-3 text-sm">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-medium">{c.name}</p>
                    <p className="text-muted-foreground">{c.description}</p>
                    {!c.available && <p className="mt-1 text-amber-700 dark:text-amber-400">Unavailable: {c.reason}</p>}
                  </div>
                  <Button size="sm" disabled={!c.available || busy} onClick={() => void hire({ kind: c.kind })}>
                    Add
                  </Button>
                </div>
              </li>
            ))}
        </ul>
      )}
    </div>
  );
}

function AddedStep({ nest, nestName, tool, done, onClose }: { nest: string; nestName: string; tool: AgentTool; done: Done; onClose: () => void }) {
  const { hired, created, api_key } = done;
  // Poll for the first contact while waiting; stop once it has connected.
  const list = useQuery({
    queryKey: ["hire", nest],
    queryFn: () => listHired(nest),
    enabled: hired.kind === "key",
    refetchInterval: (q) => (q.state.data?.hired.find((h) => h.kind === "key" && h.handle === hired.handle)?.last_used_at ? false : 5000),
  });
  const row = list.data?.hired.find((h) => h.kind === "key" && h.handle === hired.handle) ?? hired;
  const contact = contactState(row.last_used_at, row.hired_at, Date.now());
  const setup = api_key ? agentSetup(tool, hired.handle, `${window.location.origin}/nests/${nest}/mcp`, api_key) : null;
  return (
    <div className="space-y-3 text-sm" data-testid="add-agent-done">
      {!created ? (
        <p>
          @{hired.handle} is already in {nestName}
          {hired.hired_by ? `, added by ${hired.hired_by}` : ""}. No second agent was made.
        </p>
      ) : (
        <p>@{hired.handle} is added to {nestName}.</p>
      )}
      {setup && (
        <div className="space-y-1.5">
          <p className="font-medium">Copy this into its setup now. The key is shown only once.</p>
          <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-all rounded-md bg-muted p-2 font-mono text-xs" data-testid="add-agent-setup">
            {setup}
          </pre>
          <CopyButton text={setup} size="sm" variant="outline" />
        </div>
      )}
      {hired.kind === "key" && (
        <p role="status" data-testid="add-agent-contact">
          {contact.kind === "connected"
            ? `Connected. Last contact ${relTime(contact.at.toISOString())}.`
            : contact.kind === "waiting"
              ? "Waiting for first contact…"
              : "No contact yet. Check that the setup above is in the agent's tool, that the tool was restarted, and that it can reach this server."}
        </p>
      )}
      <DialogFooter>
        <Button onClick={onClose}>Done</Button>
      </DialogFooter>
    </div>
  );
}
