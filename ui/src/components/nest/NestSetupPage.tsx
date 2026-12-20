/**
 * One Setup page per nest (PO-1635, One nest shape story 3; mock frame 5):
 * how the nest works, top to bottom, in the order you need it — the template
 * it started from, what fills it, the agents that keep it current, who can
 * read it and how changes are reviewed, and where it opens.
 *
 * This file is the page's layout and its own small parts (template line,
 * source cards, the access summary). The panels moved here from elsewhere —
 * Workflows → Agents (MetacognitionPanel), Collaborators and stewards,
 * Instructions (under Agents: it is what agents read), the Where it opens
 * picker, Settings and the activity log — come in as slots from NestView,
 * unchanged, with their own endpoints.
 *
 * Access (the epic's table): an owner or admin gets all five sections; an
 * editor gets Sources, Agents and a read-only Who can read it. The server
 * decides both: the sections drawn are the ones GET /setup answered with, and
 * a refused or failed read is said in words, never an endless spinner. A
 * read-only member never reaches this page (the nest read says no Setup, so
 * NestView shows no entry; GET /setup is 403).
 */
import { useEffect, useState, type ReactNode } from "react";
import { Check, ChevronDown, ChevronRight, Github, Globe, Loader2, Plus, Slack } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import type { NestSetupView } from "../../lib/api";
import { SETUP_SECTION_TITLES, type SetupPart, type SetupSection } from "../../lib/nest-tabs";

interface Props {
  nestName: string;
  /** GET /nests/:id/setup; undefined while it loads, or when it failed. */
  setup: NestSetupView | undefined;
  /** Why the read failed, in the server's words (a 403 says who Setup is for). */
  error?: string | null;
  /** Read it again; absent when asking again cannot help (the server refused). */
  onRetry?: () => void;
  /** The part a link opened Setup on (?tab=collaborators, instructions, settings, activity). */
  openPart?: SetupPart;
  onDone: () => void;
  /** Start a distill of a site or repo (Add a source, Distill again). */
  onDistill: (url: string) => Promise<void> | void;
  /** Where Connect Slack goes, when this person may connect Slack for the nest. */
  slackConnectHref?: string | null;
  /** Agents that keep it current: Workflows → Agents, moved here. */
  agents: ReactNode;
  /** Collaborators and stewards. */
  people: ReactNode;
  /** Instructions for agents (the nest's CONTEXT.md). */
  instructions: ReactNode;
  /** Opens the review settings dialog (owner/admin). */
  onEditReview?: () => void;
  /** The Where it opens picker. */
  opensOn: ReactNode;
  /** "Email the nest", under Who can read it (Email a nest). */
  email?: ReactNode;
  /** Settings (team chat, fields, danger zone) and the activity log. */
  more: ReactNode;
  /** What `more` holds for this viewer, named after "More settings:"
   *  (moreSettingsParts). Empty: the label names nothing. */
  moreParts?: string[];
}

const VISIBILITY: Record<string, string> = { private: "Private", org: "Organization", public: "Public" };

/** A distill's address as people say it: a site by its host, a GitHub repo by owner/name. */
export function distillLabel(url: string): { kind: "site" | "repo"; name: string } {
  try {
    const u = new URL(url);
    if (u.hostname === "github.com" || u.hostname === "www.github.com") {
      const [owner, repo] = u.pathname.split("/").filter(Boolean);
      if (owner && repo) return { kind: "repo", name: `${owner}/${repo}` };
    }
    return { kind: "site", name: u.hostname + (u.pathname !== "/" ? u.pathname.replace(/\/$/, "") : "") };
  } catch {
    return { kind: "site", name: url };
  }
}

const shortDate = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
};

