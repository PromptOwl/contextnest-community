/**
 * PO-1853 EX-6 to EX-8 (epic: no friction): nothing is blank. Every list,
 * pane and page that can be empty says what it is in one line and offers one
 * next step that fits the person's role. A reader is never offered something
 * they cannot do (EX-7): the step is dropped and the line stands alone.
 *
 * The rule, in one place: `stepsFor` filters the steps by the role each needs.
 * The look is `EmptyState` (components/EmptyState.tsx), the one component
 * every empty screen draws.
 */

/** A nest role as GET /nests/:id reports it (`permission`). */
export type NestRole = "read" | "write" | "admin" | "owner";

/** The one UI ordering of nest roles; mirrors permissionLevel() in src/shared/access.ts. */
export const ROLE_RANK: Record<NestRole, number> = { read: 1, write: 2, admin: 3, owner: 4 };

export interface EmptyStep {
  label: string;
  onClick?: () => void;
  href?: string;
  /** The least role that may take this step; none: anyone who sees the screen. */
  need?: Exclude<NestRole, "read">;
  testId?: string;
}

/**
 * The steps this person may take. `permission` unknown (still loading, or a
 * screen outside a nest) keeps only the steps that need no role, so a step is
 * never shown and then taken away.
 */
export function stepsFor(steps: readonly EmptyStep[] | undefined, permission: string | null | undefined): EmptyStep[] {
  return (steps ?? []).filter((s) => !s.need || roleAtLeast(permission, s.need));
}

/** Whether this nest role (`permission`, unknown = none) reaches `need`. */
export function roleAtLeast(permission: string | null | undefined, need: NestRole): boolean {
  return (ROLE_RANK[permission as NestRole] ?? 0) >= ROLE_RANK[need];
}
