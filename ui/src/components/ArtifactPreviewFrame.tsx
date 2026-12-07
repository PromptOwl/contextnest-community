/**
 * A draft page's HTML, rendered before anyone has hosted it: srcDoc in the
 * same opaque-origin sandbox the hosted ArtifactViewer uses (no
 * allow-same-origin, so no host cookies or storage). The artifact editor's
 * live preview and Hootie's confirm card both draw drafts with it.
 */
export function ArtifactPreviewFrame({ html, title, className, testId }: { html: string; title: string; className?: string; testId?: string }) {
  return <iframe srcDoc={html} title={title} sandbox="allow-scripts allow-popups allow-modals" className={className} data-testid={testId} />;
}