function Step({
  id,
  n,
  done,
  title,
  lead,
  readOnly,
  last,
  children,
}: {
  id: SetupSection;
  n: number;
  done?: boolean;
  title: string;
  lead?: ReactNode;
  readOnly?: boolean;
  last?: boolean;
  children?: ReactNode;
}) {
  return (
    <section
      id={`setup-${id}`}
      aria-labelledby={`setup-${id}-title`}
      data-testid={`nest-setup-section-${id}`}
      data-read-only={readOnly ? "true" : undefined}
      className={cn("flex scroll-mt-24 gap-3.5 py-4 sm:py-5", !last && "border-b")}
    >
      <span
        aria-hidden
        data-testid="nest-setup-num"
        className={cn(
          "flex h-[26px] w-[26px] flex-none items-center justify-center rounded-full text-[13px] font-bold text-primary-foreground",
          done ? "bg-emerald-600" : "bg-primary",
        )}
      >
        {done ? <Check className="h-3.5 w-3.5" strokeWidth={3} /> : n}
      </span>
      {/* Numbered too (nest-setup-section-3 is Memory for an owner): links and tests name either. */}
      <div className="min-w-0 flex-1" data-testid={`nest-setup-section-${n}`}>
        <h2 id={`setup-${id}-title`} className="mt-0.5 text-[15px] font-semibold leading-snug">
          {title}
        </h2>
        {lead && <div className="mt-0.5 text-sm text-muted-foreground">{lead}</div>}
        {children && <div className="mt-2.5">{children}</div>}
      </div>
    </section>
  );
}

function Pill({ tone, children }: { tone: "on" | "off" | "bad"; children: ReactNode }) {
  return (
    <span
      className={cn(
        "ml-auto shrink-0 rounded-full px-2 text-[11px] font-semibold leading-5",
        tone === "on" && "bg-emerald-50 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300",
        tone === "off" && "bg-muted text-muted-foreground",
        tone === "bad" && "bg-destructive/10 text-destructive",
      )}
    >
      {children}
    </span>
  );
}

function SourceCard({ testId, icon, name, pill, lines }: { testId: string; icon: ReactNode; name: string; pill: ReactNode; lines: ReactNode[] }) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5 rounded-lg border p-3" data-testid={testId}>
      <div className="flex items-center gap-2 text-sm font-semibold">
        {icon}
        <span className="min-w-0 truncate">{name}</span>
        {pill}
      </div>
      {lines.map((l, i) => (
        <div key={i} className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
          {l}
        </div>
      ))}
    </div>
  );
}

