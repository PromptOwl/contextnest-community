/**
 * Templates (PO-1620) — server admins manage the templates a new nest can
 * start from. Built-in ones ship with the server; the rest live in library
 * nests that have review on, so publishing a template is approving its
 * documents in that library's review queue (linked here, never done here).
 * Retiring writes `retired: true` into the manifest as a draft for review;
 * nests already made from a template keep everything.
 *
 * Pure logic lives in lib/templates.ts; this page only lays it out.
 */
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, ExternalLink, LayoutTemplate, Loader2, Plus, Trash2 } from "lucide-react";
import * as api from "../../../lib/api";
import { recipeSummary } from "../../../lib/recipes";
import { canRetire, retireMessage, reviewQueueLink, statusLabel, templateDocLink, type TemplateLibrary, type TemplateRow } from "../../../lib/templates";
import { RECIPES_QUERY_KEY } from "@/components/recipes/RecipePicker";
import { PageTitle } from "@/components/ui/page-title";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, AlertDescription } from "@/components/ui/alert";

const KEY = ["templates-admin"] as const;

export default function TemplatesPage() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: KEY, queryFn: () => api.listTemplateLibraries() });
  const nests = useQuery({ queryKey: ["templates-admin", "nests"], queryFn: () => api.listNests().then((r) => r.nests) });
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  const [pick, setPick] = useState("");
  const refresh = () => {
    qc.invalidateQueries({ queryKey: KEY });
    qc.invalidateQueries({ queryKey: RECIPES_QUERY_KEY });
  };
  const fail = (e: unknown) => setMessage({ text: e instanceof Error ? e.message : String(e), error: true });

  const add = useMutation({
    mutationFn: (id: string) => api.addTemplateLibrary(id),
    onSuccess: () => {
      setPick("");
      setMessage({ text: "Library added. Its approved templates are now on the New nest picker." });
      refresh();
    },
    onError: fail,
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.removeTemplateLibrary(id),
    onSuccess: () => {
      setMessage({ text: "Library removed. Its templates are off the picker; its documents and every nest made from them are untouched." });
      refresh();
    },
    onError: fail,
  });
  const retire = useMutation({
    mutationFn: (v: { lib: string; id: string; retired: boolean }) => api.retireTemplate(v.lib, v.id, v.retired),
    onSuccess: (r) => {
      setMessage({ text: retireMessage(r) });
      refresh();
    },
    onError: fail,
  });

  const libIds = new Set((q.data?.libraries ?? []).map((l) => l.nest_id));
  const candidates = (nests.data ?? []).filter((n: { id: string }) => !libIds.has(n.id));

  return (
    <div className="mx-auto max-w-5xl p-6" data-testid="templates-page">
      <PageTitle
        icon={LayoutTemplate}
        title="Templates"
        description="What a new nest can start from. Built-in templates ship with the server. Your organization's templates live in library nests with review on: approving a template's documents there publishes it."
      />
      {q.isLoading && (
        <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Loading templates
        </p>
      )}
      {q.isError && <p className="text-sm text-destructive">{(q.error as Error).message}</p>}
      {q.data && (
        <div className="space-y-6">
          <Section title="Built-in" description="Shipped with the server. They change when the server is upgraded.">
            <TemplateTable rows={q.data.built_in} />
          </Section>

          <Section title="Your organization" description="Templates in library nests. Add a nest with review on to offer its approved templates on the New nest picker.">
            <div className="mb-4 flex flex-wrap items-center gap-2">
              <label htmlFor="add-library" className="text-sm text-muted-foreground">
                Add a library nest
              </label>
              <select
                id="add-library"
                className="h-9 min-w-[16rem] rounded-md border bg-background px-2 text-sm"
                value={pick}
                onChange={(e) => setPick(e.target.value)}
                data-testid="add-library-select"
              >
                <option value="">Choose a nest</option>
                {candidates.map((n: { id: string; name: string }) => (
                  <option key={n.id} value={n.id}>
                    {n.name}
                  </option>
                ))}
              </select>
              <Button size="sm" disabled={!pick || add.isPending} onClick={() => add.mutate(pick)} data-testid="add-library">
                <Plus className="mr-1 h-4 w-4" aria-hidden /> Add library
              </Button>
            </div>
            {message && (
              <Alert variant={message.error ? "destructive" : "default"} className="mb-4" data-testid="templates-message">
                {message.error && <AlertCircle className="h-4 w-4" />}
                <AlertDescription>{message.text}</AlertDescription>
              </Alert>
            )}
            {q.data.libraries.length === 0 && <p className="text-sm text-muted-foreground">No library nests yet. Save a nest as a template into one, or add one above.</p>}
            <div className="space-y-4">
              {q.data.libraries.map((l) => (
                <LibraryCard
                  key={l.nest_id}
                  lib={l}
                  busy={remove.isPending || retire.isPending}
                  onRemove={() => remove.mutate(l.nest_id)}
                  onRetire={(t, retired) => retire.mutate({ lib: l.nest_id, id: t.id, retired })}
                />
              ))}
            </div>
          </Section>

          <Section title="Marketplace (coming)" description="Templates shared beyond your organization. Not available yet: a template marked scope: marketplace is listed in its library and never offered.">
            <p className="text-sm text-muted-foreground" data-testid="marketplace-coming">
              Nothing to manage here yet.
            </p>
          </Section>
        </div>
      )}
    </div>
  );
}

