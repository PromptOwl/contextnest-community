import { useEffect, useState } from "react";
import { toast } from "sonner";
import { PageTitle } from "@/components/ui/page-title";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import * as api from "../../../lib/api";

type Usage = {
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

export function TeamCredits({ sub, refresh }: { sub: api.HostedSubscription; refresh: () => void }) {
  const c = sub.credits;
  if (sub.plan !== "team" || !c) return null;
  return (
    <Card data-testid="team-credits">
      <CardHeader className="flex flex-row items-center justify-between">
        <CardTitle className="text-base">Team AI credits</CardTitle>
        <Button variant="ghost" size="sm" onClick={refresh}>Refresh balance</Button>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        {"unavailable" in c ? <p>Credit balance temporarily unavailable.</p> : (
          <>
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <span><strong className="text-2xl tabular-nums">{c.remaining.toLocaleString()}</strong> remaining</span>
              <span className="text-muted-foreground">{c.used.toLocaleString()} of {(c.included + c.extra).toLocaleString()} used</span>
            </div>
            <progress aria-label="Team credits used" className="h-2 w-full accent-primary" value={c.used} max={c.included + c.extra} />
            <p>{c.included.toLocaleString()} monthly credits + {c.extra.toLocaleString()} purchased credits, shared by the team.</p>
            <p className="text-muted-foreground">
              {sub.teamEndsAt && Date.parse(sub.teamEndsAt) <= Date.parse(c.resetAt) ? "Access ends" : "Monthly credits reset"} on{" "}
              <time dateTime={c.resetAt}>{new Date(c.resetAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}</time>.
              {" "}Unused credits, including top-ups, expire then.
            </p>
            {sub.canManage && c.topUpUrl ? (
              <Button asChild><a href={c.topUpUrl} target="_blank" rel="noreferrer" data-testid="team-top-up">Top up Team credits</a></Button>
            ) : !sub.canManage && <p>Ask your Team owner to buy more credits.</p>}
          </>
        )}
      </CardContent>
    </Card>
  );
}

export default function SubscriptionPage() {
  const [sub, setSub] = useState<api.HostedSubscription | null>(null);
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
    const refresh = () => { void load(); };
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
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

      <TeamCredits sub={sub} refresh={load} />

      {/* Usage block per PDF spec §2.2 and engineering plan Area 2 */}
      {usage && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Seat usage</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div>
              <div className="flex justify-between text-sm mb-1">
                <span>Seats: {usage.seats_used} / {usage.seats_allowed}</span>
                <span>{usage.seats_allowed > 0 ? Math.min(Math.round((usage.seats_used / usage.seats_allowed) * 100), 100) : 0}%</span>
              </div>
              <div className="h-2 w-full rounded bg-muted">
                <div
                  className="h-2 rounded bg-primary transition-all"
                  style={{ width: `${usage.seats_allowed > 0 ? Math.min(Math.round((usage.seats_used / usage.seats_allowed) * 100), 100) : 0}%` }}
                />
              </div>
            </div>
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
          {sub.plan === "team" && sub.teamEndsAt && (
            <p role="status" className="text-sm" data-testid="hosted-subscription-end-date">
              Team ends on <time dateTime={sub.teamEndsAt}>{new Date(sub.teamEndsAt).toLocaleDateString(undefined, { dateStyle: "long" })}</time>.
              {" "}Existing access stays in place. The Free plan allows 10 seats.
            </p>
          )}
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
