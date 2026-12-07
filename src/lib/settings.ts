import { db } from "@/lib/db";
import { DEFAULT_OFFER_TITLE, offerOpenAt, parseOfferDate, parseOfferPercent, type ActiveOffer, type OfferSettings } from "@/lib/payments/offer";

const DEFAULTS: Record<string, string> = {
  registration_open: "true",
  maintenance_mode: "false",
  maintenance_message: "",
  intro_requests_enabled: "false",
  chat_enabled: "false",
  new_suggestions_flow: "false",
  credit_on_interest: "false",
  // «جديدة» order: people active today first, people with 5+ «مهتم» waiting on them last (2026-11-07)
  feed_active_first: "false",
  // «جديدة» starts with up to 3 cards where the other side already said «مهتم» (2026-11-16): 1,179 such cards
  // waited on 298 active women, 130 of whom were deciding other cards and skipping the «مهتمون بك» tab
  liked_first_in_new: "false",
  // New cards only with people seen in the last 3 days (7 before); «جديدة» hides cards with someone away longer (2026-11-16)
  suggest_active_3_days: "false",
  // New cards only when each person is inside the other's age range; under 5 open cards the gap may be filled with
  // out-of-range ones (2026-11-27). Jordan 1–22 Nov: «مهتم» 1.5–3% outside her range, ~24% inside
  respect_age_range: "false",
  // New cards go first to people seen in the last 24 h (2026-11-27): a «مهتم» to someone seen that day became a match
  // 30% of the time for men, 10% one day later
  suggest_today_first: "false",
  // Saudi Arabia while it is small (2026-11-08): no score minimum for Saudi members. «شروط أساسية» still apply
  sa_relaxed_matching: "false",
  // Lebanon, same as Saudi Arabia (2026-11-10): no score minimum for Lebanese members. «شروط أساسية» still apply
  lb_relaxed_matching: "false",
  // Answering a «مهتم» with «مهتم» costs no credit; the first «مهتم» still does (2026-11-08)
  free_interest_reply: "false",
  // At 0 credits «مهتم» stays tappable and opens the «انتهى رصيدك» step, for members who can buy (2026-11-11)
  interest_paywall: "false",
  // A «مهتم» the other side never answered gives its credit back (2026-12-07 switch, owner). Off = a «مهتم» charged
  // while off is never refunded, in any case; charges made while on keep their refund (ledger note NO_REFUND_NOTE)
  interest_refund_enabled: "true",
  // «ابدأ نصيبك»: once, right after the setup, new members go through how it works and their first cards (2026-12-07)
  first_visit_flow: "false",
  // New cards go first to people with no match yet, then no open chat (2026-12-07): a woman with no match yet turned a
  // man's «مهتم» into a match ≈53% of the time, with an open chat ≈45%
  suggest_unmatched_first: "false",
  // Home «مهتمون بك» as a one-card-at-a-time deck with «مهتم» / «لا» (website, 2026-12-07)
  home_waiting_deck: "false",
  // Pro membership: gates new sales and offers only, never what a member already paid for
  pro_enabled: "false",
  // Pro members delete a message or clear a chat (hidden from members, never erased)
  chat_delete_enabled: "false",
  // WhatsApp-style chat layout on the website (2026-11-13), off = today's chat
  chat_whatsapp_layout: "false",
  // Redesigned sign-in, sign-up and profile edit pages on the website (off = today's pages)
  auth_profile_redesign: "false",
  // «الديانة» field: asked, shown and stored only while on. The pair rule in matching applies either way
  religion_enabled: "false",
  // Jordan charged in JOD instead of USD for new purchases (2026-11-11). Open checkouts and Pro subscriptions keep theirs
  jod_charging: "false",
  // Blurred 16 px photo preview on locked avatars before a match (2026-11-14). Default on; off = every payload sends null
  photo_blur_preview: "true",
  // Home + suggestions redesign (2026-11-13). Off = the current home and suggestion cards
  dashboard_redesign: "false",
  // Sale offer (2026-11-13): +percent% credits on purchases and the first Pro payment inside the window. 0 = off
  offer_bonus_percent: "0",
  offer_starts_at: "",
  offer_ends_at: "",
  offer_title: "",
  engagement_polls_enabled: "false",
  poll_round_days: "3",
  poll_reward_credits: "1",
  // Notice SMS (match, interest, reminders, chat). Off since 2026-10-29 (owner): SMS only for sign-in codes
  sms_notices_enabled: "false",
  // Arabic payment page (Stripe Payment Element on naseebak.com/pay) instead of Stripe Checkout: off | test | all
  arabic_checkout: "off",
};

