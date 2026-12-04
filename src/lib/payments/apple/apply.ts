/**
 * Applies a verified Apple transaction, once per Apple transaction id: a credit pack adds its credits, a Pro
 * subscription creates or renews the member's Apple Pro row and grants its credits. Two paths call it, possibly at the
 * same moment for the same transaction: the app's post (`/api/payments/apple/transactions`) and Apple's notification.
 * - `Payment.appleTransactionId` is unique and written in the same db transaction as the credits (or the Pro row), so
 *   a second caller fails on the key and answers `already`.
 * - Pro writes for one Apple subscription run under a Postgres advisory lock on its original transaction id.
 * - A transaction Apple charged that we refuse is recorded once as a FAILED payment (`APPLE_NOT_APPLIED:<reason>`),
 *   with an admin alert; the member is told to ask Apple for a refund. A repeat answers the same refusal.
 *   NO_MEMBER and OTHER_ACCOUNT are never recorded (alert only): they depend on who posts, so the right member's later
 *   post (or Apple's notification) must still apply the transaction.
 * - appAccountToken is compared without regard to case (we store lowercase UUIDs; Apple may send upper case).
 * Sale offers never add bonus credits to an Apple purchase (spec non-goal).
 */
import type { Prisma, ProPlan, ProSubscription } from "@prisma/client";
import { db } from "@/lib/db";
import { notify } from "@/lib/notify";
import { sendAdminAlert } from "@/lib/admin-alert";
import { toCountry, type CountryCode } from "@/lib/countries";
import { getCountrySettings, purchasesAvailable, type CountrySettings } from "@/lib/countries/settings";
import { afterPackCredited } from "@/lib/payments/fulfil";
import { packPurchaseDescription } from "@/lib/payments/packages";
import { grantProCredits, isUniqueViolation } from "@/lib/pro/grants";
import { addMonth, addPlanPeriod } from "@/lib/pro/dates";
import { PRO_STARTED_BODY, PRO_STARTED_TITLE } from "@/lib/pro/notices";
import { liveProWhere } from "@/lib/pro/status";
import { PRO_PAGE_PATH, PRO_PLAN_LABELS, planFromName, proOffersFor, proPlanName, type ProPlanId } from "@/lib/pro/plans";
import { isTestPhone } from "@/lib/test-accounts";
import { appleIapPhones, isAppleIapPhone } from "@/lib/payments/apple/gate";
import { appleProduct, packageForAppleCredits, type AppleProduct } from "@/lib/payments/apple/products";
import type { AppleTx } from "@/lib/payments/apple/verify";

export type AppleNotAppliedReason = "OTHER_ACCOUNT" | "ALREADY_PRO" | "NOT_GATED" | "NOT_SOLD" | "NO_MEMBER" | "REVOKED";
export type AppleApplyResult = { status: "applied" | "already" | "not_applied"; reason?: AppleNotAppliedReason };

const NOT_APPLIED = "APPLE_NOT_APPLIED:";
const REASONS: readonly AppleNotAppliedReason[] = ["OTHER_ACCOUNT", "ALREADY_PRO", "NOT_GATED", "NOT_SOLD", "NO_MEMBER", "REVOKED"];

/** An appAccountToken as we store it (lowercase), or null */
const tokenOf = (t: string | null | undefined) => (t ? t.toLowerCase() : null);

type Member = { id: string; phone: string | null; country: string | null; appleAccountToken: string | null };
const MEMBER_SELECT = { id: true, phone: true, country: true, appleAccountToken: true } as const;

/**
 * What an earlier call made of this transaction: `already` (applied), the same refusal, or null (never seen).
 * A recorded Pro payment gets its keyed grant again first: if the grant failed after the payment was committed, the
 * repeat (the app posts again, Apple notifies again) still delivers the credits; a grant already made is a no-op.
 */
