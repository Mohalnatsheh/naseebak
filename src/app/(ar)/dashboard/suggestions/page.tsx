"use client";

import { useState, useEffect, useEffectEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  Loader2,
  Sparkles,
  HeartHandshake,
  X,
  GraduationCap,
  Search,
  Star,
  AlertCircle,
  User,
  ArrowLeft,
  Send,
  Clock,
  Eye,
  Heart,
  Cigarette,
  Moon,
  Flag,
  ChevronLeft,
  ChevronRight,
  MoreVertical,
  ShieldAlert,
  Ban,
  CreditCard,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { SUGGESTIONS_MIN_COMPLETENESS, missingSetupSteps, qualifiesForSuggestions as qualifiesForSuggestionsGate } from "@/lib/profile-completeness";
import { CardSkeleton, PersonCard } from "@/components/shared/person-card";
import { LoadError } from "@/components/shared/load-error";
import { ConfirmActionDialog } from "@/components/intro/confirm-action-dialog";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { blockConfirmText, forViewer } from "@/lib/gendered-copy";
import { trackEvent } from "@/lib/analytics";
import { useDashboardData } from "@/contexts/dashboard-context";
import { formatDate } from "@/lib/countries";
import { describeOption, nationalityLabel, oppositeGender, religionFact } from "@/lib/profile-options";
import { religionOf, type ReligionProfile } from "@/lib/profile-religion";
import { CandidateDetails } from "@/components/suggestions/candidate-details";
import { MutualSuggestionsView } from "@/components/suggestions/mutual-suggestions-view";
import { rechargeToContinue } from "@/components/suggestions/interest-dialog";
import type { SuggestEmptyReason } from "@/lib/matching/auto-suggest";
import { PageHeader } from "@/components/shared/page-header";
import { sharedGet } from "@/lib/shared-get";

interface Suggestion {
  id: string;
  compatibilityScore: number;
  isManual: boolean;
  candidate: {
    id: string;
    firstName: string;
    /** The server's tiny pre-blurred copy of their main photo, for the locked avatar (or null) */
    photoPreview?: string | null;
    isVerified?: boolean;
    age: number | null;
    city: string | null;
    area: string | null;
    nationality: string | null;
    education: string | null;
    fieldOfStudy: string | null;
    job: string | null;
    incomeRange: string | null;
    height: number | null;
    weight: number | null;
    skinColor: string | null;
    maritalStatus: string | null;
    childrenCount: number;
    religiosity: string | null;
    /** «الديانة»: null while `religion_enabled` is off */
    religion?: string | null;
    sect?: string | null;
    smokingStatus: string | null;
    aboutMe: string | null;
    hobbies: string | null;
    interests: string | null;
    lifestyle: string | null;
    beard: boolean | null;
    hijab: boolean | null;
    niqab?: boolean | null;
    tribe: string | null;
    familyOriginArea: string | null;
    numberOfSiblings: number | null;
    housingType: string | null;
    cookingAbility: string | null;
    drivingLicense: boolean | null;
    willingToRelocate: string | null;
    familyValues: string | null;
  };
}

interface Interest {
  id: string;
  suggestionId: string | null;
  compatibilityScore: number;
  receivedAt: string;
  candidate: {
    id: string;
    firstName: string;
    photoPreview?: string | null;
    isVerified?: boolean;
    age: number | null;
    city: string | null;
    area: string | null;
    nationality: string | null;
    education: string | null;
    fieldOfStudy: string | null;
    job: string | null;
    incomeRange: string | null;
    height: number | null;
    weight: number | null;
    skinColor: string | null;
    maritalStatus: string | null;
    childrenCount: number;
    religiosity: string | null;
    /** «الديانة»: null while `religion_enabled` is off */
    religion?: string | null;
    sect?: string | null;
    smokingStatus: string | null;
    aboutMe: string | null;
    hobbies: string | null;
    interests: string | null;
    lifestyle: string | null;
    hijab: boolean | null;
    niqab?: boolean | null;
    beard: boolean | null;
    tribe: string | null;
    familyOriginArea: string | null;
    numberOfSiblings: number | null;
    housingType: string | null;
    cookingAbility: string | null;
    drivingLicense: boolean | null;
    willingToRelocate: string | null;
    familyValues: string | null;
  };
}

interface SentRequest {
  id: string;
  status: "waiting" | "seen" | "matched";
  sentAt: string;
  candidate: {
    firstName: string;
    /** null on a matched row (the server sends none) */
    photoPreview?: string | null;
    isVerified?: boolean;
    age: number | null;
    city: string | null;
    education: string | null;
    job: string | null;
  };
}

const STATUS_CONFIG = {
  waiting: {
    label: "بانتظار الاطلاع",
    className: "bg-amber-100 text-amber-700 border-amber-200/60",
    icon: Clock,
  },
  seen: {
    label: "تم الاطلاع",
    className: "bg-primary/10 text-primary border-primary/20",
    icon: Eye,
  },
  matched: {
    label: "توافق متبادل",
    className: "bg-emerald-100 text-emerald-700 border-emerald-200/60",
    icon: Heart,
  },
} as const;

export default function SuggestionsPage() {
  // New cycle: suggestions are free, so no "out of credits" banner here
  const router = useRouter();
  const { counts: cycleCounts, profile: me, loading: switchesLoading, country, countsFailed, refreshUnread } = useDashboardData();
  const [retryingCounts, setRetryingCounts] = useState(false);
  const perRequestCredits = cycleCounts.flags.introRequests;
  // Shared suggestions (QA WM-07): the view is decided from the switches the dashboard already has. No legacy
  // /api/suggestions call first: the shared view's own first feed request tops up (`topup=1`) and says why it's empty.
  const sharedFeed = !!cycleCounts.flags.mutualSuggestions;
  // Candidates are the other gender: describe their options in third person
  const partnerGender = oppositeGender(me?.gender);
  const viewerReligion = religionOf(me?.profile as ReligionProfile | null | undefined);
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const [credits, setCredits] = useState<number | null>(null);
  // Simultaneous suggestions flow: the API says so, and the page shows the two-tab view instead
  const [mutualView, setMutualView] = useState(false);
  // Credit on interest (from /api/suggestions): "مهتم" costs 1 credit; chat switch for the dialog
  const [cycleInfo, setCycleInfo] = useState({ creditOnInterest: false, freeInterestReply: false, noInterestRefund: false, chatEnabled: true });
  // Legacy like / accept are the "مهتم" here: 1 credit each with credit on interest on
  const creditGate = !!cycleCounts.flags.creditOnInterest;
  const interestLocked = creditGate && credits === 0;
  // Why the "new" tab may be empty (weekly cap / nobody fits / pending), from page 1 of /api/suggestions
  const [emptyInfo, setEmptyInfo] = useState<{ reason: SuggestEmptyReason | null; nextAt: string | null }>({ reason: null, nextAt: null });
  const [interests, setInterests] = useState<Interest[]>([]);
  const [sentRequests, setSentRequests] = useState<SentRequest[]>([]);
  const [loading, setLoading] = useState(true);
  const [sentLoading, setSentLoading] = useState(false);
  const [interestsLoading, setInterestsLoading] = useState(false);
  const [acting, setActing] = useState<string | null>(null);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [accountComplete, setAccountComplete] = useState<boolean | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [completionPercent, setCompletionPercent] = useState<number>(0);
  const [incompleteSections, setIncompleteSections] = useState<string[]>([]);
  const [activeTab, setActiveTab] = useState<"new" | "sent" | "interests">("new");
  const [sugPage, setSugPage] = useState(1);
  const [sugTotalPages, setSugTotalPages] = useState(1);
  const [sentPage, setSentPage] = useState(1);
  const [sentTotalPages, setSentTotalPages] = useState(1);
  const [intPage, setIntPage] = useState(1);
  const [intTotalPages, setIntTotalPages] = useState(1);
  const [expandedCards, setExpandedCards] = useState<Set<string>>(new Set());
  const [blockFor, setBlockFor] = useState<{ userId: string; name: string; cardId: string; tab: "suggestion" | "interest" } | null>(null);
  const [blocking, setBlocking] = useState(false);
  const [reportDialog, setReportDialog] = useState<{ userId: string; name: string } | null>(null);
  const [reportReason, setReportReason] = useState("FAKE_PROFILE");
  const [reportDetails, setReportDetails] = useState("");
  const [reportSubmitting, setReportSubmitting] = useState(false);

  async function handleBlock(userId: string, cardId: string, tab: "suggestion" | "interest") {
    setBlocking(true);
    try {
      const res = await fetch("/api/blocks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ blockedId: userId }),
      });
      if (res.ok) {
        if (tab === "suggestion") {
          setSuggestions((prev) => prev.filter((s) => s.id !== cardId));
        } else {
          setInterests((prev) => prev.filter((i) => i.id !== cardId));
        }
        toast.success("تم الحظر");
        setBlockFor(null);
      } else {
        toast.error("تعذّر الحظر، يمكنك المحاولة مرة أخرى");
      }
    } catch (err) {
      console.error(err);
      toast.error("تعذّر الحظر، يمكنك المحاولة مرة أخرى");
    } finally {
      setBlocking(false);
    }
  }

  async function handleReportSubmit() {
    if (!reportDialog) return;
    setReportSubmitting(true);
    try {
      const res = await fetch("/api/reports", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          reportedId: reportDialog.userId,
          reason: reportReason,
          details: reportDetails || undefined,
        }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        toast.error(data.error || "تعذّر إرسال البلاغ");
        return;
      }
      toast.success("تم إرسال البلاغ. سيراجعه فريق نصيبك.");
      setReportDialog(null);
      setReportReason("FAKE_PROFILE");
      setReportDetails("");
    } catch (err) {
      console.error(err);
      toast.error("تعذّر إرسال البلاغ");
    } finally {
      setReportSubmitting(false);
    }
  }

  // Page 1 load from the effect below, with the current page (not a reason to re-run it)
  const loadSuggestions = useEffectEvent((started?: Promise<Response>) => fetchSuggestions(undefined, started));
  const startSuggestions = useEffectEvent(() => fetch(`/api/suggestions?page=${sugPage}`));

  useEffect(() => {
    // Wait for the switches: the gate (and its copy) differs per mode
    if (switchesLoading) return;
    async function init() {
      setLoadFailed(false);
      // The list starts together with the profile, not after it (QA WM-07: one round instead of two); with shared
      // suggestions there is no legacy list at all
      const suggestionsReq = sharedFeed ? null : startSuggestions();
      suggestionsReq?.catch(() => {});
      try {
        const res = await sharedGet("/api/profile");
        if (!res.ok) throw new Error(`profile ${res.status}`);
        const data = await res.json();
        const total = data.completeness?.total ?? 0;
        setCompletionPercent(total);

        // Collect incomplete section labels (new cycle: only the required setup steps still empty)
        const missing: string[] = [];
        if (perRequestCredits) {
          missing.push(...missingSetupSteps(data.user ?? {}).map((s) => s.label));
        } else if (data.completeness?.sections) {
          for (const s of data.completeness.sections) {
            if (s.percentage < 100) missing.push(s.label);
          }
        }
        setIncompleteSections(missing);

        setAccountComplete(
          qualifiesForSuggestionsGate({
            completenessTotal: total,
            isComplete: !!data.user?.profile?.isComplete,
            newCycle: perRequestCredits,
          })
        );

        if (suggestionsReq) await loadSuggestions(suggestionsReq);
        else setLoading(false);
      } catch {
        // A failed load is not an incomplete profile: show an error with retry
        setLoadFailed(true);
        setLoading(false);
      }
    }
    init();
    // Re-check once the new-cycle switches arrive (the gate differs per mode)
  }, [perRequestCredits, sharedFeed, switchesLoading, reloadKey]);

  async function fetchSuggestions(p = sugPage, started?: Promise<Response>) {
    try {
      const res = await (started ?? fetch(`/api/suggestions?page=${p}`));
      if (!res.ok) throw new Error(`suggestions ${res.status}`);
      const data = await res.json();
      if (data.mutualView) {
        setCycleInfo({ creditOnInterest: !!data.creditOnInterest, freeInterestReply: !!data.freeInterestReply, noInterestRefund: !!data.noInterestRefund, chatEnabled: data.chatEnabled !== false });
        setMutualView(true);
      }
      if (p === 1) setEmptyInfo({ reason: data.emptyReason ?? null, nextAt: data.nextSuggestionsAt ?? null });
      setSuggestions(data.suggestions || []);
      setSugTotalPages(data.totalPages || 1);
      if (typeof data.credits === "number") setCredits(data.credits);
    } catch (err) {
      console.error(err);
      setLoadFailed(true);
    } finally {
      setLoading(false);
    }
  }

  async function fetchSentRequests(p = sentPage) {
    setSentLoading(true);
    try {
      const res = await fetch(`/api/suggestions/sent?page=${p}`);
      const data = await res.json();
      setSentRequests(data.sentRequests || []);
      setSentTotalPages(data.totalPages || 1);
    } catch (err) {
      console.error(err);
      toast.error("تعذّر تحميل الطلبات، يمكنك المحاولة مرة أخرى");
    } finally {
      setSentLoading(false);
    }
  }

  async function fetchInterests(p = intPage) {
    setInterestsLoading(true);
    try {
      const res = await fetch(`/api/interests/received?page=${p}`);
      const data = await res.json();
      setInterests(data.interests || []);
      setIntTotalPages(data.totalPages || 1);
    } catch (err) {
      console.error(err);
      toast.error("تعذّر تحميل الطلبات، يمكنك المحاولة مرة أخرى");
    } finally {
      setInterestsLoading(false);
    }
  }

  function handleTabChange(tab: "new" | "sent" | "interests") {
    setActiveTab(tab);
    if (tab === "sent") {
      fetchSentRequests(sentPage);
    }
    if (tab === "interests") {
      fetchInterests(intPage);
    }
  }

  function toggleExpand(id: string) {
    setExpandedCards((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function handleInterestAction(id: string, action: "accept" | "reject") {
    setActing(id);
    try {
      const res = await fetch(`/api/interests/${id}/${action}`, { method: "POST" });
      const data = await res.json();
      if (data.code === "NO_CREDITS") setCredits(0);
      else if (!res.ok) toast.error(data.error || "تعذّر حفظ قرارك");

      if (res.ok) {
        if (creditGate && action === "accept") setCredits((c) => Math.max(0, (c ?? 1) - 1));
        trackEvent("interest_response", { response: action, mutual_match: !!data.match });
        setRemovingId(id);
        setTimeout(() => {
          setInterests((prev) => prev.filter((i) => i.id !== id));
          setRemovingId(null);
        }, 400);
        if (data.match) {
toast.success("تهانينا! لديك توافق متبادل!", {
            action: { label: "عرض التوافق", onClick: () => router.push("/dashboard/matches") },
          });
        }
      }
    } catch (err) {
      console.error(err);
      toast.error("تعذّر حفظ قرارك، يمكنك التحقق من الاتصال والمحاولة مرة أخرى");
    } finally {
      setActing(null);
    }
  }

  async function handleAction(id: string, action: "like" | "reject") {
    setActing(id);
    try {
      const res = await fetch(`/api/suggestions/${id}/${action}`, { method: "POST" });
      const data = await res.json();
      if (data.code === "NO_CREDITS") setCredits(0);
      else if (!res.ok) toast.error(data.error || "تعذّر حفظ قرارك");

      if (res.ok) {
        if (creditGate && action === "like") setCredits((c) => Math.max(0, (c ?? 1) - 1));
        trackEvent("suggestion_response", { response: action === "like" ? "accept" : "reject", mutual_match: !!data.match });
        setRemovingId(id);
        setTimeout(() => {
          setSuggestions((prev) => prev.filter((s) => s.id !== id));
          setRemovingId(null);
        }, 400);
        if (action === "like") {
          fetchSentRequests();
        }
        if (data.match) {
toast.success("تهانينا! لديك توافق متبادل!", {
            action: { label: "عرض التوافق", onClick: () => router.push("/dashboard/matches") },
          });
        }
      }
    } catch (err) {
      console.error(err);
      toast.error("تعذّر حفظ قرارك، يمكنك التحقق من الاتصال والمحاولة مرة أخرى");
    } finally {
      setActing(null);
    }
  }

  // The switches never loaded (as on home, QA WA-02): `cycleCounts` holds the switches-off defaults, so the page would
  // apply the older flow's 50% gate and wording. Say so with a retry instead.
  if (!switchesLoading && countsFailed) {
    return (
      <div className="py-8">
        <LoadError
          message="تعذّر تحميل الاقتراحات. يمكنك التحقق من الاتصال والمحاولة مرة أخرى."
          onRetry={
            retryingCounts
              ? undefined
              : () => {
                  setRetryingCounts(true);
                  refreshUnread().finally(() => setRetryingCounts(false));
                }
          }
        />
      </div>
    );
  }

  if (loading) {
    return (
      // The title and cards' shapes while the page decides what to show (P3: skeletons like the new card)
      <div role="status" className="min-h-[70vh] space-y-5">
        <span className="sr-only">جاري تحميل الاقتراحات...</span>
        <div className="h-16 w-64 animate-pulse rounded-2xl bg-primary/10" aria-hidden />
        <div className="h-12 animate-pulse rounded-2xl bg-muted/60" aria-hidden />
        <div className="grid gap-4 lg:grid-cols-2">
          <CardSkeleton />
          <CardSkeleton />
        </div>
      </div>
    );
  }

  if (loadFailed) {
    return (
      <div className="py-8">
        <LoadError
          message="تعذّر تحميل الاقتراحات. يمكنك التحقق من الاتصال والمحاولة مرة أخرى."
          onRetry={() => {
            setLoading(true);
            setReloadKey((k) => k + 1);
          }}
        />
      </div>
    );
  }

  if (accountComplete === false) {
    return (
      <div className="space-y-6 pb-8">
        <Card className="relative overflow-hidden border-accent/40 bg-gradient-to-l from-accent/10 via-accent/5 to-transparent shadow-md">
          <div className="absolute top-0 right-0 h-32 w-32 rounded-full bg-accent/10 blur-2xl translate-x-8 -translate-y-8" />
          <CardContent className="pt-8 pb-8 text-center space-y-5">
            <div className="flex h-16 w-16 mx-auto items-center justify-center rounded-2xl bg-accent/15 border border-accent/20">
              <AlertCircle className="h-8 w-8 text-accent-foreground" />
            </div>
            <div className="space-y-2">
              <h1 className="text-lg font-bold text-foreground">{forViewer(me?.gender, "أكمل حسابك لتلقي الاقتراحات", "أكملي حسابكِ لتلقي الاقتراحات")}</h1>
              <p className="text-sm text-muted-foreground max-w-sm mx-auto leading-relaxed">
                {perRequestCredits ? (
                  incompleteSections.length === 0 ? (
                    "بياناتك مكتملة، بقي الضغط على «حفظ الملف الشخصي» في آخر خطوة لتبدأ اقتراحاتك."
                  ) : (
                    "لن تصلك اقتراحات قبل إكمال هذه الخطوات المطلوبة في إعداد ملفك:"
                  )
                ) : (
                  <>
                    يجب إكمال ملفك الشخصي بنسبة {SUGGESTIONS_MIN_COMPLETENESS}% على الأقل قبل البدء في تلقي اقتراحات التوافق. نسبة الاكتمال الحالية: <span className="font-bold text-accent-foreground">{completionPercent}%</span>
                  </>
                )}
              </p>
            </div>
            {incompleteSections.length > 0 && (
              <div className="flex flex-wrap items-center justify-center gap-2 max-w-sm mx-auto">
                {incompleteSections.map((label) => (
                  <span
                    key={label}
                    className="inline-flex items-center rounded-full bg-accent/10 border border-accent/20 px-3 py-1 text-xs font-medium text-accent-foreground"
                  >
                    {label}
                  </span>
                ))}
              </div>
            )}
            <Button asChild className="rounded-xl font-semibold">
              <Link href="/dashboard/profile/setup">
                متابعة إعداد الملف
                <ArrowLeft className="h-4 w-4 ms-2" />
              </Link>
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  if (sharedFeed) {
    return (
      <MutualSuggestionsView
        topUpOnOpen
        creditOnInterest={!!cycleCounts.flags.creditOnInterest}
        freeInterestReply={!!cycleCounts.flags.freeInterestReply}
        noInterestRefund={!!cycleCounts.flags.noInterestRefund}
        chatEnabled={cycleCounts.flags.chat !== false}
        credits={cycleCounts.credits ?? me?.matchCredits ?? 0}
      />
    );
  }

  if (mutualView) {
    return (
      <MutualSuggestionsView
        emptyReason={emptyInfo.reason}
        nextSuggestionsAt={emptyInfo.nextAt}
        creditOnInterest={cycleInfo.creditOnInterest}
        freeInterestReply={cycleInfo.freeInterestReply}
        noInterestRefund={cycleInfo.noInterestRefund}
        chatEnabled={cycleInfo.chatEnabled}
        credits={credits ?? 0}
      />
    );
  }

  /** Credit on interest: cost hint, or a recharge link at 0 (the "مهتم" button is disabled then) */
  const creditHint = creditGate ? (
    interestLocked ? (
      <p className="mb-3 text-xs">
        <Link href="/dashboard/payments" className="font-semibold text-amber-800 underline underline-offset-4">
          {rechargeToContinue(me?.gender === "FEMALE")}
        </Link>
      </p>
    ) : (
      <p className="mb-3 text-xs text-muted-foreground">مهتم يستخدم رصيداً واحداً — رصيدك {credits ?? 0}</p>
    )
  ) : null;

  return (
    <div className="space-y-8 pb-8">
      <PageHeader
        icon={Sparkles}
        title="الاقتراحات"
        count={
          activeTab === "new"
            ? suggestions.length
            : activeTab === "sent"
              ? sentRequests.length
              : interests.length
        }
        description={
          activeTab === "new"
            ? "اقتراحات التوافق بناءً على ملفك الشخصي واختبار الشخصية"
            : activeTab === "sent"
              ? "تتبع حالة طلبات الاهتمام التي أرسلتها"
              : "أشخاص أبدوا اهتماماً بملفك الشخصي"
        }
      />

      {/* Tab Toggle — 3 tabs */}
      <div className="flex gap-1 p-1 rounded-xl bg-muted/50 border border-border/50">
        <button
          onClick={() => handleTabChange("new")}
          className={`flex-1 flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-lg text-sm font-semibold transition-all duration-200 ${
            activeTab === "new"
              ? "bg-card text-foreground shadow-sm border border-border/50"
              : "text-muted-foreground hover:text-foreground"
          }`}
        >
          <Sparkles className="h-4 w-4" />
          <span className="hidden sm:inline">اقتراحات جديدة</span>
          <span className="sm:hidden">اقتراحات</span>
          {suggestions.length > 0 && (
            <span className={`inline-flex items-center justify-center h-5 min-w-5 px-1.5 rounded-full text-caption font-bold ${
              activeTab === "new" ? "bg-primary text-primary-foreground" : "bg-muted-foreground/20 text-muted-foreground"
            }`}>
              {suggestions.length}
            </span>
          )}
        </button>
        <button
          onClick={() => handleTabChange("sent")}
          className={`flex-1 flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-lg text-sm font-semibold transition-all duration-200 ${
            activeTab === "sent"
              ? "bg-card text-foreground shadow-sm border border-border/50"
              : "text-muted-foreground hover:text-foreground"
          }`}
        >
          <Send className="h-4 w-4" />
          <span className="hidden sm:inline">الطلبات المرسلة</span>
          <span className="sm:hidden">المرسلة</span>
          {sentRequests.length > 0 && (
            <span className={`inline-flex items-center justify-center h-5 min-w-5 px-1.5 rounded-full text-caption font-bold ${
              activeTab === "sent" ? "bg-primary text-primary-foreground" : "bg-muted-foreground/20 text-muted-foreground"
            }`}>
              {sentRequests.length}
            </span>
          )}
        </button>
        <button
          onClick={() => handleTabChange("interests")}
          className={`flex-1 flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-lg text-sm font-semibold transition-all duration-200 ${
            activeTab === "interests"
              ? "bg-card text-foreground shadow-sm border border-border/50"
              : "text-muted-foreground hover:text-foreground"
          }`}
        >
          <Heart className="h-4 w-4" />
          <span className="hidden sm:inline">طلبات الاهتمام</span>
          <span className="sm:hidden">الاهتمام</span>
          {interests.length > 0 && (
            <span className={`inline-flex items-center justify-center h-5 min-w-5 px-1.5 rounded-full text-caption font-bold ${
              activeTab === "interests" ? "bg-primary text-primary-foreground" : "bg-primary/20 text-primary"
            }`}>
              {interests.length}
            </span>
          )}
        </button>
      </div>

      {/* New Suggestions Tab */}
      {activeTab === "new" && (
        <>
          {credits === 0 && !perRequestCredits && (
            <Card className="border-amber-300/70 bg-gradient-to-l from-amber-50 via-amber-50/60 to-transparent">
              <CardContent className="py-4 flex flex-col sm:flex-row sm:items-center gap-3">
                <div className="flex items-center gap-3 flex-1 min-w-0">
                  <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-amber-100 border border-amber-200 text-amber-700">
                    <CreditCard className="h-5 w-5" />
                  </div>
                  <div className="min-w-0">
                    <h2 className="font-bold text-amber-900 text-sm sm:text-base">انتهى رصيد اقتراحاتك</h2>
                    <p className="text-xs text-amber-800/80 mt-0.5 leading-relaxed">
                      لن تصلك اقتراحات جديدة حتى تشحن رصيدك. كل اقتراح يستخدم رصيداً واحداً.
                    </p>
                  </div>
                </div>
                <Button asChild className="shrink-0 rounded-xl font-bold">
                  <Link href="/dashboard/payments">
                    اشحن رصيدك
                    <ChevronLeft className="h-4 w-4 ms-1" />
                  </Link>
                </Button>
              </CardContent>
            </Card>
          )}
          {suggestions.length === 0 ? (
            <Card className="border-dashed border-2 border-muted-foreground/20 bg-gradient-to-b from-card to-muted/30">
              <CardContent className="text-center py-16 md:py-20 space-y-5">
                <div className="relative mx-auto w-24 h-24">
                  <div className="absolute inset-0 bg-gradient-to-br from-primary/10 to-accent/10 rounded-full" />
                  <div className="relative h-24 w-24 rounded-full bg-gradient-to-br from-primary/5 to-accent/5 flex items-center justify-center border-2 border-dashed border-muted-foreground/20">
                    <Search className="h-10 w-10 text-muted-foreground/40" />
                  </div>
                </div>
                <div className="space-y-2">
                  <h2 className="font-semibold text-lg text-foreground">نبحث لك عن اقتراحات مناسبة</h2>
                  <p className="text-sm text-muted-foreground max-w-xs mx-auto leading-relaxed">
                    لا توجد اقتراحات جديدة الآن. سنرسل لك إشعاراً فور وصول اقتراح يناسبك، وإكمال ملفك واختبار الشخصية يجعل الاقتراحات أدق.
                  </p>
                </div>
                <div className="flex items-center justify-center gap-1.5 text-xs text-muted-foreground pt-2">
                  <Sparkles className="h-3.5 w-3.5" />
                  <span>يتم تحديث الاقتراحات بشكل دوري</span>
                </div>
              </CardContent>
            </Card>
          ) : (
            <div className="space-y-6">
              {suggestions.map((s, index) => {
                const score = Math.round(s.compatibilityScore);
                const isRemoving = removingId === s.id;
                const isExpanded = expandedCards.has(s.id);
                const c = s.candidate;

                return (
                  <div
                    key={s.id}
                    className="transition-all duration-400"
                    style={{
                      opacity: isRemoving ? 0 : 1,
                      transform: isRemoving ? "scale(0.95) translateY(-10px)" : "none",
                      animation: `fadeSlideIn 0.5s ease-out ${index * 0.1}s both`,
                    }}
                  >
                    <PersonCard
                      name={c.firstName}
                      verified={c.isVerified}
                      age={c.age}
                      city={c.city}
                      area={c.area}
                      job={c.job && describeOption("job", c.job, partnerGender)}
                      score={score}
                      photoLocked
                      photoPreview={c.photoPreview}
                      avatarMark={
                        s.isManual ? (
                          <span className="h-5 w-5 rounded-full bg-gradient-to-br from-accent to-accent/70 flex items-center justify-center shadow-sm">
                            <Star className="h-2.5 w-2.5 text-white fill-white" aria-hidden="true" />
                          </span>
                        ) : undefined
                      }
                      badges={
                        s.isManual ? (
                          <Badge className="bg-gradient-to-l from-accent/20 to-accent/10 text-accent-foreground border border-accent/20 text-xs px-2 py-0">
                            اقتراح الإدارة
                          </Badge>
                        ) : undefined
                      }
                      tags={[
                        { icon: Moon, label: religionFact(c.religion, viewerReligion, partnerGender) },
                        { icon: User, label: c.maritalStatus && describeOption("maritalStatus", c.maritalStatus, partnerGender) },
                        { icon: GraduationCap, label: c.education },
                        { icon: Moon, label: c.religiosity && describeOption("religiosity", c.religiosity, partnerGender) },
                        { icon: Moon, label: c.sect && describeOption("sect", c.sect, partnerGender) },
                        { icon: Cigarette, label: c.smokingStatus && describeOption("smokingStatus", c.smokingStatus, partnerGender) },
                        { icon: Flag, label: nationalityLabel(c.nationality, partnerGender) },
                      ]}
                      aboutMe={c.aboutMe}
                      expanded={isExpanded}
                      onToggleExpand={() => toggleExpand(s.id)}
                      details={<CandidateDetails c={c} />}
                      actions={
                          <>
                          {creditHint}
                          <div className="flex gap-3">
                            <Button
                              onClick={() => handleAction(s.id, "like")}
                              disabled={acting === s.id || interestLocked}
                              className="flex-1 h-12 bg-gradient-to-l from-primary to-secondary hover:from-secondary hover:to-primary text-primary-foreground shadow-md shadow-primary/20 hover:shadow-lg hover:shadow-primary/30 hover:scale-[1.02] active:scale-[0.98] transition-all duration-200 rounded-xl font-bold text-base"
                            >
                              {acting === s.id ? (
                                <Loader2 className="h-5 w-5 animate-spin" />
                              ) : (
                                <><HeartHandshake className="h-5 w-5 me-2" />{forViewer(me?.gender, "أبدِ اهتماماً", "أبدي اهتماماً")}</>
                              )}
                            </Button>
                            <Button
                              variant="outline"
                              onClick={() => handleAction(s.id, "reject")}
                              disabled={acting === s.id}
                              aria-label="لا"
                              className="h-12 px-5 border-destructive/30 text-destructive/80 hover:bg-destructive/5 hover:text-destructive hover:border-destructive/50 hover:scale-[1.02] active:scale-[0.98] transition-all duration-200 rounded-xl font-bold"
                            >
                              <X className="h-5 w-5" />
                            </Button>
                            {/* Report/Block menu */}
                            <DropdownMenu dir="rtl">
                              <DropdownMenuTrigger asChild>
                                <Button variant="ghost" size="icon" aria-label={`خيارات إضافية: ${c.firstName}`} className="h-12 w-12 rounded-xl">
                                  <MoreVertical className="h-5 w-5" />
                                </Button>
                              </DropdownMenuTrigger>
                              <DropdownMenuContent align="end" className="w-40">
                                <DropdownMenuItem className="min-h-11 gap-2 text-amber-700" onSelect={() => setReportDialog({ userId: c.id, name: c.firstName })}>
                                  <ShieldAlert className="h-4 w-4" />
                                  إبلاغ
                                </DropdownMenuItem>
                                <DropdownMenuItem className="min-h-11 gap-2 text-destructive" onSelect={() => setBlockFor({ userId: c.id, name: c.firstName, cardId: s.id, tab: "suggestion" })}>
                                  <Ban className="h-4 w-4" />
                                  حظر
                                </DropdownMenuItem>
                              </DropdownMenuContent>
                            </DropdownMenu>
                          </div>
                          </>
                      }
                    />
                  </div>
                );
              })}
              {sugTotalPages > 1 && (
                <div className="flex items-center justify-center gap-4 mt-8">
                  <Button variant="outline" size="sm" disabled={sugPage <= 1} onClick={() => { const p = sugPage - 1; setSugPage(p); fetchSuggestions(p); }}>
                    <ChevronRight className="h-4 w-4 me-1" />
                    السابق
                  </Button>
                  <span className="text-sm text-muted-foreground">
                    صفحة {sugPage} من {sugTotalPages}
                  </span>
                  <Button variant="outline" size="sm" disabled={sugPage >= sugTotalPages} onClick={() => { const p = sugPage + 1; setSugPage(p); fetchSuggestions(p); }}>
                    التالي
                    <ChevronLeft className="h-4 w-4 ms-1" />
                  </Button>
                </div>
              )}
            </div>
          )}
        </>
      )}

      {/* Sent Requests Tab */}
      {activeTab === "sent" && (
        <>
          {sentLoading ? (
            <div role="status" className="flex flex-col items-center justify-center py-16 gap-4">
              <div className="relative">
                <div className="h-14 w-14 rounded-full bg-gradient-to-br from-primary/20 to-primary/5 flex items-center justify-center">
                  <Loader2 className="h-7 w-7 animate-spin text-primary" aria-hidden />
                </div>
              </div>
              <p className="text-sm text-muted-foreground">جاري تحميل الطلبات...</p>
            </div>
          ) : sentRequests.length === 0 ? (
            <Card className="border-dashed border-2 border-muted-foreground/20 bg-gradient-to-b from-card to-muted/30">
              <CardContent className="text-center py-16 md:py-20 space-y-5">
                <div className="relative mx-auto w-24 h-24">
                  <div className="absolute inset-0 bg-gradient-to-br from-primary/10 to-accent/10 rounded-full" />
                  <div className="relative h-24 w-24 rounded-full bg-gradient-to-br from-primary/5 to-accent/5 flex items-center justify-center border-2 border-dashed border-muted-foreground/20">
                    <Send className="h-10 w-10 text-muted-foreground/40" />
                  </div>
                </div>
                <div className="space-y-2">
                  <h2 className="font-semibold text-lg text-foreground">لم ترسل أي طلبات بعد</h2>
                  <p className="text-sm text-muted-foreground max-w-xs mx-auto leading-relaxed">
                    عند قبول اقتراح، سيظهر هنا حتى تتمكن من متابعة حالته.
                  </p>
                </div>
              </CardContent>
            </Card>
          ) : (
            <div className="space-y-4">
              {sentRequests.map((req, index) => {
                const config = STATUS_CONFIG[req.status];
                const StatusIcon = config.icon;
                const sentDate = formatDate(req.sentAt, country, {
                  year: "numeric",
                  month: "short",
                  day: "numeric",
                });

                return (
                  <div
                    key={req.id}
                    style={{
                      animation: `fadeSlideIn 0.5s ease-out ${index * 0.08}s both`,
                    }}
                  >
                    <PersonCard
                      compact
                      name={req.candidate.firstName}
                      verified={req.candidate.isVerified}
                      age={req.candidate.age}
                      city={req.candidate.city}
                      job={req.candidate.job && describeOption("job", req.candidate.job, partnerGender)}
                      photoLocked={req.status !== "matched"}
                      photoPreview={req.candidate.photoPreview}
                      tone={req.status === "matched" ? "success" : req.status === "seen" ? "info" : "pending"}
                      badges={
                        <Badge className={`${config.className} border text-caption px-2.5 py-0.5 flex items-center gap-1 flex-shrink-0`}>
                          <StatusIcon className="h-3 w-3" />
                          {config.label}
                        </Badge>
                      }
                      tags={[{ icon: GraduationCap, label: req.candidate.education }]}
                      actions={
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs text-muted-foreground">أُرسل في {sentDate}</span>
                          {req.status === "matched" && (
                            <Link
                              href="/dashboard/matches"
                              className="text-xs font-semibold text-emerald-600 hover:text-emerald-700 transition-colors"
                            >
                              عرض التوافق ←
                            </Link>
                          )}
                        </div>
                      }
                    />
                  </div>
                );
              })}
              {sentTotalPages > 1 && (
                <div className="flex items-center justify-center gap-4 mt-8">
                  <Button variant="outline" size="sm" disabled={sentPage <= 1} onClick={() => { const p = sentPage - 1; setSentPage(p); fetchSentRequests(p); }}>
                    <ChevronRight className="h-4 w-4 me-1" />
                    السابق
                  </Button>
                  <span className="text-sm text-muted-foreground">
                    صفحة {sentPage} من {sentTotalPages}
                  </span>
                  <Button variant="outline" size="sm" disabled={sentPage >= sentTotalPages} onClick={() => { const p = sentPage + 1; setSentPage(p); fetchSentRequests(p); }}>
                    التالي
                    <ChevronLeft className="h-4 w-4 ms-1" />
                  </Button>
                </div>
              )}
            </div>
          )}
        </>
      )}

      {/* Received Interests Tab */}
      {activeTab === "interests" && (
        <>
          {interestsLoading ? (
            <div className="flex flex-col items-center justify-center py-16 gap-4">
              <div className="relative">
                <div className="h-14 w-14 rounded-full bg-gradient-to-br from-primary/20 to-primary/10 flex items-center justify-center">
                  <Loader2 className="h-7 w-7 animate-spin text-primary" />
                </div>
              </div>
              <p className="text-sm text-muted-foreground">جاري تحميل طلبات الاهتمام...</p>
            </div>
          ) : interests.length === 0 ? (
            <Card className="border-dashed border-2 border-muted-foreground/20 bg-gradient-to-b from-card to-muted/30">
              <CardContent className="text-center py-16 md:py-20 space-y-5">
                <div className="relative mx-auto w-24 h-24">
                  <div className="absolute inset-0 bg-gradient-to-br from-primary/10 to-secondary/10 rounded-full" />
                  <div className="relative h-24 w-24 rounded-full bg-gradient-to-br from-primary/5 to-secondary/5 flex items-center justify-center border-2 border-dashed border-primary/20">
                    <Heart className="h-10 w-10 text-muted-foreground/40" />
                  </div>
                </div>
                <div className="space-y-2">
                  <h2 className="font-semibold text-lg text-foreground">لا توجد طلبات اهتمام حالياً</h2>
                  <p className="text-sm text-muted-foreground max-w-xs mx-auto leading-relaxed">
                    سيتم إعلامك عندما يبدي شخص ما اهتماماً بملفك الشخصي. تأكد من إكمال ملفك للحصول على أفضل النتائج.
                  </p>
                </div>
              </CardContent>
            </Card>
          ) : (
            <div className="space-y-6">
              {interests.map((interest, index) => {
                const score = Math.round(interest.compatibilityScore);
                const isRemoving = removingId === interest.id;
                const isExpanded = expandedCards.has(interest.id);
                const c = interest.candidate;

                return (
                  <div
                    key={interest.id}
                    className="transition-all duration-400"
                    style={{
                      opacity: isRemoving ? 0 : 1,
                      transform: isRemoving ? "scale(0.95) translateY(-10px)" : "none",
                      animation: `fadeSlideIn 0.5s ease-out ${index * 0.1}s both`,
                    }}
                  >
                    <PersonCard
                      name={c.firstName}
                      verified={c.isVerified}
                      age={c.age}
                      city={c.city}
                      area={c.area}
                      job={c.job && describeOption("job", c.job, partnerGender)}
                      score={score}
                      photoLocked
                      photoPreview={c.photoPreview}
                      tags={[
                        { icon: Moon, label: religionFact(c.religion, viewerReligion, partnerGender) },
                        { icon: User, label: c.maritalStatus && describeOption("maritalStatus", c.maritalStatus, partnerGender) },
                        { icon: GraduationCap, label: c.education },
                        { icon: Moon, label: c.religiosity && describeOption("religiosity", c.religiosity, partnerGender) },
                        { icon: Moon, label: c.sect && describeOption("sect", c.sect, partnerGender) },
                        { icon: Flag, label: nationalityLabel(c.nationality, partnerGender) },
                      ]}
                      aboutMe={c.aboutMe}
                      expanded={isExpanded}
                      onToggleExpand={() => toggleExpand(interest.id)}
                      details={<CandidateDetails c={c} />}
                      actions={
                          <>
                          {creditHint}
                          <div className="flex gap-3">
                            <Button
                              onClick={() => handleInterestAction(interest.id, "accept")}
                              disabled={acting === interest.id || interestLocked}
                              className="flex-1 h-12 bg-gradient-to-l from-primary to-secondary hover:from-secondary hover:to-primary text-primary-foreground shadow-md shadow-primary/20 hover:shadow-lg hover:shadow-primary/30 hover:scale-[1.02] active:scale-[0.98] transition-all duration-200 rounded-xl font-bold text-base"
                            >
                              {acting === interest.id ? (
                                <Loader2 className="h-5 w-5 animate-spin" />
                              ) : (
                                <><HeartHandshake className="h-5 w-5 me-2" />قبول</>
                              )}
                            </Button>
                            <Button
                              variant="outline"
                              onClick={() => handleInterestAction(interest.id, "reject")}
                              disabled={acting === interest.id}
                              aria-label="رفض"
                              className="h-12 px-5 border-destructive/30 text-destructive/80 hover:bg-destructive/5 hover:text-destructive hover:border-destructive/50 hover:scale-[1.02] active:scale-[0.98] transition-all duration-200 rounded-xl font-bold"
                            >
                              <X className="h-5 w-5" />
                            </Button>
                            {/* Report/Block menu */}
                            <DropdownMenu dir="rtl">
                              <DropdownMenuTrigger asChild>
                                <Button variant="ghost" size="icon" aria-label={`خيارات إضافية: ${c.firstName}`} className="h-12 w-12 rounded-xl">
                                  <MoreVertical className="h-5 w-5" />
                                </Button>
                              </DropdownMenuTrigger>
                              <DropdownMenuContent align="end" className="w-40">
                                <DropdownMenuItem className="min-h-11 gap-2 text-amber-700" onSelect={() => setReportDialog({ userId: c.id, name: c.firstName })}>
                                  <ShieldAlert className="h-4 w-4" />
                                  إبلاغ
                                </DropdownMenuItem>
                                <DropdownMenuItem className="min-h-11 gap-2 text-destructive" onSelect={() => setBlockFor({ userId: c.id, name: c.firstName, cardId: interest.id, tab: "interest" })}>
                                  <Ban className="h-4 w-4" />
                                  حظر
                                </DropdownMenuItem>
                              </DropdownMenuContent>
                            </DropdownMenu>
                          </div>
                          </>
                      }
                    />
                  </div>
                );
              })}
              {intTotalPages > 1 && (
                <div className="flex items-center justify-center gap-4 mt-8">
                  <Button variant="outline" size="sm" disabled={intPage <= 1} onClick={() => { const p = intPage - 1; setIntPage(p); fetchInterests(p); }}>
                    <ChevronRight className="h-4 w-4 me-1" />
                    السابق
                  </Button>
                  <span className="text-sm text-muted-foreground">
                    صفحة {intPage} من {intTotalPages}
                  </span>
                  <Button variant="outline" size="sm" disabled={intPage >= intTotalPages} onClick={() => { const p = intPage + 1; setIntPage(p); fetchInterests(p); }}>
                    التالي
                    <ChevronLeft className="h-4 w-4 ms-1" />
                  </Button>
                </div>
              )}
            </div>
          )}
        </>
      )}

      <ConfirmActionDialog
        open={!!blockFor}
        onOpenChange={(o) => !o && !blocking && setBlockFor(null)}
        title={`حظر ${blockFor?.name ?? ""}؟`}
        description={blockConfirmText(me?.gender)}
        confirmLabel="حظر"
        destructive
        busy={blocking}
        onConfirm={() => blockFor && handleBlock(blockFor.userId, blockFor.cardId, blockFor.tab)}
      />

      {/* Report Dialog */}
      <Dialog open={!!reportDialog} onOpenChange={(o) => !o && !reportSubmitting && setReportDialog(null)}>
        <DialogContent dir="rtl" className="sm:max-w-sm text-start">
          <DialogHeader>
            <DialogTitle>إبلاغ عن {reportDialog?.name}</DialogTitle>
          </DialogHeader>
          <div className="space-y-2">
            <label htmlFor="legacy-report-reason" className="text-sm font-medium text-foreground block">سبب الإبلاغ</label>
            <select
              id="legacy-report-reason"
              value={reportReason}
              onChange={(e) => setReportReason(e.target.value)}
              className="w-full rounded-xl border border-input bg-background px-3 py-2.5 text-sm"
            >
              <option value="FAKE_PROFILE">ملف شخصي مزيف</option>
              <option value="INAPPROPRIATE_CONTENT">محتوى غير لائق</option>
              <option value="HARASSMENT">تحرّش</option>
              <option value="SPAM">رسائل مزعجة</option>
              <option value="OTHER">أخرى</option>
            </select>
          </div>
          <div className="space-y-2">
            <label htmlFor="legacy-report-details" className="text-sm font-medium text-foreground block">تفاصيل إضافية (اختياري)</label>
            <textarea
              id="legacy-report-details"
              value={reportDetails}
              onChange={(e) => setReportDetails(e.target.value)}
              className="w-full rounded-xl border border-input bg-background px-3 py-2.5 text-sm min-h-[80px] resize-none"
              placeholder={forViewer(me?.gender, "أضف تفاصيل إن وجدت...", "أضيفي تفاصيل إن وجدت...")}
            />
          </div>
          <DialogFooter className="gap-2">
            <Button
              onClick={handleReportSubmit}
              disabled={reportSubmitting}
              className="h-11 bg-amber-600 hover:bg-amber-700 text-white rounded-xl"
            >
              {reportSubmitting ? <Loader2 className="h-4 w-4 animate-spin" /> : "إرسال البلاغ"}
            </Button>
            <Button variant="outline" onClick={() => setReportDialog(null)} disabled={reportSubmitting} className="h-11 rounded-xl">
              إلغاء
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Inline keyframes style */}
      <style jsx global>{`
        @keyframes fadeSlideIn {
          from {
            opacity: 0;
            transform: translateY(20px);
          }
          to {
            opacity: 1;
            transform: translateY(0);
          }
        }
      `}</style>
    </div>
  );
}