const cache = new Map<string, { value: string; expiresAt: number }>();
const CACHE_TTL = 30 * 1000; // 30 seconds

export async function getSetting(key: string): Promise<string> {
  const now = Date.now();
  const cached = cache.get(key);
  if (cached && now < cached.expiresAt) {
    return cached.value;
  }

  try {
    const row = await db.systemSetting.findUnique({ where: { key } });
    const value = row?.value ?? DEFAULTS[key] ?? "";
    cache.set(key, { value, expiresAt: now + CACHE_TTL });
    return value;
  } catch {
    return DEFAULTS[key] ?? "";
  }
}

export async function setSetting(key: string, value: string): Promise<void> {
  await db.systemSetting.upsert({
    where: { key },
    update: { value },
    create: { key, value },
  });
  cache.delete(key);
}

export async function isRegistrationOpen(): Promise<boolean> {
  const value = await getSetting("registration_open");
  return value === "true";
}

/** Maintenance mode: public/user pages show a maintenance screen (admins still see the site). */
export async function getMaintenanceState(): Promise<{ enabled: boolean; message: string }> {
  const [enabled, message] = await Promise.all([
    getSetting("maintenance_mode"),
    getSetting("maintenance_message"),
  ]);
  return { enabled: enabled === "true", message };
}

export interface CycleFlags {
  /** Family/chat requests on matches; credits are spent per request instead of per suggestion */
  introRequests: boolean;
  /** In-app chat — only on when intro requests are on too */
  chat: boolean;
  /** Simultaneous suggestions (both decide on the same row) — only on when intro requests are on too */
  mutualSuggestions: boolean;
  /** "Interested" costs 1 credit, suggestions and requests are free — only on when simultaneous suggestions are on too */
  creditOnInterest: boolean;
  /** Finer activity groups (today first) and busy people last in «جديدة» — only on when simultaneous suggestions are on too */
  activeFirstFeed?: boolean;
  /** «جديدة» starts with up to LIKED_FIRST_IN_NEW cards where the other side already said «مهتم» — only with simultaneous suggestions */
  likedFirstInNew?: boolean;
  /** New cards and «جديدة» only with people seen in the last 3 days (RECENT_CANDIDATE_DAYS) — only with simultaneous suggestions */
  activeThreeDays?: boolean;
  /** New cards only when both are inside each other's age range, with a 5-card safety net (`respect_age_range`) — only with simultaneous suggestions */
  respectAgeRange?: boolean;
  /** New cards go first to people seen in the last 24 h (`suggest_today_first`) — only with simultaneous suggestions */
  todayFirst?: boolean;
  /** Answering «مهتم» on a card the other side already said «مهتم» on costs no credit — only on with credit on interest */
  freeInterestReply?: boolean;
  /** Switch `interest_refund_enabled` off: a new «مهتم» is never refunded (copy says so) — only with credit on interest */
  noInterestRefund?: boolean;
  /** New cards: people with no match yet first, then no open chat (`suggest_unmatched_first`) — only with credit on interest */
  unmatchedFirst?: boolean;
  /** Countries whose members are suggested without the score minimum (switches `sa_relaxed_matching`, `lb_relaxed_matching`). «شروط أساسية» still apply */
  relaxedCountries?: string[];
}

/** Home + suggestions redesign switch (`dashboard_redesign`, Admin → Settings). Default off */
export async function getDashboardRedesign(): Promise<boolean> {
  return (await getSetting("dashboard_redesign")) === "true";
}

/** Pro chat delete switch (`chat_delete_enabled`, Admin → Settings). Default off */
export async function getChatDeleteEnabled(): Promise<boolean> {
  return (await getSetting("chat_delete_enabled")) === "true";
}

/** WhatsApp-style chat layout on the website (`chat_whatsapp_layout`, Admin → Settings). Default off */
export async function getChatWhatsappLayout(): Promise<boolean> {
  return (await getSetting("chat_whatsapp_layout")) === "true";
}

/** Redesigned sign-in, sign-up and profile edit (`auth_profile_redesign`, Admin → Settings). Default off */
export async function getAuthRedesignEnabled(): Promise<boolean> {
  return (await getSetting("auth_profile_redesign")) === "true";
}

/** Blurred photo preview before a match (`photo_blur_preview`): on unless set to "false" */
export async function getPhotoBlurPreview(): Promise<boolean> {
  return (await getSetting("photo_blur_preview")) !== "false";
}

