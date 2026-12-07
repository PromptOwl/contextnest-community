import { ARTIFACT_PREVIEW_SANDBOX, artifactPreviewDocument } from "../../../src/shared/artifact-sandbox";

/**
 * A draft page's HTML, rendered before anyone has hosted it: srcDoc under
 * the hosted artifact's policy (src/shared/artifact-sandbox.ts), which a
 * srcDoc frame gets from its sandbox attribute and from the document
 * itself. Opaque origin (no host cookies or storage), no network, no
 * popups. The artifact editor's live preview and Hootie's confirm card both
 * draw drafts with it.
 */
export function ArtifactPreviewFrame({ html, title, className, testId }: { html: string; title: string; className?: string; testId?: string }) {
  return <iframe srcDoc={artifactPreviewDocument(html)} title={title} sandbox={ARTIFACT_PREVIEW_SANDBOX} className={className} data-testid={testId} />;
}
