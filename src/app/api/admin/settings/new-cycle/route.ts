import { NextResponse } from "next/server";
import { z } from "zod/v4";
import { requireAdmin } from "@/lib/auth";
import { getCycleFlags, getSetting, setSetting } from "@/lib/settings";
import { db } from "@/lib/db";
import { closeLegacyInFlight } from "@/lib/suggestions/mutual";

async function state() {
  const [flags, chatRaw, mutualRaw, creditRaw, activeFirstRaw, saRelaxedRaw, lbRelaxedRaw, freeReplyRaw, paywallRaw, proRaw, chatDeleteRaw, redesignRaw, chatWaRaw, authRedesignRaw, jodRaw, religionRaw, likedFirstRaw, activeThreeRaw, ageRangeRaw, todayFirstRaw, refundRaw, firstVisitRaw, unmatchedRaw, deckRaw, migration] = await Promise.all([
    getCycleFlags(),
    getSetting("chat_enabled"),
    getSetting("new_suggestions_flow"),
    getSetting("credit_on_interest"),
    getSetting("feed_active_first"),
    getSetting("sa_relaxed_matching"),
    getSetting("lb_relaxed_matching"),
    getSetting("free_interest_reply"),
    getSetting("interest_paywall"),
    getSetting("pro_enabled"),
    getSetting("chat_delete_enabled"),
    getSetting("dashboard_redesign"),
    getSetting("chat_whatsapp_layout"),
    getSetting("auth_profile_redesign"),
    getSetting("jod_charging"),
    getSetting("religion_enabled"),
    getSetting("liked_first_in_new"),
    getSetting("suggest_active_3_days"),
    getSetting("respect_age_range"),
    getSetting("suggest_today_first"),
    getSetting("interest_refund_enabled"),
    getSetting("first_visit_flow"),
    getSetting("suggest_unmatched_first"),
    getSetting("home_waiting_deck"),
    db.systemSetting.findUnique({ where: { key: "migration_new_cycle_v1" } }),
  ]);
  return {
    introRequests: flags.introRequests,
    chat: chatRaw === "true",
    mutualSuggestions: mutualRaw === "true",
    creditOnInterest: creditRaw === "true",
    activeFirstFeed: activeFirstRaw === "true",
    likedFirstInNew: likedFirstRaw === "true",
    activeThreeDays: activeThreeRaw === "true",
    respectAgeRange: ageRangeRaw === "true",
    todayFirst: todayFirstRaw === "true",
    saRelaxedMatching: saRelaxedRaw === "true",
    lbRelaxedMatching: lbRelaxedRaw === "true",
    freeInterestReply: freeReplyRaw === "true",
    interestPaywall: paywallRaw === "true",
    interestRefund: refundRaw !== "false",
    firstVisitFlow: firstVisitRaw === "true",
    unmatchedFirst: unmatchedRaw === "true",
    homeWaitingDeck: deckRaw === "true",
    proEnabled: proRaw === "true",
    chatDeleteEnabled: chatDeleteRaw === "true",
    dashboardRedesign: redesignRaw === "true",
    chatWhatsappLayout: chatWaRaw === "true",
    authRedesign: authRedesignRaw === "true",
    jodCharging: jodRaw === "true",
    religionEnabled: religionRaw === "true",
    creditsMigratedAt: migration?.value ?? null,
  };
}

export async function GET() {
  try {
    const result = await requireAdmin();
    if ("error" in result) return result.error;
    return NextResponse.json(await state());
  } catch (error) {
    console.error("Get new cycle settings error:", error);
    return NextResponse.json({ error: "Server error" }, { status: 500 });
  }
}

