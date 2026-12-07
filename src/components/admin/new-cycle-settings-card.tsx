"use client";

import { useEffect, useState } from "react";
import { Loader2, HeartHandshake, MessageCircle, Info, TriangleAlert, Users, Coins, ListOrdered, Globe, Crown, Trash2, Banknote, LayoutDashboard, UserCog, Church } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { toast } from "sonner";
import { fmtDateTime } from "@/components/admin/admin-list-bits";

interface State {
  introRequests: boolean;
  chat: boolean;
  mutualSuggestions: boolean;
  creditOnInterest: boolean;
  activeFirstFeed: boolean;
  likedFirstInNew: boolean;
  activeThreeDays: boolean;
  respectAgeRange: boolean;
  todayFirst: boolean;
  saRelaxedMatching: boolean;
  lbRelaxedMatching: boolean;
  freeInterestReply: boolean;
  interestPaywall: boolean;
  interestRefund: boolean;
  firstVisitFlow: boolean;
  unmatchedFirst: boolean;
  homeWaitingDeck: boolean;
  proEnabled: boolean;
  chatDeleteEnabled: boolean;
  dashboardRedesign: boolean;
  chatWhatsappLayout: boolean;
  authRedesign: boolean;
  jodCharging: boolean;
  religionEnabled: boolean;
  creditsMigratedAt: string | null;
}

type Key = "introRequests" | "chat" | "mutualSuggestions" | "creditOnInterest" | "activeFirstFeed" | "likedFirstInNew" | "activeThreeDays" | "respectAgeRange" | "todayFirst" | "saRelaxedMatching" | "lbRelaxedMatching" | "freeInterestReply" | "interestPaywall" | "interestRefund" | "firstVisitFlow" | "unmatchedFirst" | "homeWaitingDeck" | "proEnabled" | "chatDeleteEnabled" | "dashboardRedesign" | "chatWhatsappLayout" | "authRedesign" | "jodCharging" | "religionEnabled";