async function earlierResult(tx: AppleTx): Promise<AppleApplyResult | null> {
  const p = await db.payment.findUnique({
    where: { appleTransactionId: tx.transactionId },
    select: { id: true, status: true, failureReason: true, provider: true, type: true, planName: true, proSubscriptionId: true },
  });
  if (!p) return null;
  const reason = p.failureReason?.startsWith(NOT_APPLIED) ? p.failureReason.slice(NOT_APPLIED.length) : null;
  if (p.status === "FAILED" && reason && (REASONS as readonly string[]).includes(reason)) {
    return { status: "not_applied", reason: reason as AppleNotAppliedReason };
  }
  if (p.status === "COMPLETED" && p.provider === "APPLE" && p.type === "SUBSCRIPTION" && p.proSubscriptionId) {
    const sub = await db.proSubscription.findUnique({
      where: { id: p.proSubscriptionId },
      select: { id: true, creditsPerGrant: true, currentPeriodEnd: true },
    });
    const plan = planFromName(p.planName);
    if (sub && plan) {
      const older = periodEndOf(tx, plan) < sub.currentPeriodEnd;
      await grantForTransaction(tx, { subId: sub.id, paymentId: p.id, credits: sub.creditsPerGrant, startsYear: plan === "yearly" && !older });
    }
  }
  return { status: "already" };
}

/** A unique-key clash means another caller recorded this transaction first: answer what it recorded */
async function afterClash(tx: AppleTx): Promise<AppleApplyResult> {
  return (await earlierResult(tx)) ?? { status: "already" };
}

/** The end of the period this transaction paid for (Apple's expiry; one plan period on if Apple sent none) */
function periodEndOf(tx: AppleTx, plan: ProPlanId): Date {
  return tx.expiresDate ?? addPlanPeriod(tx.purchaseDate, plan);
}

/** The Pro credits of one Apple transaction, once by its key (whatever repeats) */
function grantForTransaction(tx: AppleTx, step: { subId: string; paymentId: string; credits: number; startsYear: boolean }) {
  return grantProCredits({
    subscriptionId: step.subId,
    paymentId: step.paymentId,
    key: `apple:${tx.transactionId}`,
    credits: step.credits,
    // Yearly: this payment is month 1 of a paid year; the morning task gives months 2 to 12 (as Stripe yearly)
    ...(step.startsYear ? { restartYear: true, advanceNextTo: addMonth(tx.purchaseDate) } : {}),
  });
}

/** The caller; else the member Apple's token names; else the owner of the Apple subscription */
async function findMember(tx: AppleTx, userId: string | undefined, subOwner: string | null | undefined): Promise<Member | null> {
  if (userId) return db.user.findUnique({ where: { id: userId }, select: MEMBER_SELECT });
  const token = tokenOf(tx.appAccountToken);
  if (token) {
    const byToken = await db.user.findUnique({ where: { appleAccountToken: token }, select: MEMBER_SELECT });
    if (byToken) return byToken;
  }
  return subOwner ? db.user.findUnique({ where: { id: subOwner }, select: MEMBER_SELECT }) : null;
}

/**
 * Production: the Apple gate's phones. Sandbox and Xcode (test purchases, no money) only for a phone listed by name;
 * with `*` the phone must also be a test phone, so opening Apple to everyone never lets anyone credit test purchases.
 */
function gated(phone: string | null, environment: AppleTx["environment"]): boolean {
  if (environment === "Production") return isAppleIapPhone(phone);
  const list = appleIapPhones();
  return !!phone && (list === "*" ? isTestPhone(phone) : list.includes(phone));
}

/** Refusals never written against the transaction id: a later post by the right member must still apply it */
const UNRECORDED: readonly AppleNotAppliedReason[] = ["NO_MEMBER", "OTHER_ACCOUNT"];

/**
 * Records a refused transaction once (FAILED, with Apple's price when sent) and alerts the admins the first time.
 * NO_MEMBER and OTHER_ACCOUNT are never recorded (an alert each time): they say who posted, not what was bought.
 */
