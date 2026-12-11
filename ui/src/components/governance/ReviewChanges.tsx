/**
 * What a pending version changes, for the reviewer (PO-1678): the properties
 * that changed, then the body as a folded line diff against the published
 * version. The full draft is the pane's next tab.
 */
import type { ReactNode } from "react";
import { DiffViewer } from "./DiffViewer";
import { sameText, unifiedDiff } from "./diff-util";
import { propertyChanges, type ReviewProperties } from "../../lib/review-pane";

type Side = { body: string; properties?: ReviewProperties | null };

/** Lines of context kept around each change. */
const CONTEXT = 3;

export function ReviewChanges({
  before,
  after,
  baselineVersion,
  pendingVersion,
  docKey,
  onOpenFull,
  children,
}: {
  before: Side;
  after: Side;
  baselineVersion: number;
  pendingVersion: number;
  /** The document under review. Folds the reader opened belong to it: the
   *  next document starts folded. */
  docKey?: string;
  /** Opens the full draft, offered when the change is too large to diff. */
  onOpenFull?: () => void;
  /** Extra summaries shown above the text diff (a table's row changes). */
  children?: ReactNode;
}) {
  const comparable = before.properties != null && after.properties != null;
  const props = comparable ? propertyChanges(before.properties!, after.properties!) : [];
  const bodyChanged = !sameText(before.body, after.body);
  return (
    <div data-testid="review-changes">
      <p className="border-b px-4 py-2 text-xs text-muted-foreground">
        Changes in v{pendingVersion}. Compared with published v{baselineVersion}.
      </p>
      {props.length > 0 && (
        <div className="border-b px-4 py-3" data-testid="review-changes-properties">
          <p className="mb-1.5 text-xs font-medium text-muted-foreground">Properties changed</p>
          <dl className="space-y-1 text-sm">
            {props.map((c) => (
              <div key={c.key} className="flex flex-wrap gap-x-2">
                <dt className="font-medium">{c.label}</dt>
                {"added" in c ? (
                  <dd className="flex flex-wrap gap-1">
                    {c.added.map((t) => (
                      <span key={`+${t}`} className="rounded bg-green-100 px-1.5 text-xs text-green-800 dark:bg-green-950/50 dark:text-green-300">
                        + {t}
                      </span>
                    ))}
                    {c.removed.map((t) => (
                      <span key={`-${t}`} className="rounded bg-red-100 px-1.5 text-xs text-red-800 line-through dark:bg-red-950/50 dark:text-red-300">
                        {t}
                      </span>
                    ))}
                  </dd>
                ) : (
                  <dd className="min-w-0 break-words">
                    {c.before && <span className="text-red-700 line-through dark:text-red-300">{c.before}</span>}
                    {c.before && c.after && <span className="text-muted-foreground"> to </span>}
                    {c.after ? <span className="text-green-700 dark:text-green-300">{c.after}</span> : <span className="text-muted-foreground"> (cleared)</span>}
                  </dd>
                )}
              </div>
            ))}
          </dl>
        </div>
      )}
      {!comparable && (
        // Never let "could not read the properties" pass for "no change".
        <p className="border-b px-4 py-2 text-xs text-muted-foreground" data-testid="review-changes-properties-unknown">
          The properties (title, tags, fields) of one of these versions could not be read, so only the text is compared.
        </p>
      )}
      {children}
      {bodyChanged ? (
        <DiffViewer
          key={docKey}
          patch={unifiedDiff(before.body ?? "", after.body ?? "")}
          fold={CONTEXT}
          onOpenFull={onOpenFull}
          className="max-h-none rounded-none border-0"
        />
      ) : (
        <p className="px-4 py-3 text-sm text-muted-foreground" data-testid="review-changes-same-text">
          The text is unchanged{props.length ? ". Only the properties above changed." : "."}
        </p>
      )}
    </div>
  );
}
