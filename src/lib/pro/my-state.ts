import { db } from "@/lib/db";
import { toCountry } from "@/lib/countries";
import { getCountrySettings, purchasesAvailable } from "@/lib/countries/settings";
import { appPaymentsFor } from "@/lib/mobile-config";
import { activeOfferFor, getChatDeleteEnabled, getProEnabled, jodChargingFor } from "@/lib/settings";
import { bonusFor } from "@/lib/payments/offer";
import type { ProPlan } from "@prisma/client";
import { proOffersFor, type ProPlanId } from "@/lib/pro/plans";
import type { MyProState } from "@/lib/pro/pro-types";
import { currentProSubscription } from "@/lib/pro/status";
import { appleIapFor } from "@/lib/payments/apple/gate";
import { appleProductIdForPlan } from "@/lib/payments/apple/products";

export type ProStateUser = { country: string; phone: string | null };

const PLAN_IDS: Record<ProPlan, ProPlanId> = { WEEKLY: "weekly", MONTHLY: "monthly", YEARLY: "yearly" };

/**
 * The member's Pro state and, while sales are on, the offers of their country (GET /api/pro, and the Pro page link
 * rule in /api/me/counts). `app`: the request came from the app (Bearer), which follows the app-only payments switch
 * and never sells to test accounts (same rule as POST /api/pro/checkout).
 */
export async function getMyProState(
  userId: string,
  { app, me: known, platform }: { app: boolean; /** `X-App-Platform`, for the Apple IAP gate */ platform?: string | null; /** The member's country and phone when the caller already read them */ me?: ProStateUser | null },
): Promise<MyProState> {
  const [enabled, sub, me, chatDelete] = await Promise.all([
    getProEnabled(),
    currentProSubscription(userId),
    known !== undefined ? known : db.user.findUnique({ where: { id: userId }, select: { country: true, phone: true } }),
    getChatDeleteEnabled(),
  ]);
  const country = toCountry(me?.country);
  const [countrySettings, sellable, jod] = await Promise.all([
    getCountrySettings(country),
    app ? appPaymentsFor(me?.phone, platform) : Promise.resolve(true),
    jodChargingFor(country),
  ]);
  // jod: the offers say what a new checkout charges (no dollar line once Jordan is charged in JOD)
  const selling = enabled && sellable && purchasesAvailable(countrySettings);
  // Sale offer: the first payment's bonus on each plan (lib/payments/offer)
  const sale = await activeOfferFor(selling);
  const apple = appleIapFor(me?.phone, platform);
  const offers = (enabled && sellable ? proOffersFor(country, countrySettings.proPlans, jod) : []).map((o) => {
    const bonus = sale ? bonusFor(o.credits, sale.percent) : 0;
    const withBonus = bonus > 0 ? { ...o, bonusCredits: bonus } : o;
    // Apple-gated iPhone request only: the App Store product that sells this plan
    return apple ? { ...withBonus, appleProductId: appleProductIdForPlan(o.id) } : withBonus;
  });
  return {
    enabled,
    isPro: !!sub,
    plan: sub ? PLAN_IDS[sub.plan] : null,
    renewsAt: sub ? sub.currentPeriodEnd.toISOString() : null,
    cancelAtPeriodEnd: sub?.cancelAtPeriodEnd ?? false,
    pastDue: sub?.status === "PAST_DUE",
    store: sub ? (sub.appleOriginalTransactionId ? "apple" : "stripe") : null,
    ...(sub && { creditsPerGrant: sub.creditsPerGrant, nextGrantAt: nextGrantOf(sub) }),
    canBuy: selling && !sub && offers.length > 0,
    offers,
    offer: sale,
    chatDelete,
  };
}

/**
 * The next credits (QA WP2-18): yearly plans drip monthly (`nextCreditGrantAt`, while still inside the paid year);
 * weekly and monthly ones grant on the renewal, which won't come if it was cancelled or the payment is failing.
 */
export function nextGrantOf(sub: { plan: ProPlan; creditsPerGrant: number; nextCreditGrantAt: Date | null; currentPeriodEnd: Date; cancelAtPeriodEnd: boolean; status: string }): string | null {
  if (sub.creditsPerGrant <= 0) return null;
  if (sub.plan === "YEARLY") {
    const next = sub.nextCreditGrantAt;
    return next && next < sub.currentPeriodEnd ? next.toISOString() : null;
  }
  return sub.cancelAtPeriodEnd || sub.status === "PAST_DUE" ? null : sub.currentPeriodEnd.toISOString();
}

/** The request came from the app (its Bearer token), not the website session */
export function isAppRequest(request: Request | undefined): boolean {
  return !!request?.headers.get("authorization")?.startsWith("Bearer ");
}