async function refuse(
  tx: AppleTx,
  member: Member | null,
  reason: AppleNotAppliedReason,
  what: { type: "PACKAGE" | "SUBSCRIPTION"; planName: string | null },
): Promise<AppleApplyResult> {
  if (!UNRECORDED.includes(reason)) {
    try {
      await db.payment.create({
        data: {
          userId: member?.id ?? null,
          type: what.type,
          planName: what.planName,
          amount: tx.price ?? 0,
          currency: tx.currency ?? "USD",
          provider: "APPLE",
          status: "FAILED",
          failureReason: NOT_APPLIED + reason,
          providerTxId: tx.transactionId,
          appleTransactionId: tx.transactionId,
          description: `Apple ${tx.productId}`,
        },
      });
    } catch (e) {
      if (isUniqueViolation(e)) return afterClash(tx);
      throw e;
    }
  }
  console.warn("[apple] transaction not applied:", reason, tx.transactionId, tx.productId, member?.id ?? null);
  await sendAdminAlert(
    "Apple purchase not applied",
    `Apple transaction ${tx.transactionId} (original ${tx.originalTransactionId}, ${tx.productId}, ${tx.environment}, ` +
      `${tx.price ?? "?"} ${tx.currency ?? ""}) was not applied: ${reason}. Member: ${member?.id ?? "none found"}. ` +
      "Nothing was granted; the member was told to ask Apple for a refund.",
    { userId: member?.id ?? null },
  );
  return { status: "not_applied", reason };
}

export async function applyAppleTransaction(tx: AppleTx, opts: { userId?: string } = {}): Promise<AppleApplyResult> {
  const earlier = await earlierResult(tx);
  if (earlier) return earlier;

  const product = appleProduct(tx.productId);
  const sub = await db.proSubscription.findUnique({ where: { appleOriginalTransactionId: tx.originalTransactionId } });
  const member = await findMember(tx, opts.userId, sub?.userId);
  const what = {
    type: product?.kind === "pro" ? ("SUBSCRIPTION" as const) : ("PACKAGE" as const),
    planName: product?.kind === "pro" ? proPlanName(product.plan) : null,
  };
  if (!member) return refuse(tx, null, "NO_MEMBER", what);
  // Refunded or revoked by Apple before we applied it: nothing to grant
  if (tx.revocationDate) return refuse(tx, member, "REVOKED", what);
  // The app always passes the member's own token: another one is another account's purchase (one Apple ID, two
  // accounts), and an Apple subscription stays with the account it was bought on
  const token = tokenOf(tx.appAccountToken);
  if ((token && token !== tokenOf(member.appleAccountToken)) || (sub && sub.userId !== member.id)) {
    return refuse(tx, member, "OTHER_ACCOUNT", what);
  }
  if (!gated(member.phone, tx.environment)) return refuse(tx, member, "NOT_GATED", what);
  if (!product) return refuse(tx, member, "NOT_SOLD", what);

  const country = toCountry(member.country);
  const settings = await getCountrySettings(country);
  if (product.kind === "credits") return applyPack(tx, member, product, country, settings);
  return applyPro(tx, member, product.plan, sub, country, settings);
}

async function applyPack(
  tx: AppleTx,
  member: Member,
  product: Extract<AppleProduct, { kind: "credits" }>,
  country: CountryCode,
  settings: CountrySettings,
): Promise<AppleApplyResult> {
  const pkg = purchasesAvailable(settings) ? packageForAppleCredits(product.credits, country, settings.packagePrices) : null;
  if (!pkg) return refuse(tx, member, "NOT_SOLD", { type: "PACKAGE", planName: null });

  let paymentId: string;
  try {
    paymentId = await db.$transaction(async (t) => {
      const payment = await t.payment.create({
        data: {
          userId: member.id,
          type: "PACKAGE",
          planName: pkg.id,
          amount: tx.price ?? pkg.price,
          currency: tx.currency ?? pkg.currency,
          provider: "APPLE",
          status: "COMPLETED",
          providerTxId: tx.transactionId,
          appleTransactionId: tx.transactionId,
          description: packPurchaseDescription(pkg.credits),
        },
      });
      await t.user.update({ where: { id: member.id }, data: { matchCredits: { increment: pkg.credits } } });
      return payment.id;
    });
  } catch (e) {
    if (isUniqueViolation(e)) return afterClash(tx);
    throw e;
  }
  await afterPackCredited(member.id, pkg.credits, paymentId);
  return { status: "applied" };
}

type Tx = Prisma.TransactionClient;
const toEnum = (plan: ProPlanId) => plan.toUpperCase() as ProPlan;

