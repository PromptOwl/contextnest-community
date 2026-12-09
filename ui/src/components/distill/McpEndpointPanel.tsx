/**
 * The MCP tab of the Distill page. It has no form: the person connects their
 * own agent (Claude Code, Cursor or another MCP client) to the server MCP
 * endpoint and asks the agent to distill. The tool `context_distill` starts
 * the same job as this page, so the drafts, the limits and Recent runs are
 * the same.
 */
import { useAuth } from "../../auth/AuthContext";
import { KEY_PLACEHOLDER, serverMcpUrl } from "../../lib/connect";
import type { SourcePanelProps } from "../../lib/distill-sources";
import { CopyButton } from "@/components/ui/copy-button";

function Copyable({ label, text }: { label: string; text: string }) {
  return (
    <div className="flex items-center gap-2">
      <code className="min-w-0 flex-1 truncate rounded bg-muted px-2 py-1 text-xs" title={text}>
        {text}
      </code>
      <CopyButton text={text} variant="outline" className="h-7 shrink-0 px-2" label={label} />
    </div>
  );
}

export function McpEndpointPanel({ nestName }: SourcePanelProps) {
  const { mcpOauthEnabled } = useAuth();
  const url = serverMcpUrl(window.location.origin);
  const command = `claude mcp add --transport http contextnest ${url}${mcpOauthEnabled ? "" : ` --header "Authorization: Bearer ${KEY_PLACEHOLDER}"`}`;
  const nest = nestName ? `the nest "${nestName}"` : "my nest";
  const asks = [
    `Distill https://github.com/owner/repo into ${nest}.`,
    `Distill https://docs.example.com into ${nest}.`,
    `Distill the Google Drive folder https://drive.google.com/drive/folders/<id> into ${nest}.`,
  ];

  return (
    <div className="space-y-4 text-sm" data-testid="distill-mcp-endpoint">
      <p className="text-muted-foreground">
        Distill from your own agent. Connect the agent to this MCP endpoint, then ask it to distill a site, a GitHub repository or a Google Drive link. The server runs the same distill as this page: the drafts go into the nest for review, and the run shows in Recent runs.
      </p>
      <ol className="list-decimal space-y-3 pl-5">
        <li className="space-y-1.5">
          <p>Copy the MCP endpoint.</p>
          <Copyable label="Copy MCP endpoint" text={url} />
        </li>
        <li className="space-y-1.5">
          <p>Add it to Claude Code. In another MCP client, add a remote server (Streamable HTTP) at the same address.</p>
          <Copyable label="Copy command" text={command} />
          <p className="text-xs text-muted-foreground">
            {mcpOauthEnabled ? "Then run /mcp in Claude Code and sign in as yourself. Or send the header Authorization: Bearer with your API key. " : ""}
            Use a personal API key that can write and is not limited to one nest. Create one on the{" "}
            <a className="underline underline-offset-2" href="/api-keys">
              API keys
            </a>{" "}
            page. A key for one nest cannot distill.
          </p>
        </li>
        <li className="space-y-1.5">
          <p>Ask your agent to distill, for example:</p>
          <ul className="space-y-1.5">
            {asks.map((a) => (
              <li key={a}>
                <Copyable label="Copy" text={a} />
              </li>
            ))}
          </ul>
        </li>
      </ol>
      <p className="text-xs text-muted-foreground">
        A private GitHub repository or a Google Drive link needs a connection first: connect it once on the GitHub or Google Drive tab. Your agent can ask for the progress of a run with <code>context_onboarding</code> and the job id.
      </p>
    </div>
  );
}
