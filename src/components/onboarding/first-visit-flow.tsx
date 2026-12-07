"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { BellRing, Coins, HeartHandshake, Loader2, Sparkles, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DecisionDeck, MatchBanner, type DeckMatch } from "@/components/suggestions/decision-deck";
import { PushSetupFlow } from "@/components/shared/push-setup";
import { useDashboardData } from "@/contexts/dashboard-context";
import { forViewer } from "@/lib/gendered-copy";
import { firstVisitOrder, uniqueById } from "@/lib/first-visit";
import type { OpenFeedItem } from "@/lib/suggestions/feed-types";
import { arabicCount, cn } from "@/lib/utils";

type Step = "intro" | "cards" | "notify";

const FREE_CREDITS = { one: "رصيد واحد مجاني", two: "رصيدان مجانيان", few: "أرصدة مجانية", many: "رصيداً مجانياً" };
const CREDITS_LEFT = { one: "رصيد واحد", two: "رصيدان", few: "أرصدة", many: "رصيداً" };

/**
 * «ابدأ نصيبك» (switch `first_visit_flow`): full screen, once after the setup. Three short slides, then the member's
 * cards one at a time (someone who already said «مهتم» first, then people active recently) with «مهتم» / «لا» and a
 * credit counter (`DecisionDeck`), then the notifications step. «لاحقاً» always leads home. Every rule (credits,
 * guardian, consent, paywall) is the server's `/decide`.
 */
export function FirstVisitFlow() {
  const router = useRouter();
  const { profile, counts, loading } = useDashboardData();
  const gender = (profile?.gender as string | undefined) ?? null;
  const v = useCallback((m: string, f: string) => forViewer(gender, m, f), [gender]);
  const enabled = !!counts.flags.firstVisitFlow && !!counts.flags.creditOnInterest;

  const [step, setStep] = useState<Step>("intro");
  const [slide, setSlide] = useState(0);
  const [cards, setCards] = useState<OpenFeedItem[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [credits, setCredits] = useState<number | null>(null);
  const [sent, setSent] = useState(0);
  const [matched, setMatched] = useState<DeckMatch | null>(null);
  const [loadTry, setLoadTry] = useState(0);

  const balance = credits ?? counts.credits ?? 0;
  const free = (item: OpenFeedItem | null) => !!item && !!counts.flags.freeInterestReply && !!item.likedYou;

  // Switch off (or no credit on interest): the usual suggestions page
  useEffect(() => {
    if (!loading && !enabled) router.replace("/dashboard/suggestions");
  }, [loading, enabled, router]);

  // The cards load while the member reads the slides; «إعادة المحاولة» bumps `loadTry`
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    // «مهتمون بالتحدث معك» first (a «مهتم» there is a match at once), then «الجديد» with the top-up
    Promise.all([
      fetch("/api/suggestions/feed?tab=interested&page=1").then((r) => (r.ok ? r.json() : Promise.reject(r.status))),
      fetch("/api/suggestions/feed?tab=new&page=1&topup=1").then((r) => (r.ok ? r.json() : Promise.reject(r.status))),
    ])
      .then(([liked, fresh]) => {
        if (cancelled) return;
        const all = uniqueById<OpenFeedItem>([...(liked.items ?? []), ...(fresh.items ?? [])]).filter((i) => i.kind === "mutual");
        setCards(firstVisitOrder(all));
      })
      .catch(() => {
        if (!cancelled) setLoadFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, loadTry]);

  const current = cards?.[0] ?? null;
  // Nothing more to do here: no card left, or no credit for a «مهتم» that costs one → the notifications step
  const outOfCredits = balance <= 0 && !free(current);
  const view: Step = step === "cards" && cards && (cards.length === 0 || outOfCredits) ? "notify" : step;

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
          {view === "cards" && (
            <span className="inline-flex items-center gap-1 rounded-full border border-accent/40 bg-accent/10 px-3 py-1 text-sm font-bold tabular-nums">
              <Coins className="size-4" aria-hidden />
              {`باقي ${arabicCount(balance, CREDITS_LEFT)}`}
            </span>
          )}
          {later}
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-md flex-1 flex-col px-4 py-6">
        {view === "intro" && (
          <IntroSlides
            slides={slides}
            index={slide}
            onNext={() => (slide < slides.length - 1 ? setSlide(slide + 1) : setStep("cards"))}
            onSkip={() => setStep("cards")}
            lastLabel={v("ابدأ باقتراحاتك", "ابدئي باقتراحاتكِ")}
          />
        )}

        {view === "cards" && (
          <div className="flex flex-1 flex-col gap-4">
            {matched && <MatchBanner name={matched.name} href={matched.href} />}
            {loadFailed ? (
              <div className="space-y-3 py-10 text-center">
                <p className="text-muted-foreground">تعذّر تحميل اقتراحاتك.</p>
                <Button onClick={() => { setLoadFailed(false); setLoadTry((n) => n + 1); }}>إعادة المحاولة</Button>
              </div>
            ) : !cards ? (
              <div className="flex flex-1 items-center justify-center py-16">
                <Loader2 className="size-6 animate-spin text-muted-foreground" aria-label="جارٍ التحميل" />
              </div>
            ) : current ? (
              <DecisionDeck
                current={current}
                credits={balance}
                onCredits={setCredits}
                onDone={(item) => setCards((prev) => (prev ? prev.filter((i) => i.id !== item.id) : prev))}
                onAnswered={({ interested, match }) => {
                  if (interested) setSent((n) => n + 1);
                  if (match) setMatched(match);
                }}
                stickyActions
                className="flex-1"
              />
            ) : null}
          </div>
        )}

        {view === "notify" && (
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
