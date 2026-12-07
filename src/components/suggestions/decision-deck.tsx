"use client";

import { useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { GraduationCap, MessageCircle, Moon, User, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PersonCard, WhyLine } from "@/components/shared/person-card";
import { CandidateDetails } from "@/components/suggestions/candidate-details";
import { InterestDialog, type IntroPreferenceChoice } from "@/components/suggestions/interest-dialog";
import { useDashboardData } from "@/contexts/dashboard-context";
import { forPartner, forViewer } from "@/lib/gendered-copy";
import { describeOption, oppositeGender } from "@/lib/profile-options";
import { matchesHref } from "@/lib/matches/links";
import { trackEvent } from "@/lib/analytics";
import type { OpenFeedItem } from "@/lib/suggestions/feed-types";
import { cn } from "@/lib/utils";

type Choice = { introPreference: IntroPreferenceChoice; guardianConsent?: boolean };

/** Errors the member fixes inside the «مهتم» dialog (same set as the suggestions page) */
const DIALOG_ERRORS = new Set(["GUARDIAN_REQUIRED", "CONSENT_REQUIRED", "PREFERENCE_REQUIRED", "DISABLED", "NO_CREDITS"]);
const FAILED = "تعذّر حفظ قرارك، يمكنك المحاولة مرة أخرى";

export interface DeckMatch {
  name: string;
  href: string;
}

/**
 * One shared card at a time with «لا» / «مهتم» (the «مهتم» dialog, the server's `/decide`), used by «ابدأ نصيبك» and
 * the home «مهتمون بك» deck. The parent owns the list: `onDone(item)` drops the answered (or closed) card.
 * `credits` / `onCredits` keep the balance in step with the server's `creditsLeft`.
 */
export function DecisionDeck({
  current,
  credits,
  onCredits,
  onDone,
  onAnswered,
  stickyActions = false,
  className,
}: {
  current: OpenFeedItem;
  credits: number;
  onCredits: (n: number) => void;
  /** The card is answered or gone: show the next one */
  onDone: (item: OpenFeedItem) => void;
  /** After a saved answer; `match` when a «مهتم» made a mutual match */
  onAnswered?: (a: { interested: boolean; match: DeckMatch | null }) => void;
  /** Full-screen pages pin the two buttons to the bottom */
  stickyActions?: boolean;
  className?: string;
}) {
  const { profile, counts, refreshUnread, refreshProfile } = useDashboardData();
  const gender = (profile?.gender as string | undefined) ?? null;
  const partnerGender = oppositeGender(gender);
  const v = (m: string, f: string) => forViewer(gender, m, f);
  const [acting, setActing] = useState(false);
  const [interestFor, setInterestFor] = useState<OpenFeedItem | null>(null);
  const [expanded, setExpanded] = useState(false);
  const guardian = counts.guardian ?? { exists: !!profile?.parentInfo, consented: !!profile?.parentInfo?.shareConsentAt };
  const free = (item: OpenFeedItem | null) => !!item && !!counts.flags.freeInterestReply && !!item.likedYou;

  function done(item: OpenFeedItem) {
    setExpanded(false);
    onDone(item);
  }

  async function post(item: OpenFeedItem, interested: boolean, choice?: Choice) {
    const res = await fetch(`/api/suggestions/${item.id}/decide`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ interested, ...(interested && choice) }),
    });
    return { res, data: await res.json().catch(() => ({})) };
  }

  async function decline(item: OpenFeedItem) {
    setActing(true);
    try {
      const { res } = await post(item, false);
      if (!res.ok) toast.error(FAILED);
      else {
        trackEvent("suggestion_response", { response: "reject", mutual_match: false });
        onAnswered?.({ interested: false, match: null });
      }
      // Gone either way (closed, or answered): the next card
      done(item);
      refreshUnread();
    } catch {
      toast.error(FAILED);
    } finally {
      setActing(false);
    }
  }

  async function confirmInterest(choice?: Choice): Promise<string | boolean> {
    const item = interestFor;
    if (!item) return false;
    try {
      const { res, data } = await post(item, true, choice);
      if (!res.ok) {
        if (data.code === "NO_CREDITS") onCredits(0);
        if (DIALOG_ERRORS.has(data.code) || res.status >= 500) return data.error || FAILED;
        // The card closed meanwhile: move on
        setInterestFor(null);
        done(item);
        return false;
      }
      trackEvent("suggestion_response", { response: "accept", mutual_match: !!data.match });
      if (typeof data.creditsLeft === "number") onCredits(data.creditsLeft);
      else if (!free(item)) onCredits(Math.max(0, credits - 1));
      if (choice?.guardianConsent) void refreshProfile();
      const match = data.match
        ? { name: item.candidate.firstName, href: data.conversationId ? `/dashboard/chats/${data.conversationId}` : matchesHref(true, data.matchId) }
        : null;
      onAnswered?.({ interested: true, match });
      setInterestFor(null);
      done(item);
      refreshUnread();
      return true;
    } catch {
      return FAILED;
    }
  }

  const c = current.candidate;
  return (
    <div className={cn("flex flex-col gap-4", className)}>
      <p className="text-center text-sm text-muted-foreground">
        {current.likedYou
          ? `${forPartner(gender, "أبدى اهتمامه", "أبدت اهتمامها")} ${v("بك: «مهتم» منك يعني توافقاً فورياً", "بكِ: «مهتم» منكِ يعني توافقاً فورياً")}`
          : v("اقرأ الملف وقرّر: «مهتم» أو «لا»", "اقرئي الملف وقرّري: «مهتم» أو «لا»")}
      </p>
      <div key={current.id} className="animate-appear">
        <PersonCard
          name={c.firstName}
          age={c.age}
          city={c.city}
          area={c.area}
          job={c.job && describeOption("job", c.job, partnerGender)}
          score={Math.round(current.compatibilityScore)}
          photoLocked
          photoPreview={c.photoPreview}
          activity={current.activity}
          tags={[
            { icon: GraduationCap, label: c.education },
            { icon: User, label: c.maritalStatus && describeOption("maritalStatus", c.maritalStatus, partnerGender) },
            { icon: Moon, label: c.religiosity && describeOption("religiosity", c.religiosity, partnerGender) },
          ]}
          aboutMe={c.aboutMe}
          expanded={expanded}
          onToggleExpand={() => setExpanded((e) => !e)}
          details={<CandidateDetails c={c} />}
        >
          {current.reason && <WhyLine>{current.reason}</WhyLine>}
        </PersonCard>
      </div>
      <div
        className={cn(
          "grid grid-cols-2 gap-3",
          stickyActions && "sticky bottom-0 -mx-4 mt-auto border-t border-border/40 bg-background/95 px-4 py-3 backdrop-blur"
        )}
      >
        <Button variant="outline" size="lg" className="h-12 text-base" disabled={acting || !!interestFor} onClick={() => void decline(current)}>
          لا
        </Button>
        <Button size="lg" className="h-12 text-base" disabled={acting || !!interestFor} onClick={() => setInterestFor(current)}>
          مهتم
        </Button>
      </div>

      <InterestDialog
        open={!!interestFor}
        onOpenChange={(o) => !o && setInterestFor(null)}
        partnerGender={partnerGender}
        credits={credits}
        chatEnabled={counts.flags.chat !== false}
        guardian={guardian}
        noRefund={!!counts.flags.noInterestRefund}
        free={free(interestFor)}
        likedYou={!!interestFor?.likedYou}
        onConfirm={confirmInterest}
      />
    </div>
  );
}

/** «توافق متبادل مع …!» with the chat (CHAT+CHAT) or the match */
export function MatchBanner({ name, href }: DeckMatch) {
  const chat = href.startsWith("/dashboard/chats/");
  return (
    <div className="flex items-center gap-3 rounded-2xl border border-emerald-200 bg-emerald-50 p-3 dark:border-emerald-900 dark:bg-emerald-950/30">
      {chat ? <MessageCircle className="size-6 shrink-0 text-emerald-700" aria-hidden /> : <Users className="size-6 shrink-0 text-emerald-700" aria-hidden />}
      <div className="min-w-0 flex-1">
        <p className="font-bold text-emerald-900 dark:text-emerald-200">توافق متبادل مع {name}!</p>
        <p className="text-sm text-emerald-800 dark:text-emerald-300">{chat ? "المحادثة مفتوحة الآن." : "تفاصيل التعارف في التوافقات."}</p>
      </div>
      <Button asChild size="sm" className="shrink-0">
        <Link href={href}>{chat ? "افتح المحادثة" : "عرض"}</Link>
      </Button>
    </div>
  );
}
