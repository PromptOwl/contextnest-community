/**
 * The browser alerts switch (PO-1542). The browser asks for permission only
 * when the person clicks Turn on (EX-1); a blocked or http page explains
 * itself and offers no button (EX-7, EX-9).
 */
import { BellRing } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useAuth } from "../auth/AuthContext";
import { useAlertSetting } from "./useBrowserAlerts";

export function BrowserAlertsSetting() {
  const { adminStatus } = useAuth();
  const me = adminStatus?.me?.email ?? null;
  const s = useAlertSetting(me);
  return (
    <div className="flex items-start justify-between gap-4 border-b border-border py-5" data-testid="browser-alerts-setting">
      <div className="min-w-0 space-y-2">
        <div className="text-sm font-medium">Browser alerts</div>
        <p className="text-sm text-muted-foreground" data-testid="browser-alerts-status">
          {s.copy.text}
        </p>
      </div>
      {s.on ? (
        <Button variant="outline" size="sm" onClick={s.turnOff} data-testid="browser-alerts-off">
          Turn off
        </Button>
      ) : s.copy.canTurnOn ? (
        <Button
          variant="outline"
          size="sm"
          data-testid="browser-alerts-on"
          onClick={() =>
            void s.turnOn().then(() => {
              if (Notification.permission === "denied") toast.error("The browser blocked alerts for this site.");
            })
          }
        >
          Turn on
        </Button>
      ) : (
        <Button variant="outline" size="sm" disabled data-testid="browser-alerts-on">
          Turn on
        </Button>
      )}
    </div>
  );
}

/** One line in a chat's "Notify me about" menu: the moment a person is
 *  choosing how to hear about a conversation. Shown only while the browser
 *  has not been asked yet and alerts are off. */
export function BrowserAlertsMenuItem() {
  const { adminStatus } = useAuth();
  const s = useAlertSetting(adminStatus?.me?.email ?? null);
  if (s.on || s.permission !== "default") return null;
  return (
    <DropdownMenuItem
      className="gap-2"
      data-testid="browser-alerts-menu-on"
      onSelect={() =>
        void s.turnOn().then(() => {
          if (Notification.permission === "granted") toast.success("Browser alerts are on.");
        })
      }
    >
      <BellRing className="h-4 w-4 text-muted-foreground" aria-hidden /> Turn on browser alerts
    </DropdownMenuItem>
  );
}