/** Admin → Settings: the switches for the new user cycle, in plain words. */
export function NewCycleSettingsCard() {
  const [state, setState] = useState<State | null>(null);
  const [saving, setSaving] = useState<null | Key>(null);
  const [confirmOff, setConfirmOff] = useState<null | Key>(null);
  const [confirmIntroOn, setConfirmIntroOn] = useState(false);
  const [migration, setMigration] = useState<null | { users: number; toppedUp: number }>(null);
  const [migrating, setMigrating] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    fetch("/api/admin/settings/new-cycle")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => d && setState(d))
      .catch(() => setError("Couldn't load settings"));
  }, []);

  async function save(key: Key, value: boolean) {
    setSaving(key);
    setError("");
    const res = await fetch("/api/admin/settings/new-cycle", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ [key]: value }),
    }).catch(() => null);
    if (res?.ok) setState(await res.json());
    else {
      setError("Couldn't save. Try again.");
      toast.error("Couldn't save the switch. Try again.");
    }
    setSaving(null);
  }

  function toggle(key: Key, value: boolean) {
    // The feed order, Saudi and Lebanese relaxed matching, the free reply and Pro sales are safe to turn off at once: nothing in flight depends on them
    const quickOff = key === "activeFirstFeed" || key === "likedFirstInNew" || key === "activeThreeDays" || key === "respectAgeRange" || key === "todayFirst" || key === "saRelaxedMatching" || key === "lbRelaxedMatching" || key === "freeInterestReply" || key === "interestPaywall" || key === "interestRefund" || key === "firstVisitFlow" || key === "unmatchedFirst" || key === "homeWaitingDeck" || key === "proEnabled" || key === "chatDeleteEnabled" || key === "dashboardRedesign" || key === "chatWhatsappLayout" || key === "authRedesign" || key === "jodCharging" || key === "religionEnabled";
    if (!value && !quickOff) setConfirmOff(key);
    else if (value && key === "introRequests") setConfirmIntroOn(true);
    else save(key, value);
  }

  async function openMigration() {
    setError("");
    const res = await fetch("/api/admin/settings/new-cycle/migrate").catch(() => null);
    if (res?.ok) setMigration(await res.json());
    else setError("Couldn't count the users to top up.");
  }

  async function runMigration() {
    setMigrating(true);
    setError("");
    const res = await fetch("/api/admin/settings/new-cycle/migrate", { method: "POST" }).catch(() => null);
    const data = res ? await res.json().catch(() => ({})) : {};
    if (res?.ok || data.reason === "ALREADY_DONE") {
      setState((s) => (s ? { ...s, creditsMigratedAt: data.at ?? new Date().toISOString() } : s));
    } else {
      setError(data.error || "Couldn't run the top-up. Try again.");
      toast.error(data.error || "Couldn't run the top-up. Try again.");
    }
    setMigration(null);
    setMigrating(false);
  }

  const rows = [
    {
      key: "introRequests" as const,
      icon: HeartHandshake,
      title: "Family and chat requests",
      text: "Matches lead to a family introduction (shares guardian contacts) or a chat, with no admin work: new matches no longer create visit requests. Suggestions are free. While Credit on interest is on, matches open straight into the choice and requests are free; while it is off, members get 3 suggestions a week and each request costs the sender 1 credit.",
      on: state?.introRequests ?? false,
      disabled: false,
    },
    {
      key: "chat" as const,
      icon: MessageCircle,
      title: "In-app chat",
      text: "Matched users who accept a chat request can message each other for 14 days. Phone numbers, links and social accounts are blocked automatically.",
      on: !!state?.introRequests && !!state?.chat,
      disabled: !state?.introRequests,
    },
    {
      key: "mutualSuggestions" as const,
      icon: Users,
      title: "Simultaneous suggestions",
      text: "Both people see the same suggestion and each taps Interested or No. A match happens only when both say yes. An 'Interested' is shown to the other person; a 'No' is known only to someone who said Interested. Dealbreakers become hard filters and every card says why it was suggested. Suggestions already in progress keep working.",
      on: !!state?.introRequests && !!state?.mutualSuggestions,
      disabled: !state?.introRequests,
    },
    {
      key: "creditOnInterest" as const,
      icon: Coins,
      title: "Credit on interest",
      text: "Suggestions are free (10 open at a time, score ≥ 60, best first). Each 'Interested' costs the user 1 credit (refunded if the other side never answers within 7 days, while «Refund an unanswered «مهتم»» is on); matches, requests and chat are free. A mutual match opens straight into chat or family introduction. Turning it on closes older-style suggestions still waiting for a decision. Needs Simultaneous suggestions on.",
      on: !!state?.introRequests && !!state?.mutualSuggestions && !!state?.creditOnInterest,
      disabled: !state?.introRequests || !state?.mutualSuggestions,
    },
    {
      key: "freeInterestReply" as const,
      icon: Coins,
      title: "Free «مهتم» reply",
      text: "Answering «مهتم» to someone who already said «مهتم» costs no credit, also at 0 credits, so a match costs 1 credit instead of 2. The first «مهتم» still costs 1. Members are told the reply is free on the card, in the notices and in the FAQ. Older app versions at 0 credits still show «مهتم» locked until they update. Needs Credit on interest on.",
      on: !!state?.introRequests && !!state?.mutualSuggestions && !!state?.creditOnInterest && !!state?.freeInterestReply,
      disabled: !state?.introRequests || !state?.mutualSuggestions || !state?.creditOnInterest,
    },
    {
      key: "interestPaywall" as const,
      icon: Coins,
      title: "«مهتم» at 0 credits opens the paywall",
      text: "At 0 credits «مهتم» stays tappable and opens a short «انتهى رصيدك» step with a button to the credit packages, instead of being greyed out. Only for members who can buy: test accounts, countries not selling (Lebanon, Saudi Arabia before prices are approved) and the app while «Payments in the app» is off keep the greyed button. «لا» and the free reply are unchanged. In the app it needs the app version after 1.2.1; older apps keep the greyed button. Needs Credit on interest on.",
      on: !!state?.introRequests && !!state?.mutualSuggestions && !!state?.creditOnInterest && !!state?.interestPaywall,
      disabled: !state?.introRequests || !state?.mutualSuggestions || !state?.creditOnInterest,
    },
    {
      key: "interestRefund" as const,
      icon: Coins,
      title: "Refund an unanswered «مهتم»",
      text: "On (default): a «مهتم» the other side never answered gives its credit back when the card closes (7 days, or early: block, profile change, engagement, a match lost at the last moment). Off: every «مهتم» made while off is kept, in every case, and never refunded, even if this is turned back on. «مهتم» made while it was on keep their refund. The terms, refund policy, FAQ and the «مهتم» dialog follow the switch. Older app versions still say the credit comes back until they update. Needs Credit on interest on.",
      on: !!state?.introRequests && !!state?.mutualSuggestions && !!state?.creditOnInterest && !!state?.interestRefund,
      disabled: !state?.introRequests || !state?.mutualSuggestions || !state?.creditOnInterest,
    },
    {
      key: "firstVisitFlow" as const,
      icon: Users,
      title: "«ابدأ نصيبك» after the setup (website)",
      text: "Once, right after a new member finishes the setup: three short slides on how it works, then their suggestions one card at a time (people active today first) with «مهتم» / «لا» and a credit counter, then a step to turn on notifications. A small «لاحقاً» always lets them leave. Members who finished the setup before this was on never see it. The app is not affected. Needs Credit on interest on.",
      on: !!state?.introRequests && !!state?.mutualSuggestions && !!state?.creditOnInterest && !!state?.firstVisitFlow,
      disabled: !state?.introRequests || !state?.mutualSuggestions || !state?.creditOnInterest,
    },
    {
      key: "homeWaitingDeck" as const,
      icon: Users,
      title: "Home: answer «مهتمون بك» one card at a time (website)",
      text: "On the home page, the people who already said «مهتم» to the member show one full card at a time with «مهتم» / «لا» (people seen recently first), instead of a row of small avatars. A «مهتم» back is an instant match (free while the free reply is on), with «افتح المحادثة» when a chat opens. The suggestions page is unchanged. The app is not affected. Needs Credit on interest on.",
      on: !!state?.introRequests && !!state?.mutualSuggestions && !!state?.creditOnInterest && !!state?.homeWaitingDeck,
      disabled: !state?.introRequests || !state?.mutualSuggestions || !state?.creditOnInterest,
    },
    {
      key: "unmatchedFirst" as const,
      icon: ListOrdered,
      title: "New cards to people with no match first",
      text: "Inside each score level, new cards go first to people with no match yet, then to people with matches but no open chat, then to people in an open chat (after «people active today first» when that is on). Nobody is left out; only who gets a card first changes. Works in the current app and the website. Needs Credit on interest on.",
      on: !!state?.introRequests && !!state?.mutualSuggestions && !!state?.creditOnInterest && !!state?.unmatchedFirst,
      disabled: !state?.introRequests || !state?.mutualSuggestions || !state?.creditOnInterest,
    },
    {
      key: "activeFirstFeed" as const,
      icon: ListOrdered,
      title: "Active first, busy last",
      text: "Orders the 'New' tab: people active in the last day first, then 1–3 days, 3–7 days and older. Inside each group, someone who already has 5 or more 'Interested' waiting for their answer goes last. Nobody is hidden or told; only the order changes, in the app too. Needs Simultaneous suggestions on.",
      on: !!state?.introRequests && !!state?.mutualSuggestions && !!state?.activeFirstFeed,
      disabled: !state?.introRequests || !state?.mutualSuggestions,
    },
    {
      key: "likedFirstInNew" as const,
      icon: ListOrdered,
      title: "'Interested in you' first in 'New'",
      text: "The 'New' tab starts with up to 3 cards where the other person already said «مهتم» (most active first), so members don't skip them. The same cards stay in «مهتمون بك» too. Works in the current app and the website without an update; only the order changes. Needs Simultaneous suggestions on.",
      on: !!state?.introRequests && !!state?.mutualSuggestions && !!state?.likedFirstInNew,
      disabled: !state?.introRequests || !state?.mutualSuggestions,
    },
    {
      key: "activeThreeDays" as const,
      icon: ListOrdered,
      title: "Only people active in the last 3 days",
      text: "New suggestions only pair people seen in the last 3 days (instead of 7); if nobody fits, it looks at 7 days, then 14. The 'New' tab hides cards with someone away more than 3 days, unless that would leave it empty. «مهتمون بك» is unchanged. Works in the current app and the website. Turning it off shows the hidden cards again. Needs Simultaneous suggestions on.",
      on: !!state?.introRequests && !!state?.mutualSuggestions && !!state?.activeThreeDays,
      disabled: !state?.introRequests || !state?.mutualSuggestions,
    },
    {
      key: "respectAgeRange" as const,
      icon: ListOrdered,
      title: "Respect both age ranges (Jordan only)",
      text: "Jordan only: new suggestions only pair people who are each inside the other's age range (Saudi Arabia and Lebanon are not affected). A member with fewer than 5 open cards still gets out-of-range people to fill up to 5, so nobody's 'New' tab runs dry. Cards already made are not touched. Works in the current app and the website. Needs Simultaneous suggestions on.",
      on: !!state?.introRequests && !!state?.mutualSuggestions && !!state?.respectAgeRange,
      disabled: !state?.introRequests || !state?.mutualSuggestions,
    },
    {
      key: "todayFirst" as const,
      icon: ListOrdered,
      title: "New cards with people active today first",
      text: "New suggestions go first to people seen in the last 24 hours (good matches first, then the rest), then to people seen in the last 3 days. Nobody is left out; only who gets a card first changes. Works in the current app and the website. Needs Simultaneous suggestions on.",
      on: !!state?.introRequests && !!state?.mutualSuggestions && !!state?.todayFirst,
      disabled: !state?.introRequests || !state?.mutualSuggestions,
    },
    {
      key: "saRelaxedMatching" as const,
      icon: Globe,
      title: "Saudi Arabia: suggest everyone",
      text: "While Saudi Arabia is small: Saudi members get suggestions without the minimum score, so preferences only set the order (best match first). Their «شروط أساسية» still apply, and members still meet only within Saudi Arabia. Jordan is unchanged. Turning it off makes no new low-score cards; ones already made run their 7 days.",
      on: !!state?.introRequests && !!state?.mutualSuggestions && !!state?.saRelaxedMatching,
      disabled: !state?.introRequests || !state?.mutualSuggestions,
    },
    {
      key: "lbRelaxedMatching" as const,
      icon: Globe,
      title: "Lebanon: relaxed matching",
      text: "Lebanese members get suggestions with no score minimum, best score first; «شروط أساسية» still apply, and members still meet only within Lebanon. Jordan and Saudi Arabia are unchanged. Turning it off makes no new low-score cards; ones already made run their 7 days. Needs Simultaneous suggestions on.",
      on: !!state?.introRequests && !!state?.mutualSuggestions && !!state?.lbRelaxedMatching,
      disabled: !state?.introRequests || !state?.mutualSuggestions,
    },
    {
      key: "proEnabled" as const,
      icon: Crown,
      title: "Pro membership sales",
      text: "Stops new sales and offers only; members already subscribed keep Pro until their subscription ends. Off by default. Plans and prices are set per country in Admin → Countries.",
      on: !!state?.proEnabled,
      disabled: false,
    },
    {
      key: "chatDeleteEnabled" as const,
      icon: Trash2,
      title: "Pro: delete messages and clear chats",
      text: "Pro members can delete a message or clear a chat, for themselves or for everyone. Nothing is erased: it is only hidden from members. Off by default. Members' existing deletions stay hidden when off.",
      on: !!state?.chatDeleteEnabled,
      disabled: false,
    },
    {
      key: "dashboardRedesign" as const,
      icon: LayoutDashboard,
      title: "Dashboard redesign (home + suggestions)",
      text: "Off = the current home and suggestion cards.",
      on: !!state?.dashboardRedesign,
      disabled: false,
    },
    {
      key: "chatWhatsappLayout" as const,
      icon: MessageCircle,
      title: "WhatsApp-style chat (website)",
      text: "The website chat uses a WhatsApp-like layout in Naseebak's colours. The app and the data are unchanged. Off by default: off shows today's chat.",
      on: !!state?.chatWhatsappLayout,
      disabled: false,
    },
    {
      key: "authRedesign" as const,
      icon: UserCog,
      title: "Sign-in, sign-up and profile edit redesign (website)",
      text: "Shows the redesigned sign-in, sign-up, setup and profile edit pages on the website. Off by default: off keeps today's pages exactly. The app is not affected.",
      on: !!state?.authRedesign,
      disabled: false,
    },
    {
      key: "jodCharging" as const,
      icon: Banknote,
      title: "Charge Jordan in JOD",
      text: "New Jordanian purchases are charged in dinars instead of US dollars. Existing Pro subscriptions keep their currency. A checkout already open keeps the currency it started with. Off by default.",
      on: !!state?.jodCharging,
      disabled: false,
    },
    {
      key: "religionEnabled" as const,
      icon: Church,
      title: "Religion question («الديانة»)",
      text: "Members choose Muslim or Christian and whether they accept the other religion; suggestions follow that choice. Muslim-only questions (hijab, beard, sect) are asked of Muslims only. Off by default: while off, nothing is asked or shown and no religion is saved; stored answers are kept. Needs the app version that has the question; older apps keep working as Muslim.",
      on: !!state?.religionEnabled,
      disabled: false,
    },
  ];

  return (
    <Card className="border-primary/20">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          New user cycle
          {state && (
            <Badge variant={state.introRequests ? "default" : "secondary"}>{state.introRequests ? "On" : "Off"}</Badge>
          )}
        </CardTitle>
        <CardDescription>Users connect with each other without admin work. Changes apply within 30 seconds.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {!state ? (
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
        ) : (
          rows.map((r) => (
            <div key={r.key} className="flex items-start gap-4 rounded-xl border border-border/60 p-4">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary/10">
                <r.icon className="h-5 w-5 text-primary" />
              </div>
              <div className="min-w-0 flex-1 space-y-1">
                <p className="font-medium text-sm">{r.title}</p>
                <p className="text-sm text-muted-foreground leading-relaxed">{r.text}</p>
                {r.disabled && (
                  <p className="text-xs font-medium text-amber-700">
                    {r.key === "freeInterestReply" || r.key === "interestPaywall" || r.key === "interestRefund" || r.key === "firstVisitFlow" || r.key === "unmatchedFirst" || r.key === "homeWaitingDeck"
                      ? "Turn on credit on interest first."
                      : r.key === "creditOnInterest" || r.key === "activeFirstFeed" || r.key === "likedFirstInNew" || r.key === "activeThreeDays" || r.key === "respectAgeRange" || r.key === "todayFirst" || r.key === "saRelaxedMatching" || r.key === "lbRelaxedMatching"
                        ? "Turn on simultaneous suggestions first."
                        : "Turn on family and chat requests first."}
                  </p>
                )}
              </div>
              <div className="flex items-center gap-2 pt-1">
                {saving === r.key && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />}
                <Switch
                  checked={r.on}
                  disabled={r.disabled || saving !== null}
                  onCheckedChange={(v) => toggle(r.key, v)}
                  aria-label={r.title}
                />
              </div>
            </div>
          ))
        )}

        {state?.introRequests && !state.creditsMigratedAt && (
          <div className="flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
            <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" />
            <div className="space-y-2">
              <p>
                One step left: top every user up to 3 credits and tell them about the new rules. Runs once — a second
                click changes nothing.
              </p>
              <Button size="sm" variant="outline" onClick={openMigration} disabled={migrating}>
                Run credit top-up…
              </Button>
            </div>
          </div>
        )}
        {state?.creditsMigratedAt && (
          <p className="flex items-center gap-2 text-xs text-muted-foreground">
            <Info className="h-3.5 w-3.5" /> Credits were topped up on {fmtDateTime(state.creditsMigratedAt)}.
          </p>
        )}
        {error && <p className="text-sm text-destructive">{error}</p>}
      </CardContent>

      <Dialog open={confirmIntroOn} onOpenChange={setConfirmIntroOn}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Turn on family and chat requests?</DialogTitle>
            <DialogDescription>
              Suggestions become free (3 per week) and each family or chat request costs the sender 1 credit, never
              refunded. New matches stop creating visit requests for admins. Afterwards, run the one-time credit top-up
              from this card.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmIntroOn(false)}>Cancel</Button>
            <Button
              onClick={() => {
                setConfirmIntroOn(false);
                save("introRequests", true);
              }}
            >
              Turn on
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!migration} onOpenChange={(o) => !o && setMigration(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Run the credit top-up?</DialogTitle>
            <DialogDescription>
              {migration
                ? `${migration.toppedUp} of ${migration.users} users have fewer than 3 credits and will be topped up to 3. Every user gets a notification about the new credit rules. This runs only once.`
                : ""}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setMigration(null)}>Cancel</Button>
            <Button onClick={runMigration} disabled={migrating}>
              {migrating && <Loader2 className="h-4 w-4 animate-spin me-2" />}Top up and notify
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!confirmOff} onOpenChange={(o) => !o && setConfirmOff(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{confirmOff === "chat"
                ? "Turn off chat?"
                : confirmOff === "mutualSuggestions"
                  ? "Turn off simultaneous suggestions?"
                  : confirmOff === "creditOnInterest"
                  ? "Turn off credit on interest?"
                  : "Turn off family and chat requests?"}</DialogTitle>
            <DialogDescription>
              {confirmOff === "chat"
                ? "Users won't be able to send new messages or chat requests. Existing chats stay readable."
                : confirmOff === "mutualSuggestions"
                  ? "New suggestions go back to the old one-by-one flow. Users can still answer the simultaneous suggestions they already have. Credit on interest turns off too."
                  : confirmOff === "creditOnInterest"
                  ? "'Interested' becomes free again and family and chat requests cost 1 credit again. Open chats and accepted introductions keep working."
                  : "Users won't be able to send new requests, and suggestions go back to costing credits. Accepted introductions and existing chats stay visible. Chat pauses too, and Credit on interest turns off."}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmOff(null)}>Cancel</Button>
            <Button
              variant="destructive"
              onClick={() => {
                const key = confirmOff!;
                setConfirmOff(null);
                save(key, false);
              }}
            >
              Turn off
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
