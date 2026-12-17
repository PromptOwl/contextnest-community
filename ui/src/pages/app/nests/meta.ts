import { LayoutGrid } from "lucide-react";
import type { PageMeta } from "../../../lib/pages";

/**
 * All nests: the nest list (create, import, archive, connect). It was Home
 * until PO-1628 made Home Chat plus a rail; the left nav's All nests row and
 * the rail's Pinned nests link open it. Not `/nests`, which is the API.
 */
export const meta: PageMeta = {
  path: "/all-nests",
  label: "All nests",
  icon: LayoutGrid,
  order: 1,
};
