/**
 * Server settings → Surfaces: what the Nest app may send people as Slack DMs
 * (PO-1762 `approvals_dm`, PO-2195 `personal_dm`). Each switch saves at once.
 * Each person still chooses what they get on their Account page.
 */
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { getSurfacesSettings, updateSurfacesSettings } from "../lib/api";

type DmSettings = { approvals_dm: boolean; personal_dm: boolean };

const ROWS: Array<{ key: keyof DmSettings; label: string; testid: string }> = [
  { key: "approvals_dm", label: "Send review requests as Slack DMs", testid: "surfaces-approvals-dm" },
  { key: "personal_dm", label: "Send assignments, comments and mentions as Slack DMs", testid: "surfaces-personal-dm" },
];

export function SurfacesDmRows({ value, busy, onChange }: { value: DmSettings; busy: boolean; onChange: (key: keyof DmSettings, on: boolean) => void }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Slack DMs to people</CardTitle>
        <CardDescription>For people who connected Slack. Each person picks what they get on their Account page. These switches save at once.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {ROWS.map((r) => (
          <label key={r.key} className="flex items-center justify-between gap-4 text-sm">
            {r.label}
            <Switch checked={value[r.key]} disabled={busy} onCheckedChange={(on) => onChange(r.key, on)} aria-label={r.label} data-testid={r.testid} />
          </label>
        ))}
      </CardContent>
    </Card>
  );
}

export function SurfacesDmSettings() {
  const [value, setValue] = useState<DmSettings | null>(null);
  const [busy, setBusy] = useState(false);
  const show = (s: Partial<DmSettings>) => setValue({ approvals_dm: s.approvals_dm !== false, personal_dm: !!s.personal_dm });
  useEffect(() => {
    // Surfaces off on this server (404): the card stays hidden.
    getSurfacesSettings().then(show, () => setValue(null));
  }, []);
  if (!value) return null;
  const change = async (key: keyof DmSettings, on: boolean) => {
    setBusy(true);
    try {
      show(await updateSurfacesSettings({ [key]: on }));
      toast.success("Saved.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "That didn't work. Try again.");
    } finally {
      setBusy(false);
    }
  };
  return <SurfacesDmRows value={value} busy={busy} onChange={(k, on) => void change(k, on)} />;
}
