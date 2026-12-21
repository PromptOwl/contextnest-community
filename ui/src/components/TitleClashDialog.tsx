/**
 * After a restore (po-1813): a live document in the same folder took this
 * document's title while it was archived. Say so, and offer a new title.
 */
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";

/** Why the new title can't be saved yet, or null. */
export function titleClashProblem(next: string, taken: string): string | null {
  if (!next.trim()) return "Enter a title.";
  if (next.trim().toLowerCase() === taken.trim().toLowerCase()) return "Another document in this folder already uses this title.";
  return null;
}

export function TitleClashDialog({
  title,
  onRename,
  onClose,
}: {
  /** The shared title; null keeps the dialog closed. */
  title: string | null;
  onRename: (next: string) => Promise<void>;
  onClose: () => void;
}) {
  const [next, setNext] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    setNext(title ? `${title} (restored)` : "");
    setError(null);
  }, [title]);
  const save = async () => {
    const problem = titleClashProblem(next, title ?? "");
    if (problem) return setError(problem);
    setSaving(true);
    try {
      await onRename(next.trim());
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not rename the document.");
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog open={title !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent data-testid="title-clash-dialog">
        <DialogHeader>
          <DialogTitle>Two documents now share this title</DialogTitle>
          <DialogDescription>
            While this document was archived, another document in the same folder was named &ldquo;{title}&rdquo;. Give this one
            a new title so people can tell them apart.
          </DialogDescription>
        </DialogHeader>
        <Input
          value={next}
          autoFocus
          aria-label="New title"
          onChange={(e) => {
            setNext(e.target.value);
            setError(null);
          }}
          onKeyDown={(e) => e.key === "Enter" && void save()}
        />
        {error && <p className="text-sm text-destructive">{error}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Keep both titles
          </Button>
          <Button onClick={() => void save()} disabled={saving} data-testid="title-clash-rename">
            Rename
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
