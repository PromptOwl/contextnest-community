/**
 * Home (/; PO-1628, One nest shape story 4; mock frame 1): the cross-nest Chat
 * with Hootie selected, and a rail of My tasks, Needs your decision, Apps and
 * Pinned nests. The nest list is All nests (/all-nests).
 *
 * A first run (owns no nest, invited to none) gets the Getting started welcome
 * screen in place of the chat until it is dismissed (EX-25) — the same
 * server-decided gate the nest list used when it was Home.
 *
 * Hootie speaking first (EX-21) needs a model call on open; until that is
 * built Hootie's conversation shows as it does in Chat, with nothing made up.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import * as api from "../../../lib/api";
import { useAuth } from "../../../auth/AuthContext";
import { useAppNav } from "../../../lib/app-nav";
import { homeShowsWelcome } from "../../../lib/onboarding";
import { reads } from "../../../lib/queries";
import { WelcomeScreen, ONBOARDING_QUERY_KEY } from "../../../components/WelcomeScreen";
import { HomeRail } from "../../../components/HomeRail";
import { ChatHome } from "../chat/page";
import hootieIcon from "../../../assets/hootie.svg";

export default function HomePage() {
  const { openNest, manageKeys } = useAppNav();
  const { adminStatus, authMode, logoUrl } = useAuth();
  const qc = useQueryClient();
  const { data: onboarding, isLoading } = useQuery({
    queryKey: ONBOARDING_QUERY_KEY,
    queryFn: () => api.getOnboarding(),
    enabled: authMode !== "open",
    staleTime: 60_000,
  });

  // Hold the chat until the gate is known, so a first run never sees it flash.
  if (authMode !== "open" && isLoading) return null;
  if (onboarding && homeShowsWelcome(onboarding)) {
    return (
      <WelcomeScreen
        state={onboarding}
        logoUrl={logoUrl ?? hootieIcon}
        userName={adminStatus?.me?.name}
        onOpenNest={(n) => openNest(n.id, n.name, true, false)}
        onManageKeys={manageKeys}
        onClosed={() => void qc.invalidateQueries({ queryKey: reads.nestList().queryKey })}
      />
    );
  }
  return <ChatHome home rail={<HomeRail />} />;
}
