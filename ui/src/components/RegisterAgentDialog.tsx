/**
 * Register an agent (PO-1557): one form, reached from Control room > Agents,
 * Chat > My agents and the chat @-picker when nothing matches. It creates an
 * agent document in the nest's agents/ folder (POST /nests/:id/agents, MCP
 * context_agent_register). Owner or admin of the nest.
 */
import { useState } from "react";
import { AlertCircle } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { registerAgent } from "../lib/api";
import { registeredLine } from "../lib/register-agent";

export function RegisterAgentFields({
  nests,
  nest,
  setNest,
  name,
  setName,
  runtime,
  setRuntime,
  description,
  setDescription,
}: {
  nests: Array<{ id: string; name: string }>;
  nest: string;
  setNest: (id: string) => void;
  name: string;
  setName: (v: string) => void;
  runtime: string;
  setRuntime: (v: string) => void;
  description: string;
  setDescription: (v: string) => void;
}) {
  return (
    <>
      {nests.length > 1 ? (
        <div className="space-y-1.5">
          <Label htmlFor="register-agent-nest">Nest</Label>
          <select id="register-agent-nest" className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={nest} onChange={(e) => setNest(e.target.value)}>
            {nests.map((n) => (
              <option key={n.id} value={n.id}>
                {n.name}
              </option>
            ))}
          </select>
        </div>
      ) : (
        <p className="text-sm">
          Nest: <span className="font-medium">{nests[0]?.name ?? "none"}</span>
        </p>
      )}
      <div className="space-y-1.5">
        <Label htmlFor="register-agent-name">Name</Label>
        <Input id="register-agent-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Claude Code (Priya's laptop)" maxLength={120} required data-testid="register-agent-name" />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="register-agent-runtime">Runs on</Label>
        <Input id="register-agent-runtime" value={runtime} onChange={(e) => setRuntime(e.target.value)} placeholder="claude-code" maxLength={40} pattern="[a-z0-9_-]{1,40}" />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="register-agent-desc">What it does</Label>
        <Input id="register-agent-desc" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Coding agent. Reports each session as a run." maxLength={1000} />
      </div>
    </>
  );
}

export function RegisterAgentDialog({
  open,
  onOpenChange,
  nests,
  defaultNest,
  initialName = "",
  onManageKeys,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Only nests the person may register in (owner or admin). */
  nests: Array<{ id: string; name: string }>;
  defaultNest?: string | null;
  /** The @-picker passes what was typed after the @. */
  initialName?: string;
  /** Absent where the app cannot open the keys page (a nest's own chat). */
  onManageKeys?: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[480px]">
        <DialogHeader>
          <DialogTitle>Register an agent</DialogTitle>
          <DialogDescription>Tell the nest about an agent you run, like Claude Code, Grok or a script. It gets an agent document in agents/, governed like anything else. Owner or admin of the nest.</DialogDescription>
        </DialogHeader>
        {/* Dialog content unmounts when closed, so each open starts a fresh form. */}
        <RegisterAgentBody nests={nests} defaultNest={defaultNest} initialName={initialName} onClose={() => onOpenChange(false)} onManageKeys={onManageKeys} />
      </DialogContent>
    </Dialog>
  );
}

function RegisterAgentBody({
  nests,
  defaultNest,
  initialName,
  onClose,
  onManageKeys,
}: {
  nests: Array<{ id: string; name: string }>;
  defaultNest?: string | null;
  initialName: string;
  onClose: () => void;
  onManageKeys?: () => void;
}) {
  const [picked, setNest] = useState(defaultNest ?? "");
  const [name, setName] = useState(initialName);
  const [runtime, setRuntime] = useState("claude-code");
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ node_id: string; created: boolean; owner?: string | null } | null>(null);
  // Derived, so a nest list that changes while open never leaves a stale pick.
  const nest = nests.some((n) => n.id === picked) ? picked : (nests[0]?.id ?? "");
  const nestName = nests.find((n) => n.id === nest)?.name ?? "the nest";
  const submit = async (ev: React.FormEvent) => {
    ev.preventDefault();
    setBusy(true);
    setError(null);
    try {
      setDone(await registerAgent(nest, { name: name.trim(), runtime: runtime.trim() || undefined, description: description.trim() || undefined }));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't register the agent.");
    } finally {
      setBusy(false);
    }
  };
  return done ? (
    <div className="space-y-3 text-sm" data-testid="register-agent-done">
      <p>{registeredLine(done, nestName)}</p>
      <DialogFooter>
        <Button variant="outline" onClick={onClose}>
          Done
        </Button>
        {onManageKeys && (
          <Button
            onClick={() => {
              onClose();
              onManageKeys();
            }}
          >
            Create a nest key
          </Button>
        )}
      </DialogFooter>
    </div>
  ) : (
    <form onSubmit={submit} className="space-y-3">
      <RegisterAgentFields nests={nests} nest={nest} setNest={setNest} name={name} setName={setName} runtime={runtime} setRuntime={setRuntime} description={description} setDescription={setDescription} />
      {error && (
        <Alert variant="destructive">
          <AlertCircle className="h-4 w-4" />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" disabled={busy || !name.trim() || !nest} data-testid="register-agent-submit">
          {busy ? "Registering…" : "Register"}
        </Button>
      </DialogFooter>
    </form>
  );
}
