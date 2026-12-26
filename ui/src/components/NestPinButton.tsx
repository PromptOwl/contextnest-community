/**
 * The pin toggle for one nest (PO-1441), for the left rail's nest rows and the
 * nest page header. Same glyph and words as the All nests card: a Bookmark,
 * "Pin" / "Unpin" — the star already means "prime document" in this app.
 *
 * Reads `pinned` off the cached nest list (the one the rail and the grid
 * read), so every control shows the same state; renders nothing for a nest
 * that isn't in the caller's list (a public reader who isn't signed in).
 */
import { useQuery } from "@tanstack/react-query";
import { Bookmark } from "lucide-react";
import { reads } from "../lib/queries";
import { useNestPin } from "../lib/nest-pin";
import { cn } from "@/lib/utils";

interface Props {
  nestId: string;
  /** The row already holds the nest (the rail): pass it, and the button
   *  skips its own lookup in the cached list. */
  nest?: { name: string; pinned?: boolean };
  /** "rail": a small row control — shown while pinned, on hover/focus
   *  otherwise. "header": always shown beside the nest name. "card": the
   *  All nests card's corner control, beside its pencil and bin. */
  variant: "rail" | "header" | "card";
  className?: string;
}

export function NestPinButton({ nestId, nest: given, variant, className }: Props) {
  const list = useQuery({ ...reads.nestList(), enabled: !given });
  const { toggle, busy } = useNestPin();
  const nest =
    given ??
    ((list.data?.nests ?? []).find((n: any) => n.id === nestId) as
      | { name: string; pinned?: boolean }
      | undefined);
  if (!nest) return null;
  const pinned = !!nest.pinned;
  const rail = variant === "rail";
  const card = variant === "card";
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        void toggle(nestId, !pinned);
      }}
      disabled={busy.has(nestId)}
      aria-pressed={pinned}
      aria-label={pinned ? `Unpin nest ${nest.name}` : `Pin nest ${nest.name}`}
      title={pinned ? "Unpin — take it off your Home's Pinned nests" : "Pin — keep this nest at the top, and on your Home's Pinned nests"}
      data-testid={rail ? "document-sidebar-nest-pin" : card ? "pin-nest" : "nest-header-pin"}
      className={cn(
        "shrink-0 rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60",
        rail
          ? cn(
              "p-0.5 hover:bg-muted",
              // Pinned rows keep the mark, so the pinned group reads as one;
              // the rest offer it on hover or keyboard focus — and always on a
              // touch screen (the phone drawer), which has no hover.
              pinned
                ? "text-amber-500 dark:[[data-nav-color^='#']_&]:text-current"
                : "opacity-0 group-hover:opacity-100 focus:opacity-100 [@media(hover:none)]:opacity-60",
            )
          : cn(
              "p-1.5",
              card && "rounded-md",
              pinned
                ? "text-amber-500 hover:bg-amber-50 hover:text-amber-600"
                : "text-muted-foreground hover:bg-secondary hover:text-foreground",
            ),
        className,
      )}
    >
      <Bookmark className={cn(rail || card ? "h-3.5 w-3.5" : "h-4 w-4", pinned && "fill-current")} />
    </button>
  );
}
