/** The Site tab of the Distill page. */
import { useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { SourcePanelProps } from "../../lib/distill-sources";

export function SiteSourcePanel({ nestId, busy, onStart, submitLabel }: SourcePanelProps) {
  const [url, setUrl] = useState("");
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        onStart({ kind: "site", url: url.trim() });
      }}
    >
      <div className="space-y-1.5">
        <Label htmlFor="distill-site-url">Site address</Label>
        <Input id="distill-site-url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://example.com" inputMode="url" disabled={busy} />
        <p className="text-xs text-muted-foreground">The server reads this page and a few pages of the same site that it links to.</p>
      </div>
      <Button type="submit" disabled={!nestId || !url.trim() || busy}>
        {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden />}
        {submitLabel ?? "Distill"}
      </Button>
    </form>
  );
}