/** «الديانة» question switch (`religion_enabled`, Admin → Settings). Default off: nothing asked, shown or stored */
export async function getReligionEnabled(): Promise<boolean> {
  return (await getSetting("religion_enabled")) === "true";
}

/** Whether a new purchase by a member of this country is charged in JOD (switch `jod_charging`, Jordan only) */
export async function jodChargingFor(country: string | null | undefined): Promise<boolean> {
  return country === "JO" && (await getSetting("jod_charging")) === "true";
}

/** Pro membership sales switch (Admin → Settings). Default off. Never gates existing subscriptions */
/** Sale offer (lib/payments/offer): percent 0 = off. Admin → Settings */
export async function getOfferSettings(): Promise<OfferSettings> {
  const [percent, startsAt, endsAt, title] = await Promise.all([
    getSetting("offer_bonus_percent"),
    getSetting("offer_starts_at"),
    getSetting("offer_ends_at"),
    getSetting("offer_title"),
  ]);
  return {
    percent: parseOfferPercent(percent),
    startsAt: parseOfferDate(startsAt),
    endsAt: parseOfferDate(endsAt),
    title: title.trim() || DEFAULT_OFFER_TITLE,
  };
}

/** The offer open now for a member whose country is selling (`purchasesAvailable`), else null */
export async function activeOfferFor(selling: boolean, now: Date = new Date()): Promise<ActiveOffer | null> {
  if (!selling) return null;
  const s = await getOfferSettings();
  if (!offerOpenAt(s, now)) return null;
  return { percent: s.percent, title: s.title, endsAt: s.endsAt!.toISOString() };
}

/** Refund of an unanswered «مهتم» (`interest_refund_enabled`, Admin → Settings). On unless set to "false" */
export async function getInterestRefundEnabled(): Promise<boolean> {
  return (await getSetting("interest_refund_enabled")) !== "false";
}

/** Home «مهتمون بك» deck (`home_waiting_deck`, Admin → Settings). Default off */
export async function getHomeWaitingDeck(): Promise<boolean> {
  return (await getSetting("home_waiting_deck")) === "true";
}

/** «ابدأ نصيبك» first-visit page after the setup (`first_visit_flow`, Admin → Settings). Default off */
export async function getFirstVisitFlow(): Promise<boolean> {
  return (await getSetting("first_visit_flow")) === "true";
}

export async function getProEnabled(): Promise<boolean> {
  return (await getSetting("pro_enabled")) === "true";
}

/** New user cycle switches (Admin → Settings). Both default to off. */
export async function getCycleFlags(): Promise<CycleFlags> {
  const [intro, chat, mutual, creditOnInterest, activeFirst, saRelaxed, freeReply, lbRelaxed, likedFirst, activeThree, ageRange, todayFirst, refund, unmatchedFirst] = await Promise.all([
    getSetting("intro_requests_enabled"),
    getSetting("chat_enabled"),
    getSetting("new_suggestions_flow"),
    getSetting("credit_on_interest"),
    getSetting("feed_active_first"),
    getSetting("sa_relaxed_matching"),
    getSetting("free_interest_reply"),
    getSetting("lb_relaxed_matching"),
    getSetting("liked_first_in_new"),
    getSetting("suggest_active_3_days"),
    getSetting("respect_age_range"),
    getSetting("suggest_today_first"),
    getSetting("interest_refund_enabled"),
    getSetting("suggest_unmatched_first"),
  ]);
  const introRequests = intro === "true";
  const mutualSuggestions = introRequests && mutual === "true";
  const creditOn = mutualSuggestions && creditOnInterest === "true";
  return {
    introRequests,
    chat: introRequests && chat === "true",
    mutualSuggestions,
    creditOnInterest: creditOn,
    freeInterestReply: creditOn && freeReply === "true",
    noInterestRefund: creditOn && refund === "false",
    unmatchedFirst: creditOn && unmatchedFirst === "true",
    activeFirstFeed: mutualSuggestions && activeFirst === "true",
    likedFirstInNew: mutualSuggestions && likedFirst === "true",
    activeThreeDays: mutualSuggestions && activeThree === "true",
    respectAgeRange: mutualSuggestions && ageRange === "true",
    todayFirst: mutualSuggestions && todayFirst === "true",
    relaxedCountries: [...(saRelaxed === "true" ? ["SA"] : []), ...(lbRelaxed === "true" ? ["LB"] : [])],
  };
}
