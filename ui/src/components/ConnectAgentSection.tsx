/**
 * ConnectAgentSection: the top of the Connect modal (Email a nest, PRD §7.1
 * and §12, mock screen 6). With agent sign-in on, it leads with the nest's
 * deep link `/mcp/nests/<id>`: one address, and the person signs in as
 * themselves, with no key. With sign-in off it shows the API-key address.
 *
 * Every word and address comes from src/shared/connect-copy.ts, the same
 * source as the welcome email, so the email's "step by step" link lands on
 * the same instructions it gave.
 */
import type { ReactNode } from "react";
import { CopyButton } from "@/components/ui/copy-button";
import { Button } from "@/components/ui/button";
import { CONNECT_COPY, connectParts, connectSlug } from "../../../src/shared/connect-copy";

interface ConnectAgentSectionProps {
  serverUrl: string;
  nestId: string;
  nestName: string;
  /** Agent sign-in (MCP OAuth) is on. */
  oauth: boolean;
  /** The assistant is on: show the ask line. */
  hootie: boolean;
  /** The assistant's display name (hootieBrand.name). */
  assistantName: string;
  /** Who signs in, for "sign in as …". */
  who: string | null;
  /** Opens the API-key section below. */
  onUseKey: () => void;
}

function CodeRow({ value, label }: { value: string; label: string }) {
  return (
    <div className="flex items-start gap-2 rounded-md border bg-muted/50 px-3 py-2">
      <code className="min-w-0 flex-1 whitespace-pre-wrap break-all font-mono text-xs leading-5 text-foreground">{value}</code>
      <CopyButton text={value} label="Copy" variant="outline" className="h-7 shrink-0 bg-background px-2 text-xs" aria-label={label} toastMessage="Copied" />
    </div>
  );
}

function Row({ title, children, first }: { title: string; children: ReactNode; first?: boolean }) {
  return (
    <div className={first ? "space-y-1.5" : "space-y-1.5 border-t pt-4"}>
      <p className="text-sm font-semibold">{title}</p>
      {children}
    </div>
  );
}

export function ConnectAgentSection({ serverUrl, nestId, nestName, oauth, hootie, assistantName, who, onUseKey }: ConnectAgentSectionProps) {
  const p = connectParts({ base: serverUrl, nestId, slug: connectSlug(nestName), oauth, hootie, openMode: false, name: assistantName });
  const askLine = hootie ? (
    <p className="border-t pt-4 text-sm text-muted-foreground" data-testid="connect-ask-line">
      {CONNECT_COPY.askLead(assistantName)} <code className="rounded border bg-muted px-1 font-mono text-xs">{CONNECT_COPY.askTool}</code> with{" "}
      <code className="rounded border bg-muted px-1 font-mono text-xs">{CONNECT_COPY.askArgs}</code>.
    </p>
  ) : null;

  if (!oauth) {
    return (
      <div className="space-y-4" data-testid="connect-agent-key">
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <p className="text-sm font-semibold">{CONNECT_COPY.keyHeading}</p>
            <Button variant="outline" size="sm" onClick={onUseKey}>
              {CONNECT_COPY.keyFallbackAction}
            </Button>
          </div>
          <p className="text-sm text-muted-foreground">{CONNECT_COPY.keyLead}</p>
          <CodeRow value={p.keyUrl} label="Copy the nest's MCP address" />
          <p className="text-sm text-muted-foreground">
            {CONNECT_COPY.keyHeader} <code className="rounded border bg-muted px-1 font-mono text-xs">{CONNECT_COPY.keyHeaderValue}</code>.
          </p>
        </div>
        {askLine}
      </div>
    );
  }

  return (
    <div className="space-y-4" data-testid="connect-agent-oauth">
      <Row title={CONNECT_COPY.claudeCode} first>
        <CodeRow value={p.claudeCode} label="Copy the Claude Code command" />
        <p className="text-sm text-muted-foreground">{CONNECT_COPY.claudeCodeThen}</p>
      </Row>
      <Row title={CONNECT_COPY.claudeAi}>
        <p className="text-sm text-muted-foreground">{CONNECT_COPY.claudeAiSteps}</p>
        <CodeRow value={p.deepLink} label="Copy the connector address" />
      </Row>
      <Row title={CONNECT_COPY.others}>
        <p className="text-sm text-muted-foreground">{CONNECT_COPY.othersSteps(who || "yourself")}</p>
        <CodeRow value={p.deepLink} label="Copy the MCP address" />
        <p className="text-sm text-muted-foreground">
          {CONNECT_COPY.keyFallback}{" "}
          <button type="button" className="text-primary underline underline-offset-2" onClick={onUseKey}>
            {CONNECT_COPY.keyFallbackAction}
          </button>
        </p>
      </Row>
      {askLine}
    </div>
  );
}