const schema = z.object({
  introRequests: z.boolean().optional(),
  chat: z.boolean().optional(),
  mutualSuggestions: z.boolean().optional(),
  creditOnInterest: z.boolean().optional(),
  activeFirstFeed: z.boolean().optional(),
  /** «جديدة» starts with up to 3 cards where the other side already said «مهتم» */
  likedFirstInNew: z.boolean().optional(),
  /** New cards and «جديدة» only with people seen in the last 3 days */
  activeThreeDays: z.boolean().optional(),
  respectAgeRange: z.boolean().optional(),
  todayFirst: z.boolean().optional(),
  saRelaxedMatching: z.boolean().optional(),
  lbRelaxedMatching: z.boolean().optional(),
  freeInterestReply: z.boolean().optional(),
  /** At 0 credits «مهتم» opens the «انتهى رصيدك» step, for members who can buy */
  interestPaywall: z.boolean().optional(),
  /** An unanswered «مهتم» gives its credit back; off = «مهتم» charged while off are never refunded */
  interestRefund: z.boolean().optional(),
  /** «ابدأ نصيبك»: once, after the setup, how it works and the first cards */
  firstVisitFlow: z.boolean().optional(),
  /** New cards: people with no match yet first, then no open chat */
  unmatchedFirst: z.boolean().optional(),
  /** Home «مهتمون بك» as a one-card deck with «مهتم» / «لا» */
  homeWaitingDeck: z.boolean().optional(),
  /** Pro membership: new sales and offers only; members already subscribed keep Pro */
  proEnabled: z.boolean().optional(),
  /** Pro members delete a message or clear a chat; off hides the buttons only, earlier deletions stay hidden */
  chatDeleteEnabled: z.boolean().optional(),
  dashboardRedesign: z.boolean().optional(),
  /** WhatsApp-style chat layout on the website; off = the classic chat */
  chatWhatsappLayout: z.boolean().optional(),
  /** Redesigned sign-in, sign-up and profile edit pages (website); off = today's pages */
  authRedesign: z.boolean().optional(),
  /** New Jordanian purchases charged in JOD instead of USD; open checkouts and existing Pro subscriptions keep theirs */
  jodCharging: z.boolean().optional(),
  /** The «الديانة» question; off hides it and drops it from writes, stored values stay */
  religionEnabled: z.boolean().optional(),
});

