import { useEffect, useState } from "react";
import { toast } from "sonner";
import { PageTitle } from "@/components/ui/page-title";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import * as api from "../../../lib/api";

type HostedSubscription = {
  plan: "free" | "team";
  ownerEmail: string;
  seatsAllowed: number;
  seatsUsed: number;
  members: string[];
  canManage: boolean;
  canBuyTeam?: boolean;
};

type Usage = {
  credits_used: number;
  credits_limit: number;
  period_end: string;
  overage_rate: string;
  estimated_overage: number;
  seats_used: number;
  seats_allowed: number;
};

async function promptOwlOrigin(): Promise<string | null> {
  try {
    const health = await fetch("/health").then((r) => r.json());
    const google = String(health.promptowl_google_url || "");
    return google ? new URL(google).origin : null;
  } catch {
    return null;
  }
}

export default function SubscriptionPage() {
  const [sub, setSub] = useState<HostedSubscription | null>(null);
  const [usage, setUsage] = useState<Usage | null>(null);
  const [email, setEmail] = useState("");
  const [addError, setAddError] = useState("");
  const [busy, setBusy] = useState(false);
  const [promptOwl, setPromptOwl] = useState<string | null>(null);

  const load = async () => {
    try {
      const [subscription, usageData] = await Promise.all([
        api.getHostedSubscription(),
        api.getHostedSubscriptionUsage(),
      ]);
      setSub(subscription);
      setUsage(usageData);
    } catch (err: any) {
      toast.error(err?.message || "Could not load the subscription.");
    }
  };

  useEffect(() => {
    void load();
    void promptOwlOrigin().then(setPromptOwl);
  }, []);

  const add = async () => {
    setBusy(true);
    try {
      setAddError("");
      const address = email.trim().toLowerCase();
      const updated = await api.addHostedSubscriptionMember(address);
      if (!updated.members.includes(address)) {
        setAddError("The server did not confirm this member. Refresh the Team and try again.");
        return;
      }
      setSub(updated);
      setEmail("");
      void load(); // refresh usage
    } catch (err: any) {
      setAddError(err?.message || "Could not add that person.");
    } finally {
      setBusy(false);
    }
  };

  const remove = async (member: string) => {
    setBusy(true);
    try {
      setSub(await api.removeHostedSubscriptionMember(member));
      void load();
    } catch (err: any) {
      toast.error(err?.message || "Could not remove that person.");
    } finally {
      setBusy(false);
    }
  };

  if (!sub) return <div className="py-12 text-center text-muted-foreground">Loading subscription…</div>;

  const buyHref = promptOwl ? `${promptOwl}/community-license?plan=team` : null;
  const addHref = promptOwl ? `${promptOwl}/community-license?add=team` : null;
  const manageHref = promptOwl ? `${promptOwl}/community-license?manage=team` : null;

  return (
    <div className="space-y-6" data-testid="hosted-subscription-page">
      <PageTitle title="Subscription" description="What this hosted account bought, and who can use it." />

      {/* Usage block per PDF spec §2.2 and engineering plan Area 2 */}
      {usage && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Current Usage (this period)</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div>
              <div className="flex justify-between text-sm mb-1">
                <span>Credits: {usage.credits_used.toLocaleString()} / {usage.credits_limit.toLocaleString()}</span>
                <span>{Math.min(Math.round((usage.credits_used / usage.credits_limit) * 100), 100)}%</span>
              </div>
              <div className="h-2 w-full rounded bg-muted">
                <div
                  className="h-2 rounded bg-primary transition-all"
                  style={{ width: `${Math.min(Math.round((usage.credits_used / usage.credits_limit) * 100), 100)}%` }}
                />
              </div>
            </div>
            <div className="text-sm text-muted-foreground">
              Seats: {sub.seatsUsed} of {sub.seatsAllowed} • Overage rate: {usage.overage_rate} • Est. overage: ${usage.estimated_overage}
              <br />Period ends: {new Date(usage.period_end).toLocaleDateString()}
            </div>
            {Math.min(Math.round((usage.credits_used / usage.credits_limit) * 100), 100) > 70 && (
              <p className="text-sm text-amber-600">Usage high — consider upgrading to avoid overages.</p>
            )}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">
            {sub.plan === "team" ? "Team" : "Free"} · {sub.seatsUsed} of {sub.seatsAllowed} seats
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {sub.plan === "free" ? (
            <p className="text-sm text-muted-foreground">
              Free hosted accounts can have up to {sub.seatsAllowed} users. Buy Team on PromptOwl to add more people.
            </p>
          ) : (
            <p className="text-sm text-muted-foreground">
              Each person counts once across your Hosted Team, custom Teams and eligible Nest access.
              The list below shows only your Hosted Team.
            </p>
          )}
          <ul className="space-y-2" data-testid="hosted-subscription-members">
            {sub.members.map((member) => (
              <li key={member} className="flex items-center justify-between gap-2 text-sm">
                <span>{member}</span>
                {sub.canManage && member !== sub.ownerEmail ? (
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => remove(member)} data-testid={`hosted-subscription-remove-${member}`}>
                    Remove
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
          {sub.canManage && sub.plan === "team" && sub.seatsUsed >= sub.seatsAllowed && (
            <p role="status" className="text-sm">
              All Team seats are in use. {sub.members.length < sub.seatsAllowed
                ? "You can still add someone who already occupies a seat through a custom Team or Nest."
                : "Add a new seat to invite another person."}
            </p>
          )}
          {sub.canManage && sub.plan === "team" && sub.members.length < sub.seatsAllowed && (
            <div className="flex gap-2">
              <Input
                value={email}
                disabled={busy}
                onChange={(e) => { setEmail(e.target.value); setAddError(""); }}
                placeholder="email@company.com"
                data-testid="hosted-subscription-email"
              />
              <Button disabled={busy || !email.trim()} onClick={add} data-testid="hosted-subscription-add">
                Add
              </Button>
            </div>
          )}
          {addError && <p role="alert" className="text-sm text-destructive">{addError}</p>}
          {sub.canManage && sub.plan === "free" && sub.canBuyTeam && buyHref ? (
            <a href={buyHref}>
              <Button data-testid="hosted-subscription-buy-team">Buy Team</Button>
            </a>
          ) : null}
          {sub.canManage && sub.plan === "team" && addHref ? (
            <a href={addHref}>
              <Button data-testid="hosted-subscription-add-seats">Add seats</Button>
            </a>
          ) : null}
          {sub.canManage && sub.plan === "team" && manageHref ? (
            <a href={manageHref}>
              <Button variant="outline" data-testid="hosted-subscription-manage">
                Manage subscription
              </Button>
            </a>
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}