function Section({ title, description, children }: { title: string; description: string; children: React.ReactNode }) {
  return (
    <section aria-label={title}>
      <h2 className="text-base font-semibold">{title}</h2>
      <p className="mb-3 text-sm text-muted-foreground">{description}</p>
      {children}
    </section>
  );
}

function LibraryCard({ lib, busy, onRemove, onRetire }: { lib: TemplateLibrary; busy: boolean; onRemove: () => void; onRetire: (t: TemplateRow, retired: boolean) => void }) {
  return (
    <Card data-testid={`library-${lib.nest_id}`}>
      <CardHeader className="flex flex-row flex-wrap items-start gap-2 space-y-0 pb-3">
        <div className="min-w-0">
          <CardTitle className="text-sm">
            <a href={`/nest/${lib.nest_id}`} className="hover:underline">
              {lib.name ?? lib.nest_id}
            </a>
          </CardTitle>
          <CardDescription className="text-xs">
            {lib.governed ? "Review on. Approve a template's documents to publish it." : "Review is off, so none of its templates are offered. Turn review on in the nest's settings."}
          </CardDescription>
        </div>
        <div className="ml-auto flex items-center gap-2">
          <Button asChild size="sm" variant="outline">
            <a href={reviewQueueLink(lib.nest_id)}>
              Review queue <ExternalLink className="ml-1 h-3.5 w-3.5" aria-hidden />
            </a>
          </Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={onRemove} aria-label={`Remove ${lib.name ?? lib.nest_id} as a library`}>
            <Trash2 className="h-4 w-4" aria-hidden />
          </Button>
        </div>
      </CardHeader>
      <CardContent>
        {lib.templates.length === 0 ? (
          <p className="text-sm text-muted-foreground">No templates in this library yet.</p>
        ) : (
          <TemplateTable rows={lib.templates} busy={busy} onRetire={onRetire} />
        )}
      </CardContent>
    </Card>
  );
}

function TemplateTable({ rows, busy, onRetire }: { rows: TemplateRow[]; busy?: boolean; onRetire?: (t: TemplateRow, retired: boolean) => void }) {
  return (
    <div className="overflow-x-auto rounded-md border">
      <table className="w-full text-sm">
        <thead className="bg-muted/40 text-left text-xs text-muted-foreground">
          <tr>
            <th className="px-3 py-2 font-medium">Template</th>
            <th className="px-3 py-2 font-medium">Version</th>
            <th className="px-3 py-2 font-medium">Status</th>
            <th className="px-3 py-2 font-medium">What it gives</th>
            {onRetire && <th className="px-3 py-2 font-medium" aria-label="Actions" />}
          </tr>
        </thead>
        <tbody>
          {rows.map((t) => {
            const s = statusLabel(t);
            const doc = templateDocLink(t);
            const gives = t.gets ? recipeSummary({ id: t.id, name: t.title, purpose: "", description: null, version: t.version ?? 0, source: t.source, gets: t.gets }) : [];
            return (
              <tr key={`${t.library_nest_id ?? "bundled"}:${t.id}`} className="border-t align-top" data-testid={`template-${t.id}`}>
                <td className="px-3 py-2">
                  <div className="font-medium">{doc ? <a href={doc} className="hover:underline">{t.title}</a> : t.title}</div>
                  {t.description && <div className="text-xs text-muted-foreground">{t.description}</div>}
                  <div className="text-[11px] text-muted-foreground/80">{t.id}</div>
                </td>
                <td className="px-3 py-2 tabular-nums">{t.version ? `v${t.version}` : "—"}</td>
                <td className="px-3 py-2">
                  <Badge variant={s.tone === "ok" ? "success" : s.tone === "warn" ? "warning" : "neutral"}>{s.text}</Badge>
                  {t.pending_reviews > 0 && <div className="mt-1 text-xs text-muted-foreground">{t.pending_reviews} in review</div>}
                  {t.error && <div className="mt-1 text-xs text-destructive">{t.error}</div>}
                </td>
                <td className="px-3 py-2 text-xs text-muted-foreground">{gives.length ? gives.join(" · ") : "—"}</td>
                {onRetire && (
                  <td className="px-3 py-2 text-right">
                    {canRetire(t) && (
                      <Button size="sm" variant="outline" disabled={busy} onClick={() => onRetire(t, t.status !== "retired")} data-testid={`retire-${t.id}`}>
                        {t.status === "retired" ? "Bring back" : "Retire"}
                      </Button>
                    )}
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
