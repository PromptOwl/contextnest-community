/**
 * Home (/; PO-1628, One nest shape story 4; mock frame 1): the cross-nest Chat
 * with Hootie selected, and a rail of My tasks, Needs your decision, Apps and
 * Pinned nests. The nest list is All nests (/all-nests).
 *
 * A first run (owns no nest, invited to none) gets the Getting started welcome
 * screen in place of the chat until it is dismissed (EX-25): WelcomeGate, the
 * same gate All nests stands behind.
 *
 * Hootie speaking first (EX-21) needs a model call on open; until that is
 * built Hootie's conversation shows as it does in Chat, with nothing made up.
 */
import { WelcomeGate } from "../../../components/WelcomeGate";
import { HomeRail, HomeRailCount } from "../../../components/HomeRail";
import { ChatHome } from "../chat/page";

export default function HomePage() {
  return (
    <WelcomeGate>
      <ChatHome home rail={<HomeRail />} railCount={<HomeRailCount />} />
    </WelcomeGate>
  );
}
