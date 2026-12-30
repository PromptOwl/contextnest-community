/**
 * The message box (PO-1200, AC-C3-06), Slack's shape: one bordered box with
 * the markdown toolbar on its top edge, the text, and a send button at the
 * bottom right. The same `MentionTextarea` as document comments in its chat
 * mode: Enter sends, Shift+Enter adds a line, `@` opens the picker (people,
 * then agents), arrow keys move inside the picker only. On a touch device
 * Enter adds a line and the button sends. The paperclip uploads files as they
 * are picked and lists them under the box until the message is sent
 * (PO-2017); a refused file says why and leaves the text alone. When the reader may not post, the server's one-line reason stands in
 * the box's place.
 */
import { useRef, useState } from "react";
import { ArrowUp, Loader2, Lock, Paperclip, X } from "lucide-react";
import { cn } from "@/lib/utils";
import type { AgentHandle, ChannelSummary, ChatAttachment } from "../../lib/api";
import { COARSE_POINTER } from "../../lib/composer-keys";
import { formatBytes } from "../../lib/pull-replay";
import { useMediaQuery } from "../../lib/use-media-query";
import type { MentionMember } from "../MarkdownEditor/picker-match";
import { MentionTextarea } from "../MentionTextarea";

/** The picker's last rows in a channel: everyone at once (C1, PO-1196).
 *  `@here` reaches the same people as `@channel` until presence lands (C2). */
export const MENTION_EXTRAS = [
  { name: "channel", detail: "Everyone on this nest" },
  { name: "here", detail: "Everyone, for now" },
];

/** What the server takes on a message, and how many (src/chat/attachments.ts). */
const ATTACH_ACCEPT = ".png,.jpg,.jpeg,.gif,.webp,.mp4,.webm,.pdf";
const ATTACH_MAX = 10;

/** A picked file: `sent` once the server holds it, uploading until then. */
interface PickedFile {
  key: number;
  name: string;
  size: number;
  sent?: ChatAttachment;
}

/** Why the reader can't post here (archived channel, archived nest, not a member). */
export function PostRefusal({ channel, className }: { channel: Pick<ChannelSummary, "post_refusal">; className?: string }) {
  return (
    <p className={cn("flex items-start gap-2 rounded-lg border border-dashed px-3 py-2.5 text-sm text-muted-foreground", className)} data-testid="chat-post-refusal">
      <Lock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
      <span>{channel.post_refusal || "You can read this channel but not post in it."}</span>
    </p>
  );
}

