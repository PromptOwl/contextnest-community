/**
 * The question asked before "Share public link" makes a document public
 * (PO-1631). Same pattern as the nest's Private/Public menu
 * (NestVisibilityControl): an AlertDialog that says what becomes public and to
 * whom, with Cancel and a confirm button. `usePublicLinkConfirm` gives the
 * share flow (lib/share-link.ts) a promise to await, so every entry point —
 * the document's ⋯ menu and the Documents list row menu — asks the same way.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "./ui/alert-dialog";
import { publicLinkConfirmCopy } from "../lib/share-link";

export function usePublicLinkConfirm(): {
  confirmPublic: (title: string) => Promise<boolean>;
  dialog: JSX.Element;
} {
  const [title, setTitle] = useState<string | null>(null);
  const resolver = useRef<((ok: boolean) => void) | null>(null);

  const settle = (ok: boolean) => {
    resolver.current?.(ok);
    resolver.current = null;
    setTitle(null);
  };

  const confirmPublic = useCallback(
    (t: string) =>
      new Promise<boolean>((resolve) => {
        // A second ask while one is open answers the first with "no".
        resolver.current?.(false);
        resolver.current = resolve;
        setTitle(t);
      }),
    [],
  );

  // Unmounted with the question open (e.g. browser Back): answer "no", or the
  // share stays in flight and the menu item does nothing until a reload.
  useEffect(() => () => resolver.current?.(false), []);

  const copy = title !== null ? publicLinkConfirmCopy(title) : null;
  const dialog = (
    <AlertDialog
      open={title !== null}
      onOpenChange={(o) => {
        if (!o) settle(false);
      }}
    >
      <AlertDialogContent data-testid="share-link-confirm-dialog">
        <AlertDialogHeader>
          <AlertDialogTitle>{copy?.title}</AlertDialogTitle>
          <AlertDialogDescription>{copy?.body}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel data-testid="share-link-cancel">Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={() => settle(true)} data-testid="share-link-confirm">
            {copy?.confirm}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
  return { confirmPublic, dialog };
}