/** Runs `fn` in one transaction holding the lock of this Apple subscription (as stripe-events does per Stripe one) */
function withAppleSubscriptionLock<T>(originalTransactionId: string, fn: (t: Tx) => Promise<T>): Promise<T> {
  return db.$transaction(async (t) => {
    await t.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`apple-pro:${originalTransactionId}`}))`;
    return fn(t);
  });
}

async function applyPro(
  tx: AppleTx,
  member: Member,
  plan: ProPlanId,
  existing: ProSubscription | null,
  country: CountryCode,
  settings: CountrySettings,
): Promise<AppleApplyResult> {
  const what = { type: "SUBSCRIPTION" as const, planName: proPlanName(plan) };
  // A new subscription needs the plan on sale now; a renewal or plan switch only the plan's credits (a renewal of the
  // same plan keeps the credits stored on the row, like Stripe renewals)
  const offer = proOffersFor(country, settings.proPlans).find((o) => o.id === plan);
  const planCredits = settings.proPlans?.[plan]?.credits;
  if (existing ? existing.plan !== toEnum(plan) && planCredits === undefined : !purchasesAvailable(settings) || !offer) {
    return refuse(tx, member, "NOT_SOLD", what);
  }
  const liveStripe = await db.proSubscription.findFirst({
    where: { userId: member.id, stripeSubscriptionId: { not: null }, ...liveProWhere(new Date()) },
    select: { id: true },
  });
  if (liveStripe) return refuse(tx, member, "ALREADY_PRO", what);

  const periodEnd = periodEndOf(tx, plan);
  let step: { subId: string; paymentId: string; credits: number; startsYear: boolean; started: boolean };
  try {
    step = await withAppleSubscriptionLock(tx.originalTransactionId, async (t) => {
      let sub = await t.proSubscription.findUnique({ where: { appleOriginalTransactionId: tx.originalTransactionId } });
      const started = !sub;
      // A transaction for an older period (a restore posting a renewal we missed) grants, but never moves the row
      const older = !!sub && periodEnd < sub.currentPeriodEnd;
      if (!sub) {
        sub = await t.proSubscription.create({
          data: {
            userId: member.id,
            country,
            plan: toEnum(plan),
            status: "ACTIVE",
            currentPeriodEnd: periodEnd,
            cancelAtPeriodEnd: false,
            price: tx.price ?? offer!.price,
            currency: tx.currency ?? offer!.currency,
            creditsPerGrant: offer!.credits,
            appleOriginalTransactionId: tx.originalTransactionId,
            appleEnvironment: tx.environment,
          },
        });
      } else if (!older) {
        // A renewal, a resubscription (Apple keeps the original id) or a plan switch: live again until Apple's end
        const switched = sub.plan !== toEnum(plan);
        sub = await t.proSubscription.update({
          where: { id: sub.id },
          data: {
            status: "ACTIVE",
            endedAt: null,
            cancelAtPeriodEnd: false,
            appleEnvironment: tx.environment,
            ...(periodEnd > sub.currentPeriodEnd ? { currentPeriodEnd: periodEnd } : {}),
            ...(switched ? { plan: toEnum(plan), creditsPerGrant: planCredits!, ...(tx.price != null && tx.currency ? { price: tx.price, currency: tx.currency } : {}) } : {}),
          },
        });
      }
      const payment = await t.payment.create({
        data: {
          userId: member.id,
          type: "SUBSCRIPTION",
          planName: proPlanName(plan),
          amount: tx.price ?? sub.price,
          currency: tx.currency ?? sub.currency,
          provider: "APPLE",
          status: "COMPLETED",
          providerTxId: tx.transactionId,
          appleTransactionId: tx.transactionId,
          proSubscriptionId: sub.id,
          description: `${started ? "اشتراك" : "تجديد اشتراك"} نصيبك Pro (${PRO_PLAN_LABELS[plan]})`,
        },
      });
      return { subId: sub.id, paymentId: payment.id, credits: sub.creditsPerGrant, startsYear: plan === "yearly" && !older, started };
    });
  } catch (e) {
    if (isUniqueViolation(e)) return afterClash(tx);
    throw e;
  }

  await grantForTransaction(tx, step);
  if (step.started) {
    try {
      await notify({ userId: member.id, type: "PAYMENT", title: PRO_STARTED_TITLE, body: PRO_STARTED_BODY, url: PRO_PAGE_PATH, sms: false });
    } catch (e) {
      console.error("[apple] Pro started notice failed", step.subId, e);
    }
  }
  return { status: "applied" };
}
