import { useEffect, useState } from "react";
import { MessageSquare, Send } from "lucide-react";
import * as api from "@/lib/api";
import { relTime } from "@/lib/dates";
import { signInAddress } from "@/lib/sign-in-return";

/**
 * Public Docs Reader Mode discussion section (CU-wdqcq01xc2).
 *
 * Renders below the article body inside ReaderView when the nest has
 * `public_comments` enabled ('moderated'). When disabled ('off'),
 * renders nothing so Reader Mode stays uncluttered.
 *
 * Deliberately excludes any `@mention` picker: public readers cannot see the
 * nest roster (`GET /nests/:nestId/mentionable` stays closed to them).
 */
export interface ReaderDiscussionProps {
  nestId: string;
  nodeId: string;
  isSignedIn?: boolean;
  /** A manager previewing: show what visitors see, and no composer. */
  preview?: boolean;
}

/** The threads a visitor is served: readers' own, approved text only. */
const visitorThreads = (threads: api.AnnotationThread[]) =>
  threads
    .filter((t) => t.origin === "public_reader" && t.moderationStatus === "approved")
    .map((t) => ({ ...t, comments: t.comments.filter((c) => c.moderationStatus === "approved") }));

export function ReaderDiscussion({ nestId, nodeId, isSignedIn, preview }: ReaderDiscussionProps) {
  const [threads, setThreads] = useState<api.AnnotationThread[]>([]);
  const [mode, setMode] = useState<api.PublicCommentsMode>("off");
  const [loaded, setLoaded] = useState(false);
  const [draft, setDraft] = useState("");
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [replyingTo, setReplyingTo] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = async (current: () => boolean) => {
    try {
      const res = await api.listAnnotations(nestId, nodeId);
      if (!current()) return;
      setThreads(preview ? visitorThreads(res.threads ?? []) : res.threads ?? []);
      setMode(res.public_comments ?? "off");
    } catch {
      if (!current()) return;
      setMode("off");
      setThreads([]);
    }
    setLoaded(true);
  };

  useEffect(() => {
    setLoaded(false);
    setError(null);
    setNotice(null);
    // A slow answer for the page just left must not show on this one.
    let live = true;
    void load(() => live);
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nestId, nodeId, preview]);

  if (!loaded || mode === "off") return null;

  const submitNew = async (e: React.FormEvent) => {
    e.preventDefault();
    const body = draft.trim();
    if (!body || submitting) return;
    setSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api.createAnnotation(nestId, nodeId, { body });
      if (res.thread) setThreads((prev) => [...prev, res.thread]);
      setDraft("");
      if (res.thread?.moderationStatus === "pending") {
        setNotice("Your comment was submitted for steward review.");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not post comment.");
    } finally {
      setSubmitting(false);
    }
  };

  const submitReply = async (e: React.FormEvent, threadId: string) => {
    e.preventDefault();
    const body = (replyDrafts[threadId] ?? "").trim();
    if (!body || submitting) return;
    setSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api.replyAnnotation(nestId, nodeId, threadId, body);
      setThreads((prev) => prev.map((t) => (t.id === threadId ? res.thread ?? t : t)));
      setReplyDrafts((prev) => ({ ...prev, [threadId]: "" }));
      setReplyingTo(null);
      const last = res.thread?.comments[res.thread.comments.length - 1];
      if (last?.moderationStatus === "pending") {
        setNotice("Your reply was submitted for steward review.");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not post reply.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section
      id="reader-discussion"
      aria-label="Discussion"
      className="mt-12 border-t pt-8"
    >
      <div className="mb-4 flex items-center justify-between gap-3">
        <h2 className="flex items-center gap-2 text-base font-semibold text-foreground">
          <MessageSquare className="h-4 w-4 text-muted-foreground" />
          Discussion
          {threads.length > 0 && (
            <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">
              {threads.length}
            </span>
          )}
        </h2>
        <span className="text-xs text-muted-foreground">Moderated by stewards</span>
      </div>

      {threads.length === 0 ? (
        <p className="mb-4 text-sm text-muted-foreground">
          No comments yet.
        </p>
      ) : (
        <ul className="mb-6 space-y-4">
          {threads.map((thread) => (
            <li
              key={thread.id}
              className="rounded-lg border bg-card/50 p-4 text-sm"
            >
              <div className="space-y-3">
                {thread.comments.map((comment, idx) => (
                  <div
                    key={comment.id}
                    className={idx > 0 ? "border-t pt-3 pl-3" : undefined}
                  >
                    <div className="mb-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                      <span className="font-medium text-foreground">
                        {comment.author}
                      </span>
                      <span>{relTime(comment.createdAt)}</span>
                      {comment.moderationStatus === "pending" && (
                        <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-800 dark:bg-amber-900/40 dark:text-amber-300">
                          Awaiting steward review
                        </span>
                      )}
                    </div>
                    <p className="whitespace-pre-wrap leading-6 text-foreground/90">
                      {comment.body}
                    </p>
                  </div>
                ))}
              </div>

              {isSignedIn && !preview && (
                <div className="mt-3 pt-2">
                  {replyingTo === thread.id ? (
                    <form
                      onSubmit={(e) => void submitReply(e, thread.id)}
                      className="flex flex-col gap-2"
                    >
                      <textarea
                        value={replyDrafts[thread.id] ?? ""}
                        onChange={(e) =>
                          setReplyDrafts((prev) => ({
                            ...prev,
                            [thread.id]: e.target.value,
                          }))
                        }
                        rows={2}
                        maxLength={4000}
                        placeholder="Write a reply…"
                        className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                      />
                      <div className="flex items-center gap-2">
                        <button
                          type="submit"
                          disabled={submitting || !(replyDrafts[thread.id] ?? "").trim()}
                          className="inline-flex items-center gap-1.5 rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
                        >
                          <Send className="h-3 w-3" />
                          Reply
                        </button>
                        <button
                          type="button"
                          onClick={() => setReplyingTo(null)}
                          className="rounded-md px-2.5 py-1.5 text-xs text-muted-foreground hover:text-foreground"
                        >
                          Cancel
                        </button>
                      </div>
                    </form>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setReplyingTo(thread.id)}
                      className="text-xs font-medium text-muted-foreground hover:text-foreground"
                    >
                      Reply
                    </button>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      {error && (
        <p role="alert" className="mb-3 text-sm text-destructive">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="mb-3 text-sm text-emerald-700 dark:text-emerald-300">
          {notice}
        </p>
      )}

      {preview ? null : isSignedIn ? (
        <form onSubmit={(e) => void submitNew(e)} className="space-y-2">
          <label className="sr-only" htmlFor="reader-comment-input">
            Add a comment
          </label>
          <textarea
            id="reader-comment-input"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            rows={3}
            maxLength={4000}
            placeholder="Add a comment…"
            className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
          />
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-muted-foreground">
              {draft.length}/4,000
            </span>
            <button
              type="submit"
              disabled={submitting || !draft.trim()}
              className="inline-flex items-center gap-1.5 rounded-md bg-primary px-3.5 py-1.5 text-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
            >
              <Send className="h-3.5 w-3.5" />
              Post comment
            </button>
          </div>
        </form>
      ) : (
        <div className="rounded-lg border border-dashed px-4 py-3 text-sm text-muted-foreground">
          <a
            href={signInAddress(window.location.pathname + window.location.search)}
            className="font-medium text-primary underline underline-offset-2 hover:text-primary/80"
          >
            Sign in
          </a>{" "}
          to join the discussion.
        </div>
      )}
    </section>
  );
}
