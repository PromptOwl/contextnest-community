/**
 * The first-run welcome gate (PO-1185, PO-1628 EX-25): Getting started in
 * place of a page, for someone the server says is a first run (owns no nest,
 * invited to none, not dismissed) or who reopened it from All nests. Home and
 * All nests both stand behind it, so the rule lives here once.
 *
 * The page is held until the gate is known, so a first run never sees it
 * flash. A link to a nest or a document does not pass through either page.
 */
import { useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import * as api from "../lib/api";
import { useAuth } from "../auth/AuthContext";
import { useAppNav } from "../lib/app-nav";
import { homeShowsWelcome } from "../lib/onboarding";
import { nextScreenNest } from "../lib/first-run";
import { reads } from "../lib/queries";
import { WelcomeScreen, ONBOARDING_QUERY_KEY } from "./WelcomeScreen";
import hootieIcon from "../assets/hootie.svg";

/** The onboarding state every reader of the gate shares (one cached read). */
export function useOnboarding() {
  const { authMode } = useAuth();
  return useQuery({
    queryKey: ONBOARDING_QUERY_KEY,
    queryFn: () => api.getOnboarding(),
    enabled: authMode !== "open",
    staleTime: 60_000,
  });
}

export function WelcomeGate({ children }: { children: ReactNode }) {
  const { openNest, openReview, manageKeys } = useAppNav();
  const { adminStatus, authMode, logoUrl } = useAuth();
  const qc = useQueryClient();
  const { data: onboarding, isLoading } = useOnboarding();
  // A new nest under an open screen (its nest was archived elsewhere) remounts it clean.
  const [screen, setScreen] = useState({ nest: null as string | null, key: 0 });
  const next = nextScreenNest(screen, onboarding?.nest?.id ?? null);
  if (next !== screen) setScreen(next);
  if (authMode !== "open" && isLoading) return null;
  if (onboarding && homeShowsWelcome(onboarding)) {
    return (
      <WelcomeScreen
        key={screen.key}
        state={onboarding}
        logoUrl={logoUrl ?? hootieIcon}
        userName={adminStatus?.me?.name}
        userEmail={adminStatus?.me?.email}
        onOpenNest={(n) => openNest(n.id, n.name, true, false)}
        onOpenDocument={(n, nodeId) => openReview(n.id, n.name, nodeId)}
        onManageKeys={manageKeys}
        onClosed={() => void qc.invalidateQueries({ queryKey: reads.nestList().queryKey })}
      />
    );
  }
  return <>{children}</>;
}
