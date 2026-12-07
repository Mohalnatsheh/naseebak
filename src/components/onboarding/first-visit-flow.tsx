"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { BellRing, Coins, GraduationCap, HeartHandshake, Loader2, MessageCircle, Moon, Sparkles, User, Users, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PersonCard, WhyLine } from "@/components/shared/person-card";
import { CandidateDetails } from "@/components/suggestions/candidate-details";
import { InterestDialog, type IntroPreferenceChoice } from "@/components/suggestions/interest-dialog";
import { PushSetupFlow } from "@/components/shared/push-setup";
import { useDashboardData } from "@/contexts/dashboard-context";
import { forPartner, forViewer } from "@/lib/gendered-copy";
import { describeOption, oppositeGender } from "@/lib/profile-options";
import { matchesHref } from "@/lib/matches/links";
import { trackEvent } from "@/lib/analytics";
import { firstVisitOrder, uniqueById } from "@/lib/first-visit";
import type { OpenFeedItem } from "@/lib/suggestions/feed-types";
import { arabicCount, cn } from "@/lib/utils";

type Step = "intro" | "cards" | "notify";
type Choice = { introPreference: IntroPreferenceChoice; guardianConsent?: boolean };

/** Errors the member fixes inside the «مهتم» dialog (same set as the suggestions page) */
const DIALOG_ERRORS = new Set(["GUARDIAN_REQUIRED", "CONSENT_REQUIRED", "PREFERENCE_REQUIRED", "DISABLED", "NO_CREDITS"]);
const FAILED = "تعذّر حفظ قرارك، يمكنك المحاولة مرة أخرى";
const FREE_CREDITS = { one: "رصيد واحد مجاني", two: "رصيدان مجانيان", few: "أرصدة مجانية", many: "رصيداً مجانياً" };
const CREDITS_LEFT = { one: "رصيد واحد", two: "رصيدان", few: "أرصدة", many: "رصيداً" };

/**
 * «ابدأ نصيبك» (switch `first_visit_flow`): full screen, once after the setup. Three short slides, then the member's
 * cards one at a time (someone who already said «مهتم» first, then people active recently) with «مهتم» / «لا» and a
 * credit counter, then the notifications step. «لاحقاً» always leads home. Uses the same decide endpoint and «مهتم»
 * dialog as the suggestions page, so every rule (credits, guardian, consent, paywall) is the server's.
 */
