/**
 * The files under a message (PO-2017): a picture, a video's first frame, or a
 * PDF by name. A click opens the file in a preview over the chat, never in
 * another tab. The server answers a file's address only for the people in the
 * conversation.
 */
import { useRef, useState } from "react";
import { Download, FileText, Play, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { chatAttachmentUrl, type ChatAttachment } from "../../lib/api";
import { formatBytes } from "../../lib/pull-replay";

const isImage = (f: ChatAttachment) => f.type.startsWith("image/");
const isVideo = (f: ChatAttachment) => f.type.startsWith("video/");

export function MessageAttachments({ nestId, files }: { nestId: string; files: ChatAttachment[] }) {
  const [open, setOpen] = useState<ChatAttachment | null>(null);
  return (
    <div className="mt-1 flex flex-wrap items-start gap-2" data-testid="message-attachments">
      {files.map((f) => {
        const url = chatAttachmentUrl(nestId, f.id);
        return (
          <div key={f.id} className="max-w-full" data-testid="message-attachment">
            <button
              type="button"
              onClick={() => setOpen(f)}
              aria-label={`Preview ${f.name}`}
              title={f.name}
              className="relative block max-w-full overflow-hidden rounded-md border bg-background text-left hover:bg-muted focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            >
              {isImage(f) ? (
                <img src={url} alt={f.name} className="max-h-72 min-h-8 min-w-8 max-w-full object-contain sm:max-w-md" />
              ) : isVideo(f) ? (
                <>
                  <video src={url} preload="metadata" muted playsInline className="max-h-72 min-h-16 min-w-24 max-w-full sm:max-w-md" />
                  <span className="absolute inset-0 flex items-center justify-center">
                    <span className="flex h-10 w-10 items-center justify-center rounded-full bg-black/60 text-white">
                      <Play className="h-5 w-5" aria-hidden />
                    </span>
                  </span>
                </>
              ) : (
                <span className="flex items-center gap-2 px-2.5 py-1.5 text-sm">
                  <FileText className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="truncate font-medium">{f.name}</span>
                  <span className="shrink-0 text-xs text-muted-foreground">{formatBytes(f.size)}</span>
                </span>
              )}
            </button>
          </div>
        );
      })}
      <Dialog open={!!open} onOpenChange={(to) => !to && setOpen(null)}>
        {open && <Preview file={open} url={chatAttachmentUrl(nestId, open.id)} />}
      </Dialog>
    </div>
  );
}

function Preview({ file, url }: { file: ChatAttachment; url: string }) {
  const closeRef = useRef<HTMLButtonElement | null>(null);
  return (
    <DialogContent
      className="max-w-5xl gap-3 sm:p-4"
      data-testid="attachment-preview"
      hideCloseButton
      // PDFs inside an iframe can steal focus and prevent Escape from closing.
      // Keep focus in the dialog on open so keyboard close works reliably.
      onOpenAutoFocus={(event) => {
        event.preventDefault();
        requestAnimationFrame(() => closeRef.current?.focus());
      }}
    >
      <div className="flex min-w-0 items-center justify-between gap-3">
        <div className="min-w-0 flex-1 text-left">
          <DialogTitle className="truncate text-sm leading-5" title={file.name}>
            {file.name}
          </DialogTitle>
          <DialogDescription className="text-xs">{formatBytes(file.size)}</DialogDescription>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Button asChild variant="outline" size="sm" className="h-7">
            <a href={url} download={file.name} data-testid="attachment-download">
              <Download className="mr-1.5 h-3.5 w-3.5" aria-hidden />
              Download
            </a>
          </Button>
          <DialogClose asChild>
            <Button
              ref={closeRef}
              type="button"
              variant="ghost"
              size="icon"
              className="h-7 w-7"
              aria-label="Close"
            >
              <X className="h-4 w-4" aria-hidden />
            </Button>
          </DialogClose>
        </div>
      </div>
      {isImage(file) ? (
        <img src={url} alt={file.name} className="mx-auto max-h-[78vh] max-w-full object-contain" />
      ) : isVideo(file) ? (
        <video src={url} controls autoPlay aria-label={file.name} className="mx-auto max-h-[78vh] max-w-full" />
      ) : (
        // The browser's own viewer, as for a PDF document (PdfDocumentPanel).
        <iframe src={url} title={file.name} tabIndex={-1} className="h-[78vh] w-full rounded-md border bg-muted" />
      )}
    </DialogContent>
  );
}