export async function PATCH(request: Request) {
  try {
    const result = await requireAdmin();
    if ("error" in result) return result.error;
    const parsed = schema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: "Invalid body" }, { status: 400 });

    if (parsed.data.introRequests !== undefined) {
      await setSetting("intro_requests_enabled", String(parsed.data.introRequests));
    }
    if (parsed.data.chat !== undefined) {
      await setSetting("chat_enabled", String(parsed.data.chat));
    }
    if (parsed.data.mutualSuggestions !== undefined) {
      await setSetting("new_suggestions_flow", String(parsed.data.mutualSuggestions));
    }
    if (parsed.data.creditOnInterest !== undefined) {
      await setSetting("credit_on_interest", String(parsed.data.creditOnInterest));
      // Going live: older-style suggestions in flight are closed (owner decision), shared flow only
      if (parsed.data.creditOnInterest) await closeLegacyInFlight();
    }
    if (parsed.data.activeFirstFeed !== undefined) {
      await setSetting("feed_active_first", String(parsed.data.activeFirstFeed));
    }
    if (parsed.data.likedFirstInNew !== undefined) {
      await setSetting("liked_first_in_new", String(parsed.data.likedFirstInNew));
    }
    if (parsed.data.activeThreeDays !== undefined) {
      await setSetting("suggest_active_3_days", String(parsed.data.activeThreeDays));
    }
    if (parsed.data.respectAgeRange !== undefined) {
      await setSetting("respect_age_range", String(parsed.data.respectAgeRange));
    }
    if (parsed.data.todayFirst !== undefined) {
      await setSetting("suggest_today_first", String(parsed.data.todayFirst));
    }
    if (parsed.data.saRelaxedMatching !== undefined) {
      await setSetting("sa_relaxed_matching", String(parsed.data.saRelaxedMatching));
    }
    if (parsed.data.lbRelaxedMatching !== undefined) {
      await setSetting("lb_relaxed_matching", String(parsed.data.lbRelaxedMatching));
    }
    if (parsed.data.interestPaywall !== undefined) {
      await setSetting("interest_paywall", String(parsed.data.interestPaywall));
    }
    if (parsed.data.interestRefund !== undefined) {
      await setSetting("interest_refund_enabled", String(parsed.data.interestRefund));
      console.log(`[admin settings] interest_refund_enabled=${parsed.data.interestRefund} by ${result.session.user.id}`);
    }
    if (parsed.data.firstVisitFlow !== undefined) {
      await setSetting("first_visit_flow", String(parsed.data.firstVisitFlow));
      console.log(`[admin settings] first_visit_flow=${parsed.data.firstVisitFlow} by ${result.session.user.id}`);
    }
    if (parsed.data.unmatchedFirst !== undefined) {
      await setSetting("suggest_unmatched_first", String(parsed.data.unmatchedFirst));
      console.log(`[admin settings] suggest_unmatched_first=${parsed.data.unmatchedFirst} by ${result.session.user.id}`);
    }
    if (parsed.data.homeWaitingDeck !== undefined) {
      await setSetting("home_waiting_deck", String(parsed.data.homeWaitingDeck));
      console.log(`[admin settings] home_waiting_deck=${parsed.data.homeWaitingDeck} by ${result.session.user.id}`);
    }
    if (parsed.data.freeInterestReply !== undefined) {
      await setSetting("free_interest_reply", String(parsed.data.freeInterestReply));
    }
    if (parsed.data.proEnabled !== undefined) {
      await setSetting("pro_enabled", String(parsed.data.proEnabled));
      console.log(`[admin settings] pro_enabled=${parsed.data.proEnabled} by ${result.session.user.id}`);
    }
    if (parsed.data.chatDeleteEnabled !== undefined) {
      await setSetting("chat_delete_enabled", String(parsed.data.chatDeleteEnabled));
      console.log(`[admin settings] chat_delete_enabled=${parsed.data.chatDeleteEnabled} by ${result.session.user.id}`);
    }
    if (parsed.data.dashboardRedesign !== undefined) {
      await setSetting("dashboard_redesign", String(parsed.data.dashboardRedesign));
      console.log(`[admin settings] dashboard_redesign=${parsed.data.dashboardRedesign} by ${result.session.user.id}`);
    }
    if (parsed.data.chatWhatsappLayout !== undefined) {
      await setSetting("chat_whatsapp_layout", String(parsed.data.chatWhatsappLayout));
      console.log(`[admin settings] chat_whatsapp_layout=${parsed.data.chatWhatsappLayout} by ${result.session.user.id}`);
    }
    if (parsed.data.authRedesign !== undefined) {
      await setSetting("auth_profile_redesign", String(parsed.data.authRedesign));
      console.log(`[admin settings] auth_profile_redesign=${parsed.data.authRedesign} by ${result.session.user.id}`);
    }
    if (parsed.data.jodCharging !== undefined) {
      await setSetting("jod_charging", String(parsed.data.jodCharging));
      console.log(`[admin settings] jod_charging=${parsed.data.jodCharging} by ${result.session.user.id}`);
    }
    if (parsed.data.religionEnabled !== undefined) {
      await setSetting("religion_enabled", String(parsed.data.religionEnabled));
      console.log(`[admin settings] religion_enabled=${parsed.data.religionEnabled} by ${result.session.user.id}`);
    }
    // Credit on interest depends on both: turning either off turns it off too, so switching
    // them back on later never silently re-enables it
    if (parsed.data.mutualSuggestions === false || parsed.data.introRequests === false) {
      await setSetting("credit_on_interest", "false");
    }
    // The free reply depends on credit on interest: off with it, so turning that back on never revives it silently
    if (parsed.data.creditOnInterest === false || parsed.data.mutualSuggestions === false || parsed.data.introRequests === false) {
      await setSetting("free_interest_reply", "false");
      await setSetting("interest_paywall", "false");
    }
    return NextResponse.json(await state());
  } catch (error) {
    console.error("Update new cycle settings error:", error);
    return NextResponse.json({ error: "Server error" }, { status: 500 });
  }
}
