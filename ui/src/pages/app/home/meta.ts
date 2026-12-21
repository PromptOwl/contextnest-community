import { House } from "lucide-react";
import type { PageMeta } from "../../../lib/pages";

/**
 * Home (PO-1628, One nest shape story 4): Chat with Hootie first and a rail of
 * My tasks, Needs your decision, Apps and Pinned nests. The nest list is its
 * own page, All nests. The left nav draws the Home row itself.
 */
export const meta: PageMeta = {
  path: "/",
  label: "Home",
  icon: House,
  order: 0,
};