export function FirstVisitFlow() {
  const router = useRouter();
  const { profile, counts, loading, refreshUnread, refreshProfile } = useDashboardData();
  const gender = (profile?.gender as string | undefined) ?? null;
  const partnerGender = oppositeGender(gender);
  const v = useCallback((m: string, f: string) => forViewer(gender, m, f), [gender]);
  const enabled = !!counts.flags.firstVisitFlow && !!counts.flags.creditOnInterest;

  const [step, setStep] = useState<Step>("intro");
  const [slide, setSlide] = useState(0);
  const [cards, setCards] = useState<OpenFeedItem[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [acting, setActing] = useState(false);
  const [credits, setCredits] = useState<number | null>(null);
  const [interestFor, setInterestFor] = useState<OpenFeedItem | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [sent, setSent] = useState(0);
  const [matched, setMatched] = useState<{ name: string; href: string } | null>(null);
  const started = useRef(false);

  const balance = credits ?? counts.credits ?? 0;
  const guardian = counts.guardian ?? { exists: !!profile?.parentInfo, consented: !!profile?.parentInfo?.shareConsentAt };
  const free = (item: OpenFeedItem | null) => !!item && !!counts.flags.freeInterestReply && !!item.likedYou;

  // Switch off (or no credit on interest): the usual suggestions page
  useEffect(() => {
    if (!loading && !enabled) router.replace("/dashboard/suggestions");
  }, [loading, enabled, router]);

  const loadCards = useCallback(async () => {
    setLoadFailed(false);
    try {
      // «مهتمون بالتحدث معك» first (a «مهتم» there is a match at once), then «الجديد» with the top-up
      const [liked, fresh] = await Promise.all([
        fetch("/api/suggestions/feed?tab=interested&page=1").then((r) => (r.ok ? r.json() : Promise.reject(r.status))),
        fetch("/api/suggestions/feed?tab=new&page=1&topup=1").then((r) => (r.ok ? r.json() : Promise.reject(r.status))),
      ]);
      const all = uniqueById<OpenFeedItem>([...(liked.items ?? []), ...(fresh.items ?? [])]).filter((i) => i.kind === "mutual");
      setCards(firstVisitOrder(all));
    } catch {
      setLoadFailed(true);
    }
  }, []);

  // The cards load while the member reads the slides
  useEffect(() => {
    if (!enabled || started.current) return;
    started.current = true;
    void loadCards();
  }, [enabled, loadCards]);

  const current = cards?.[0] ?? null;
  // Nothing more to do here: no card left, or no credit for a «مهتم» that costs one
  const outOfCredits = balance <= 0 && !free(current);
  useEffect(() => {
    if (step === "cards" && cards && (cards.length === 0 || outOfCredits)) setStep("notify");
  }, [step, cards, outOfCredits]);

  function next() {
    setExpanded(false);
    setCards((prev) => (prev ? prev.slice(1) : prev));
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
      else trackEvent("suggestion_response", { response: "reject", mutual_match: false });
      // Gone either way (closed, or answered): the next card
      next();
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
        if (data.code === "NO_CREDITS") setCredits(0);
        if (DIALOG_ERRORS.has(data.code) || res.status >= 500) return data.error || FAILED;
        // The card closed meanwhile: move on
        setInterestFor(null);
        next();
        return false;
      }
      trackEvent("suggestion_response", { response: "accept", mutual_match: !!data.match });
      if (typeof data.creditsLeft === "number") setCredits(data.creditsLeft);
      else if (!free(item)) setCredits(Math.max(0, balance - 1));
      if (choice?.guardianConsent) void refreshProfile();
      setSent((n) => n + 1);
      if (data.match) {
        const href = data.conversationId ? `/dashboard/chats/${data.conversationId}` : matchesHref(true, data.matchId);
        setMatched({ name: item.candidate.firstName, href });
      }
      setInterestFor(null);
      next();
      refreshUnread();
      return true;
    } catch {
      return FAILED;
    }
  }

  function finish() {
    router.push("/dashboard");
  }

  const slides = useMemo(
    () => [
      {
        icon: Sparkles,
        title: v("اقتراحات تناسبك", "اقتراحات تناسبكِ"),
        text: v(
          "نختار لك أشخاصاً يناسبون شروطك. تقرّر في كل اقتراح: «مهتم» أو «لا». نُعلمك عندما يبدي أحدهم اهتمامه بك، أما قرار «لا» فلا يعرفه إلا من أبدى اهتمامه.",
          "نختار لكِ أشخاصاً يناسبون شروطكِ. تقرّرين في كل اقتراح: «مهتم» أو «لا». نُعلمكِ عندما يبدي أحدهم اهتمامه بكِ، أما قرار «لا» فلا يعرفه إلا من أبدى اهتمامه."
        ),
      },
      {
        icon: HeartHandshake,
        title: "توافق متبادل",
        text: v(
          "إذا قال الطرفان «مهتم» تظهر الصور ويبدأ التعارف كما اخترتما: محادثة محترمة داخل نصيبك تبدأ فوراً، أو تعارف عائلي مباشر.",
          "إذا قال الطرفان «مهتم» تظهر الصور ويبدأ التعارف كما اخترتما: محادثة محترمة داخل نصيبك تبدأ فوراً، أو تعارف عائلي مباشر."
        ),
      },
      {
        icon: Coins,
        title: balance > 0 ? v(`معك ${arabicCount(balance, FREE_CREDITS)}`, `معكِ ${arabicCount(balance, FREE_CREDITS)}`) : "كيف يعمل الرصيد",
        text: `كل «مهتم» يستخدم رصيداً واحداً، و«لا» مجاني، والتوافق والمحادثة بعده مجانيان.${
          counts.flags.noInterestRefund ? "" : " ويعود الرصيد إذا انتهت مدة الاقتراح (7 أيام) دون ردّ من الطرف الآخر."
        } ${v("نعرض عليك أولاً من كانوا نشطين مؤخراً، ليصلك الرد أسرع.", "نعرض عليكِ أولاً من كانوا نشطين مؤخراً، ليصلكِ الرد أسرع.")}`,
      },
    ],
    [v, balance, counts.flags.noInterestRefund]
  );

  if (loading || !enabled) {
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-background">
        <Loader2 className="size-6 animate-spin text-muted-foreground" aria-label="جارٍ التحميل" />
      </div>
    );
  }

  const later = (
    <button type="button" onClick={finish} className="inline-flex min-h-11 items-center gap-1 px-2 text-sm text-muted-foreground hover:text-foreground">
      لاحقاً <X className="size-4" aria-hidden />
    </button>
  );

  // z-50 = the dialogs' layer: above the dashboard bars (earlier in the page), under the «مهتم» dialog (a portal, last)
  return (
    <div dir="rtl" className="fixed inset-0 z-50 flex flex-col overflow-y-auto bg-background">
      <header className="sticky top-0 z-10 flex items-center justify-between gap-3 border-b border-border/40 bg-background/95 px-4 py-2 backdrop-blur">
        <span className="font-display text-lg text-primary">ابدأ نصيبك</span>
        <div className="flex items-center gap-2">
          {step === "cards" && (
            <span className="inline-flex items-center gap-1 rounded-full border border-accent/40 bg-accent/10 px-3 py-1 text-sm font-bold tabular-nums">
              <Coins className="size-4" aria-hidden />
              {`باقي ${arabicCount(balance, CREDITS_LEFT)}`}
            </span>
          )}
          {later}
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-md flex-1 flex-col px-4 py-6">
        {step === "intro" && (
          <IntroSlides
            slides={slides}
            index={slide}
            onNext={() => (slide < slides.length - 1 ? setSlide(slide + 1) : setStep("cards"))}
            onSkip={() => setStep("cards")}
            lastLabel={v("ابدأ باقتراحاتك", "ابدئي باقتراحاتكِ")}
          />
        )}

        {step === "cards" && (
          <div className="flex flex-1 flex-col gap-4">
            {matched && <MatchBanner name={matched.name} href={matched.href} />}
            {loadFailed ? (
              <div className="space-y-3 py-10 text-center">
                <p className="text-muted-foreground">تعذّر تحميل اقتراحاتك.</p>
                <Button onClick={() => void loadCards()}>إعادة المحاولة</Button>
              </div>
            ) : !cards ? (
              <div className="flex flex-1 items-center justify-center py-16">
                <Loader2 className="size-6 animate-spin text-muted-foreground" aria-label="جارٍ التحميل" />
              </div>
            ) : current ? (
              <>
                <p className="text-center text-sm text-muted-foreground">
                  {current.likedYou
                    ? `${forPartner(gender, "أبدى اهتمامه", "أبدت اهتمامها")} ${v("بك: «مهتم» منك يعني توافقاً فورياً", "بكِ: «مهتم» منكِ يعني توافقاً فورياً")}`
                    : v("اقرأ الملف وقرّر: «مهتم» أو «لا»", "اقرئي الملف وقرّري: «مهتم» أو «لا»")}
                </p>
                <div key={current.id} className="animate-appear">
                  <PersonCard
                    name={current.candidate.firstName}
                    age={current.candidate.age}
                    city={current.candidate.city}
                    area={current.candidate.area}
                    job={current.candidate.job && describeOption("job", current.candidate.job, partnerGender)}
                    score={Math.round(current.compatibilityScore)}
                    photoLocked
                    photoPreview={current.candidate.photoPreview}
                    activity={current.activity}
                    tags={[
                      { icon: GraduationCap, label: current.candidate.education },
                      { icon: User, label: current.candidate.maritalStatus && describeOption("maritalStatus", current.candidate.maritalStatus, partnerGender) },
                      { icon: Moon, label: current.candidate.religiosity && describeOption("religiosity", current.candidate.religiosity, partnerGender) },
                    ]}
                    aboutMe={current.candidate.aboutMe}
                    expanded={expanded}
                    onToggleExpand={() => setExpanded((e) => !e)}
                    details={<CandidateDetails c={current.candidate} />}
                  >
                    {current.reason && <WhyLine>{current.reason}</WhyLine>}
                  </PersonCard>
                </div>
                <div className="sticky bottom-0 -mx-4 mt-auto grid grid-cols-2 gap-3 border-t border-border/40 bg-background/95 px-4 py-3 backdrop-blur">
                  <Button variant="outline" size="lg" className="h-12 text-base" disabled={acting || !!interestFor} onClick={() => void decline(current)}>
                    لا
                  </Button>
                  <Button size="lg" className="h-12 text-base" disabled={acting || !!interestFor} onClick={() => setInterestFor(current)}>
                    مهتم
                  </Button>
                </div>
              </>
            ) : null}
          </div>
        )}

        {step === "notify" && (
          <div className="space-y-6">
            {matched && <MatchBanner name={matched.name} href={matched.href} />}
            <div className="space-y-2 text-center">
              <div className="mx-auto flex size-14 items-center justify-center rounded-full bg-primary/10">
                <BellRing className="size-7 text-primary" aria-hidden />
              </div>
              <h1 className="font-display text-2xl text-primary">
                {/* Not «خطوة أخيرة»: the notifications box below already says it */}
                {sent > 0 ? v("أحسنت، بدأت رحلتك", "أحسنتِ، بدأت رحلتكِ") : "لا يفوتك أي توافق"}
              </h1>
              <p className="text-muted-foreground">
                {sent > 0
                  ? v(
                      `أبديت اهتمامك بـ${sent === 1 ? "شخص واحد" : sent === 2 ? "شخصين" : `${sent} أشخاص`}. فعّل الإشعارات لنُعلمك أول ما يصير توافق أو يصلك ردّ.`,
                      `أبديتِ اهتمامكِ بـ${sent === 1 ? "شخص واحد" : sent === 2 ? "شخصين" : `${sent} أشخاص`}. فعّلي الإشعارات لنُعلمكِ أول ما يصير توافق أو يصلكِ ردّ.`
                    )
                  : v("فعّل الإشعارات لنُعلمك أول ما يصلك اقتراح جديد أو يبدي أحدهم اهتمامه بك.", "فعّلي الإشعارات لنُعلمكِ أول ما يصلكِ اقتراح جديد أو يبدي أحدهم اهتمامه بكِ.")}
              </p>
            </div>
            <PushSetupFlow gender={gender} compact onDone={finish} />
            <div className="flex flex-col gap-2">
              {balance <= 0 && counts.interestPaywall && (
                <Button asChild variant="outline" className="h-12">
                  <Link href="/dashboard/payments">{v("اشحن رصيدك لتتابع", "اشحني رصيدكِ لتتابعي")}</Link>
                </Button>
              )}
              <Button variant="ghost" className="h-12" onClick={finish}>
                إلى الصفحة الرئيسية
              </Button>
            </div>
          </div>
        )}
      </main>

      <InterestDialog
        open={!!interestFor}
        onOpenChange={(o) => !o && setInterestFor(null)}
        partnerGender={partnerGender}
        credits={balance}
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

function IntroSlides({
  slides,
  index,
  onNext,
  onSkip,
  lastLabel,
}: {
  slides: { icon: typeof Sparkles; title: string; text: string }[];
  index: number;
  onNext: () => void;
  onSkip: () => void;
  lastLabel: string;
}) {
  const s = slides[index];
  const last = index === slides.length - 1;
  return (
    <div className="flex flex-1 flex-col">
      <div key={index} className="flex flex-1 flex-col items-center justify-center gap-5 py-8 text-center animate-appear">
        <div className="flex size-20 items-center justify-center rounded-full bg-primary/10 ring-2 ring-accent/40">
          <s.icon className="size-9 text-primary" aria-hidden />
        </div>
        <h1 className="font-display text-2xl text-primary">{s.title}</h1>
        <p className="text-base leading-relaxed text-muted-foreground">{s.text}</p>
      </div>
      <div className="mb-4 flex justify-center gap-2" aria-hidden>
        {slides.map((_, i) => (
          <span key={i} className={cn("h-2 rounded-full transition-all", i === index ? "w-6 bg-primary" : "w-2 bg-primary/25")} />
        ))}
      </div>
      <Button size="lg" className="h-12 w-full text-base" onClick={onNext}>
        {last ? lastLabel : "التالي"}
      </Button>
      {!last && (
        <button type="button" onClick={onSkip} className="mt-2 min-h-11 text-sm text-muted-foreground hover:text-foreground">
          تخطّي الشرح
        </button>
      )}
    </div>
  );
}

function MatchBanner({ name, href }: { name: string; href: string }) {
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
