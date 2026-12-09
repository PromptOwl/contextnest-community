/**
 * The MCP tab of the Distill page. Two ways to read the content:
 *   - My agent reads it: the person's own agent reads with its MCP servers,
 *     from a prompt (kind "mcp"). A schedule cannot use this.
 *   - This server reads it: one tool call on a remote MCP server that this
 *     server makes itself (kind "mcp_server"). A schedule can use this.
 */
import { useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { SourcePanelProps } from "../../lib/distill-sources";
import { parseMcpArgs } from "../../lib/distill";

export function McpSourcePanel({ nestId, busy, onStart, submitLabel, repeat }: SourcePanelProps) {
  const [chosen, setChosen] = useState<"agent" | "server">("agent");
  // A schedule runs with nobody present: only the server can read for it.
  const mode = repeat ? "server" : chosen;
  const [what, setWhat] = useState("");
  const [url, setUrl] = useState("");
  const [tool, setTool] = useState("");
  const [args, setArgs] = useState("{}");
  const [authEnv, setAuthEnv] = useState("");
  const parsedArgs = parseMcpArgs(args);

  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (mode === "agent") onStart({ kind: "mcp", what: what.trim() });
        else if (parsedArgs) onStart({ kind: "mcp_server", url: url.trim(), tool: tool.trim(), args: parsedArgs, ...(authEnv.trim() ? { auth_env: authEnv.trim() } : {}) });
      }}
    >
      <fieldset className="flex flex-wrap gap-4 text-sm" disabled={busy}>
        <legend className="sr-only">Who reads the content</legend>
        <label className="flex items-center gap-2">
          <input type="radio" name="distill-mcp-mode" checked={mode === "agent"} disabled={repeat} onChange={() => setChosen("agent")} /> My agent reads it
        </label>
        <label className="flex items-center gap-2">
          <input type="radio" name="distill-mcp-mode" checked={mode === "server"} onChange={() => setChosen("server")} /> This server reads it
        </label>
      </fieldset>
      {repeat && <p className="text-xs text-muted-foreground">A schedule runs with nobody present, so this server reads the MCP server.</p>}

      {mode === "agent" ? (
        <div className="space-y-1.5">
          <Label htmlFor="distill-mcp-what">What to distill</Label>
          <Textarea
            id="distill-mcp-what"
            value={what}
            onChange={(e) => setWhat(e.target.value)}
            placeholder={'The Notion page "Product roadmap", the #support channel in Slack, or the folder ~/notes'}
            maxLength={500}
            rows={2}
            disabled={busy}
          />
          <p className="text-xs text-muted-foreground">
            Your own agent (Claude, Cursor or another MCP client) reads this with its MCP servers and writes the documents into the nest as drafts for review. You get a prompt to give to the agent. The agent must also be connected to ContextNest.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-[2fr_1fr]">
            <div className="space-y-1.5">
              <Label htmlFor="distill-mcp-url">MCP server URL</Label>
              <Input id="distill-mcp-url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://mcp.example.com/mcp" inputMode="url" autoComplete="off" disabled={busy} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="distill-mcp-tool">Tool</Label>
              <Input id="distill-mcp-tool" value={tool} onChange={(e) => setTool(e.target.value)} placeholder="search" autoComplete="off" disabled={busy} />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="distill-mcp-args">Arguments (JSON)</Label>
            <Textarea id="distill-mcp-args" value={args} onChange={(e) => setArgs(e.target.value)} rows={3} className="font-mono text-xs" disabled={busy} aria-invalid={!parsedArgs} />
            {!parsedArgs && <p className="text-xs text-destructive">Write a JSON object, for example {'{"query": "meeting notes"}'}.</p>}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="distill-mcp-env">Token (optional)</Label>
            <Input id="distill-mcp-env" value={authEnv} onChange={(e) => setAuthEnv(e.target.value.toUpperCase())} placeholder="MCP_NOTION_TOKEN" autoComplete="off" disabled={busy} />
            <p className="text-xs text-muted-foreground">
              The name of a nest environment value that holds the bearer token for the MCP server. Only a nest owner or admin can use a token. The server must be a public https address with Streamable HTTP. A local MCP server cannot be used here.
            </p>
          </div>
        </div>
      )}

      <Button type="submit" disabled={!nestId || busy || (mode === "agent" ? !what.trim() : !url.trim() || !tool.trim() || !parsedArgs)}>
        {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden />}
        {submitLabel ?? (mode === "agent" ? "Get the agent prompt" : "Distill")}
      </Button>
    </form>
  );
}
