/** Shared Pro types (db-free: client pages may import it) */
import type { ProPlanId, ProPlanOffer } from "@/lib/pro/plans";
import type { ActiveOffer } from "@/lib/payments/offer";

export interface MyProState {
  /** `pro_enabled` switch (sales and offers only) */
  enabled: boolean;
  isPro: boolean;
  plan: ProPlanId | null;
  renewsAt: string | null;
  cancelAtPeriodEnd: boolean;
  pastDue: boolean;
  /** Credits each grant gives (yearly: each month); 0 when the plan gives none. Absent: not Pro */
  creditsPerGrant?: number;
  /** When the next credits are due (yearly: the next monthly drip; weekly/monthly: the renewal), or null when none is
   *  coming (renewal cancelled, payment failing, or the year's grants are done) */
  nextGrantAt?: string | null;
  /** Where the live subscription was bought: Apple (`appleOriginalTransactionId` set) or Stripe; null when not Pro */
  store: "apple" | "stripe" | null;
  canBuy: boolean;
  offers: (ProPlanOffer & { /** App Store product; only on an Apple-gated iPhone request */ appleProductId?: string })[];
  /** `chat_delete_enabled`: the plan lists «حذف الرسائل ومسح المحادثة» only while it is on (additive; older apps ignore it) */
  chatDelete?: boolean;
  /** Sale offer open now where buying is open, or null (additive; older apps ignore it) */
  offer?: ActiveOffer | null;
}