export function ChatComposer({
  value,
  onChange,
  onSend,
  onUpload,
  people,
  agents,
  extras,
  placeholder,
  ariaLabel,
  autoFocus,
  compact,
  status,
  className,
  onRegisterAgent,
}: {
  value: string;
  onChange: (next: string) => void;
  /** Resolves when the message is posted; a rejection puts the text back. */
  onSend: (body: string, attachments: string[]) => Promise<void>;
  /** Stores a picked file, or rejects with why not. Absent: no paperclip. */
  onUpload?: (file: File) => Promise<ChatAttachment>;
  people: MentionMember[];
  agents: AgentHandle[];
  /** `@channel` and `@here` (C1), offered last in the picker. */
  extras?: Array<{ name: string; detail: string }>;
  placeholder: string;
  ariaLabel: string;
  autoFocus?: boolean;
  /** The thread's reply box and the slide-over: one line to start with. */
  compact?: boolean;
  /** A live line ("Walt is typing…") in the hint's place while there is one. */
  status?: string | null;
  className?: string;
  /** An owner or admin: the empty @-list offers to register an agent (PO-1557). */
  onRegisterAgent?: (typed: string) => void;
}) {
  const [sending, setSending] = useState(false);
  const [files, setFiles] = useState<PickedFile[]>([]);
  const [refused, setRefused] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const nextKey = useRef(0);
  const uploading = files.some((f) => !f.sent);
  const ready = !sending && !uploading && (!!value.trim() || files.length > 0);
  const touch = useMediaQuery(COARSE_POINTER);
  const latest = useRef(value);
  latest.current = value;
  const drop = (key: number) => setFiles((list) => list.filter((f) => f.key !== key));
  const attach = async (picked: File[]) => {
    setRefused(null);
    const room = ATTACH_MAX - files.length;
    if (picked.length > room) setRefused(`A message takes at most ${ATTACH_MAX} files.`);
    await Promise.all(
      picked.slice(0, room).map(async (file) => {
        const key = nextKey.current++;
        setFiles((list) => [...list, { key, name: file.name, size: file.size }]);
        try {
          const sent = await onUpload!(file);
          setFiles((list) => list.map((f) => (f.key === key ? { ...f, sent } : f)));
        } catch (e) {
          drop(key);
          setRefused(`${file.name}: ${(e as Error)?.message || "the upload failed"}`);
        }
      }),
    );
  };
  const send = async () => {
    const body = value.trim();
    if (!ready) return;
    const sentFiles = files;
    setSending(true);
    setRefused(null);
    setFiles([]);
    // The box empties at once and stays usable, as in any chat.
    onChange("");
    try {
      await onSend(body, sentFiles.map((f) => f.sent!.id));
    } catch {
      // The caller reports the failure; the text and files go back in the
      // box, ahead of anything added meanwhile.
      onChange(latest.current ? `${body}\n${latest.current}` : body);
      setFiles((list) => [...sentFiles, ...list]);
    } finally {
      setSending(false);
    }
  };
  return (
    <div className={cn("group/composer", className)} data-testid="chat-composer">
      <div className="relative rounded-lg border border-input bg-background shadow-sm transition-colors focus-within:border-ring [&_[role=toolbar]]:mb-0 [&_[role=toolbar]]:border-b [&_[role=toolbar]]:border-border/70 [&_[role=toolbar]]:px-1.5 [&_[role=toolbar]]:py-0.5">
        <MentionTextarea
          formatting
          members={people}
          agents={agents}
          extras={extras}
          onRegisterAgent={onRegisterAgent}
          directory
          value={value}
          onValueChange={onChange}
          placeholder={placeholder}
          aria-label={ariaLabel}
          rows={compact ? 1 : 2}
          autoFocus={autoFocus}
          onEnterSend={() => void send()}
          className="block w-full resize-none border-0 bg-transparent px-3 py-2 pr-20 text-sm leading-5 outline-none placeholder:text-muted-foreground focus:ring-0"
          style={{ minHeight: compact ? 36 : 56, maxHeight: 240, fieldSizing: "content" } as React.CSSProperties}
        />
        {onUpload && (
          <>
            <input
              ref={fileInput}
              type="file"
              multiple
              hidden
              accept={ATTACH_ACCEPT}
              data-testid="chat-attach-input"
              onChange={(e) => {
                const picked = [...(e.target.files ?? [])];
                // So the same file can be picked again after a refusal.
                e.target.value = "";
                if (picked.length) void attach(picked);
              }}
            />
            <button
              type="button"
              onClick={() => fileInput.current?.click()}
              aria-label="Attach a file"
              title="Attach an image, a video or a PDF"
              data-testid="chat-attach"
              className="absolute bottom-1.5 right-10 flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            >
              <Paperclip className="h-3.5 w-3.5" aria-hidden />
            </button>
          </>
        )}
        <button
          type="button"
          onClick={() => void send()}
          disabled={!ready}
          aria-label="Send"
          title={touch ? "Send" : "Send (Enter)"}
          data-testid="chat-send"
          className="absolute bottom-1.5 right-1.5 flex h-7 w-7 items-center justify-center rounded-md bg-primary text-primary-foreground transition-colors hover:bg-primary/90 disabled:bg-muted disabled:text-muted-foreground"
        >
          {sending ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <ArrowUp className="h-3.5 w-3.5" aria-hidden />}
        </button>
      </div>
      {files.length > 0 && (
        <ul className="mt-1.5 flex flex-wrap gap-1.5" aria-label="Attached files">
          {files.map((f) => (
            <li key={f.key} className="flex max-w-full items-center gap-1.5 rounded-md border bg-background py-0.5 pl-2 pr-0.5 text-xs" data-testid="chat-attach-chip">
              {!f.sent && <Loader2 className="h-3 w-3 shrink-0 animate-spin" aria-label="Uploading" />}
              <span className="max-w-48 truncate" title={f.name}>
                {f.name}
              </span>
              <span className="shrink-0 text-muted-foreground">{formatBytes(f.size)}</span>
              <button
                type="button"
                onClick={() => drop(f.key)}
                aria-label={`Remove ${f.name}`}
                title="Remove"
                data-testid="chat-attach-remove"
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              >
                <X className="h-3 w-3" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      )}
      {refused && (
        <p className="mt-1.5 px-1 text-xs text-destructive [overflow-wrap:anywhere]" role="alert" data-testid="chat-attach-error">
          {refused}
        </p>
      )}
      {status ? (
        <p className="mt-1.5 truncate px-1 text-xs text-muted-foreground" role="status" aria-live="polite" data-testid="chat-typing">
          {status}
        </p>
      ) : !compact && (
        <p className="mt-1.5 px-1 text-xs text-muted-foreground" data-testid="composer-hint">
          {touch ? (
            <>Enter adds a line. Tap the arrow to send.</>
          ) : (
            <>
              <kbd className="font-sans font-medium">Enter</kbd> to send, <kbd className="font-sans font-medium">Ctrl+Enter</kbd> or <kbd className="font-sans font-medium">Shift+Enter</kbd> for a new line. Type @ to
              mention a person or an agent.
            </>
          )}
        </p>
      )}
    </div>
  );
}
