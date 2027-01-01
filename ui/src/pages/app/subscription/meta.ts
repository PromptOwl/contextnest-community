import { CreditCard } from "lucide-react";
import type { PageMeta } from "../../../lib/pages";

export const meta: PageMeta = {
  path: "/subscription",
  label: "Subscription",
  icon: CreditCard,
  order: 11.5,
  group: "settings",
  visible: ({ sharedDeployment }) => !!sharedDeployment,
};
