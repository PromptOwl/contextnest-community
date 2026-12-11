import { LayoutTemplate } from "lucide-react";
import type { PageMeta } from "../../../lib/pages";

export const meta: PageMeta = {
  path: "/templates",
  label: "Templates",
  icon: LayoutTemplate,
  order: 21.5,
  group: "settings",
  visible: ({ isAdmin }) => isAdmin,
};