function Sources({
  setup,
  onDistill,
  slackConnectHref,
}: {
  setup: NestSetupView;
  onDistill: Props["onDistill"];
  slackConnectHref?: string | null;
}) {
  const [adding, setAdding] = useState(false);
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const slack = setup.sources.slack;
  const conversations = slack?.conversations ?? [];
  const distills = setup.sources.distills;
  const run = async (u: string) => {
    setBusy(u);
    try {
      await onDistill(u);
      setUrl("");
      setAdding(false);
    } finally {
      setBusy(null);
    }
  };
  const cards: ReactNode[] = [];
  if (conversations.length) {
    const live = conversations.some((c) => c.status === "active");
    cards.push(
      <SourceCard
        key="slack"
        testId="nest-setup-source-slack"
        icon={<Slack className="h-4 w-4 shrink-0" aria-hidden />}
        name="Slack"
        pill={<Pill tone={live ? "on" : "off"}>{live ? "Connected" : "Paused"}</Pill>}
        lines={[
          conversations.map((c) => (c.name ? `#${c.name}` : c.kind === "dm" ? "a direct message" : "a conversation")).join(", "),
          "Its listener proposes documents for review",
        ]}
      />,
    );
  }
  for (const d of distills) {
    const label = distillLabel(d.url);
    const running = d.status === "running";
    cards.push(
      <SourceCard
        key={d.url}
        testId="nest-setup-source-distill"
        icon={label.kind === "repo" ? <Github className="h-4 w-4 shrink-0" aria-hidden /> : <Globe className="h-4 w-4 shrink-0" aria-hidden />}
        name={label.kind === "repo" ? "A GitHub repo" : "A website"}
        pill={<Pill tone={d.status === "failed" ? "bad" : running ? "on" : "off"}>{d.status === "failed" ? "Failed" : running ? "Distilling" : "Once"}</Pill>}
        lines={[
          `${label.name} · distilled ${shortDate(d.at)} · ${d.drafts} draft${d.drafts === 1 ? "" : "s"}`,
          <>
            Drafts wait for review ·{" "}
            <button
              type="button"
              className="text-primary underline-offset-2 hover:underline disabled:opacity-50"
              disabled={running || !!busy}
              onClick={() => void run(d.url)}
              data-testid="nest-setup-distill-again"
            >
              {busy === d.url ? "Starting" : "Distill again"}
            </button>
          </>,
        ]}
      />,
    );
  }
  return (
    <div className="space-y-2.5">
      {cards.length > 0 ? (
        <div className="grid gap-2.5 sm:grid-cols-2">{cards}</div>
      ) : (
        <p className="text-sm text-muted-foreground" data-testid="nest-setup-no-sources">
          Nothing fills this nest yet.
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" size="sm" onClick={() => setAdding((v) => !v)} aria-expanded={adding} data-testid="nest-setup-add-source">
          <Plus className="mr-1.5 h-3.5 w-3.5" />
          Add a source
        </Button>
        <span className="text-xs text-muted-foreground">A public site or GitHub repo{slackConnectHref ? ", or Slack" : ""}.</span>
      </div>
      {adding && (
        <div className="space-y-2.5 rounded-lg border p-3" data-testid="nest-setup-add-source-panel">
          <form
            className="flex flex-col gap-2 sm:flex-row"
            onSubmit={(e) => {
              e.preventDefault();
              if (url.trim()) void run(url.trim());
            }}
          >
            <Input
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://example.com or github.com/owner/repo"
              aria-label="Site or repo to distill"
              inputMode="url"
              className="h-9"
            />
            <Button type="submit" size="sm" className="h-9 shrink-0" disabled={!url.trim() || !!busy}>
              {busy && busy === url.trim() ? <Loader2 className="h-4 w-4 animate-spin" /> : "Distill"}
            </Button>
          </form>
          <p className="text-xs text-muted-foreground">The server reads it once and writes documents as drafts. You review them before agents use them.</p>
          {slackConnectHref && (
            <div className="flex items-center gap-2 border-t pt-2.5 text-sm">
              <Slack className="h-4 w-4" aria-hidden />
              <a href={slackConnectHref} className="text-primary underline-offset-2 hover:underline" data-testid="nest-setup-connect-slack">
                Connect Slack
              </a>
              <span className="text-xs text-muted-foreground">Channels you bind fill this nest.</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function Toggle({ open, onClick, testId, children }: { open: boolean; onClick: () => void; testId: string; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick} aria-expanded={open} data-testid={testId} className="inline-flex items-center text-primary underline-offset-2 hover:underline">
      {children}
    </button>
  );
}

export function NestSetupPage(props: Props) {
  const { nestName, setup, error, openPart, onDone, moreParts = [] } = props;
  const [part, setPart] = useState<SetupPart | null>(openPart ?? null);
  useEffect(() => {
    if (openPart) setPart(openPart);
  }, [openPart]);
  const [moreOpen, setMoreOpen] = useState(openPart === "settings" || openPart === "activity");
  useEffect(() => {
    if (openPart === "settings" || openPart === "activity") setMoreOpen(true);
  }, [openPart]);
  const toggle = (p: SetupPart) => setPart((cur) => (cur === p ? null : p));
  const visible: SetupSection[] = setup?.sections ?? [];

  const body = (id: SetupSection, n: number, last: boolean) => {
    const title = SETUP_SECTION_TITLES[id];
    const readOnly = id === "access" && !setup?.access.can_change;
    const common = { id, n, title, readOnly, last } as const;
    if (id === "template") {
      const t = setup?.template;
      const applied = t?.applied ?? [];
      return (
        <Step
          key={id}
          {...common}
          done={applied.length > 0}
          lead={
            !t ? null : applied.length ? (
              <span data-testid="nest-setup-template">
                {applied.map((a) => `${a.name}${a.purpose ? ` · ${a.purpose.replace(/\.$/, "").replace(/^./, (c) => c.toLowerCase())}` : ""}`).join("; ")}.
              </span>
            ) : (
              <span data-testid="nest-setup-template">Started blank.</span>
            )
          }
        />
      );
    }
    if (id === "sources") {
      return (
        <Step key={id} {...common} lead="Everything a source brings in lands as drafts. You review them before agents use them.">
          {setup ? <Sources setup={setup} onDistill={props.onDistill} slackConnectHref={props.slackConnectHref} /> : null}
        </Step>
      );
    }
    if (id === "agents") {
      return (
        <Step
          key={id}
          {...common}
          lead={
            <span className="leading-relaxed">
              What keeps this nest current, and what retires old notes. Nothing publishes or retires without the review you set. ·{" "}
              <Toggle open={part === "instructions"} onClick={() => toggle("instructions")} testId="nest-setup-instructions">
                Instructions for agents
              </Toggle>
            </span>
          }
        >
          <div className="space-y-4">
            {part === "instructions" && <div data-testid="nest-setup-instructions-panel">{props.instructions}</div>}
            {props.agents}
          </div>
        </Step>
      );
    }
    if (id === "access") {
      const a = setup?.access;
      return (
        <Step
          key={id}
          {...common}
          lead={
            <span className="leading-relaxed">
              {a && (
                <span data-testid="nest-setup-access-summary">
                  {VISIBILITY[a.visibility] ?? a.visibility} · {a.people} {a.people === 1 ? "person" : "people"} ·{" "}
                  {a.review_on ? "drafts need a reviewer" : "changes publish without review"}
                </span>
              )}{" "}
              ·{" "}
              <Toggle open={part === "collaborators"} onClick={() => toggle("collaborators")} testId="nest-setup-manage-people">
                {readOnly ? "See people" : "Manage people"}
              </Toggle>{" "}
              {!readOnly && props.onEditReview && (
                <>
                  {" "}
                  ·{" "}
                  <button type="button" onClick={props.onEditReview} data-testid="nest-setup-review-settings" className="text-primary underline-offset-2 hover:underline">
                    Review settings
                  </button>
                </>
              )}
            </span>
          }
        >
          {(readOnly || part === "collaborators" || props.email) && (
            <div className="space-y-4">
              {readOnly && <p className="text-xs text-muted-foreground">Only an owner or admin changes who can read it and how changes are reviewed.</p>}
              {part === "collaborators" && <div data-testid="nest-setup-people">{props.people}</div>}
              {props.email}
            </div>
          )}
        </Step>
      );
    }
    return (
      <Step key={id} {...common} lead={`What people see first when they open ${nestName}.`}>
        {props.opensOn}
      </Step>
    );
  };

  return (
    <div className="mx-auto w-full max-w-[1004px]" data-testid="nest-setup-page">
      <div className="flex items-center justify-between gap-3 border-b pb-3">
        <h1 className="text-lg font-semibold">Setup</h1>
        <Button variant="outline" size="sm" onClick={onDone} data-testid="nest-setup-done">
          Done
        </Button>
      </div>
      {!setup && error && (
        <div className="py-12 text-center" role="alert" data-testid="nest-setup-error">
          <p className="text-sm text-muted-foreground">{error}</p>
          {props.onRetry && (
            <Button variant="outline" size="sm" className="mt-3" onClick={props.onRetry} data-testid="nest-setup-retry">
              Try again
            </Button>
          )}
        </div>
      )}
      {!setup && !error && (
        <div className="py-12 text-center text-muted-foreground" role="status">
          <Loader2 className="inline h-4 w-4 animate-spin" aria-label="Loading Setup" />
        </div>
      )}
      {setup && <div className="sm:px-2">{visible.map((id, i) => body(id, i + 1, i === visible.length - 1))}</div>}
      {setup && (
      <div className="border-t py-4">
        <button
          type="button"
          className="inline-flex items-center gap-1 text-sm font-medium text-muted-foreground hover:text-foreground"
          onClick={() => setMoreOpen((v) => !v)}
          aria-expanded={moreOpen}
          data-testid="nest-setup-more"
          id="setup-more"
        >
          {moreOpen ? <ChevronDown className="h-4 w-4 shrink-0" /> : <ChevronRight className="h-4 w-4 shrink-0" />}
          <span className="text-left">
            More settings
            {moreParts.length > 0 && <span className="font-normal">: {moreParts.join(", ")}</span>}
          </span>
        </button>
        {moreOpen && <div className="mt-4">{props.more}</div>}
      </div>
      )}
    </div>
  );
}
