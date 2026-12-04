/** The MCP tab of the Distill page: content that the person's own agent reads with its MCP servers. */
import { useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { SourcePanelProps } from "../../lib/distill-sources";

export function McpSourcePanel({ nestId, busy, onStart }: SourcePanelProps) {
  const [what, setWhat] = useState("");
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        onStart({ kind: "mcp", what: what.trim() });
      }}
    >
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
      <Button type="submit" disabled={!nestId || !what.trim() || busy}>
        {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden />}
        Get the agent prompt
      </Button>
    </form>
  );
}
