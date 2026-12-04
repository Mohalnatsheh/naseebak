/**
 * Managing a Pro membership: the member cancels (at the period end) or resumes; an admin, a refund or an account
 * deletion ends it at once. Stripe is called first and the local row mirrors it after, so a Stripe failure leaves the
 * row as it was. Mock subscriptions (`mock_…`, local `PAYMENTS_MOCK`) only change locally.
 * The `customer.subscription.updated/deleted` webhook that follows finds the row already in that state.
 * Apple subscriptions (`appleOriginalTransactionId`) are never sent to Stripe: only the member can cancel them, in Apple
 * settings, so where a Stripe one is cancelled at once an Apple one ends here only.
 */
import { db } from "@/lib/db";
import { getStripe } from "@/lib/stripe";
import { notify } from "@/lib/notify";
import { currentProSubscription } from "@/lib/pro/status";
import {
  PRO_ENDED_BODY,
  PRO_ENDED_TITLE,
  PRO_LEAVE_APPLE_TITLE,
  PRO_LEAVE_TITLE,
  proLeaveAppleBody,
  proLeaveBody,
  proLeavePastDueBody,
} from "@/lib/pro/notices";
import { PRO_PAGE_PATH } from "@/lib/pro/plans";
import { sendAdminAlert } from "@/lib/admin-alert";
import { formatDate } from "@/lib/countries";

/** A Stripe subscription we may call: real ids only, never a local mock, a missing id or an Apple subscription */
function stripeIdOf(sub: { stripeSubscriptionId: string | null; appleOriginalTransactionId: string | null }): string | null {
  if (sub.appleOriginalTransactionId) return null;
  const id = sub.stripeSubscriptionId;
  return id && !id.startsWith("mock_") ? id : null;
}

/** "apple": an Apple subscription, managed only in Apple settings (its renewal flag follows Apple's notifications) */
async function setCancelAtPeriodEnd(userId: string, cancel: boolean): Promise<"ok" | "none" | "apple"> {
  const sub = await currentProSubscription(userId);
  if (!sub) return "none";
  if (sub.appleOriginalTransactionId) return "apple";
  if (sub.cancelAtPeriodEnd === cancel) return "ok";
  const stripeId = stripeIdOf(sub);
  if (stripeId) await getStripe().subscriptions.update(stripeId, { cancel_at_period_end: cancel });
  await db.proSubscription.update({ where: { id: sub.id }, data: { cancelAtPeriodEnd: cancel } });
  return "ok";
}

/** Stop renewing: Pro stays until the paid period ends. "none" without a live membership */
export function cancelPro(userId: string): Promise<"ok" | "none" | "apple"> {
  return setCancelAtPeriodEnd(userId, true);
}

/** Undo a cancel before the period ends («متابعة الاشتراك») */
export function resumePro(userId: string): Promise<"ok" | "none" | "apple"> {
  return setCancelAtPeriodEnd(userId, false);
}

/**
 * Cancels on Stripe now, with no proration and no final invoice. One Stripe already cancelled, or no longer knows
 * (`resource_missing`: it can never charge again), counts as done
 */
export async function cancelOnStripe(stripeId: string): Promise<void> {
  try {
    await getStripe().subscriptions.cancel(stripeId, { invoice_now: false, prorate: false });
  } catch (e) {
    if ((e as { code?: string })?.code === "resource_missing") {
      console.warn("[pro] Stripe no longer knows subscription, counted as cancelled:", stripeId);
      return;
    }
    const current = await getStripe().subscriptions.retrieve(stripeId).catch(() => null);
    if (current?.status !== "canceled") throw e;
  }
}

/** Marks the row ENDED here only (also when Stripe could not be reached: the caller alerts the admins) */
export async function endProLocally(subscriptionId: string): Promise<boolean> {
  const ended = await db.proSubscription.updateMany({
    where: { id: subscriptionId, status: { not: "ENDED" } },
    data: { status: "ENDED", endedAt: new Date() },
  });
  return ended.count === 1;
}

/**
 * Ends a membership at once: Stripe `subscriptions.cancel`, then ENDED. No refund and no credit take-back (a refund
 * goes through the admin refund action). An admin cancel tells the member; a deletion or a refund does not
 * (the refund has its own notice). Throws when Stripe fails, leaving the row as it was.
 */
export async function cancelProNow(
  subscriptionId: string,
  by: { adminId?: string; reason: "admin" | "deletion" | "refund" | "leave" },
): Promise<"ended" | "already" | "not_found"> {
  const sub = await db.proSubscription.findUnique({
    where: { id: subscriptionId },
    select: { id: true, userId: true, status: true, stripeSubscriptionId: true, appleOriginalTransactionId: true },
  });
  if (!sub) return "not_found";
  if (sub.status === "ENDED") return "already";

  const stripeId = stripeIdOf(sub);
  if (stripeId) await cancelOnStripe(stripeId);
  if (!(await endProLocally(sub.id))) {
    // Our Stripe cancel went through and its `customer.subscription.deleted` webhook ended the row first (and told the
    // member): this cancel still did it. Without a Stripe call, someone else ended it
    if (!stripeId) return "already";
    console.log("[pro] ended now (row ended by the webhook first):", sub.id, by.reason);
    return "ended";
  }
  console.log("[pro] ended now:", sub.id, by.reason, by.adminId ? `admin ${by.adminId}` : "");

  if (by.reason === "admin" && sub.userId) {
    try {
      await notify({ userId: sub.userId, type: "PAYMENT", title: PRO_ENDED_TITLE, body: PRO_ENDED_BODY, url: PRO_PAGE_PATH, sms: false });
    } catch (e) {
      console.error("[pro] ended notice failed", sub.id, e);
    }
  }
  return "ended";
}

/**
 * Account deletion: ends every membership of the member that Stripe could still charge, including a PAST_DUE one
 * whose period is over (Stripe keeps retrying it); an Apple one ends here only. Throws on a Stripe failure, so that
 * deletion stops and is retried.
 */
export async function cancelProForDeletion(userId: string): Promise<number> {
  const subs = await db.proSubscription.findMany({
    where: { userId, status: { in: ["ACTIVE", "PAST_DUE"] } },
    select: { id: true },
  });
  let ended = 0;
  for (const sub of subs) {
    if ((await cancelProNow(sub.id, { reason: "deletion" })) === "ended") ended += 1;
  }
  return ended;
}

/**
 * The member paused the account or asked to delete it (IOS-H01 ruling, 2026-11-10): a paused member must not keep
 * paying, so the live membership stops renewing at the period end, with no refund, and the member is told. Coming back
 * never resumes it on its own: «متابعة الاشتراك» on the Pro page does. (Deletion itself ends Pro at once:
 * cancelProForDeletion.) Never throws: a Stripe failure is logged and emailed to the admins to stop it by hand.
 *
 * A failing renewal (PAST_DUE) is different (QA WP2-05 ruling): `cancel_at_period_end` doesn't stop Stripe retrying the
 * invoice already open, so that membership ends now ("ended"), with no further charge and no refund.
 *
 * Apple (spec, 2026-12-04): its renewal can't be stopped from here. A live Apple membership is left as it is ("apple":
 * Pro until Apple ends it, and Apple's notice of the member turning renewal off sets cancelAtPeriodEnd); a PAST_DUE one
 * ends here like a Stripe one. Either way the member is told to cancel the renewal in Apple settings.
 */
export async function stopProRenewalOnLeave(
  userId: string,
  reason: "paused" | "deletion",
): Promise<"stopped" | "ended" | "apple" | "none" | "already" | "failed"> {
  try {
    const pastDue = await db.proSubscription.findMany({
      where: { userId, status: { in: ["PAST_DUE"] } },
      select: { id: true, appleOriginalTransactionId: true },
    });
    if (pastDue.length > 0) {
      let ended = false;
      let apple = false;
      for (const sub of pastDue) {
        if ((await cancelProNow(sub.id, { reason: "leave" })) !== "ended") continue;
        ended = true;
        if (sub.appleOriginalTransactionId) apple = true;
      }
      if (!ended) return "already";
      const body = apple ? proLeaveAppleBody(reason, true) : proLeavePastDueBody(reason);
      await notify({ userId, type: "PAYMENT", title: PRO_ENDED_TITLE, body, url: PRO_PAGE_PATH, sms: false }).catch((e) =>
        console.error("[pro] leave notice failed", userId, e),
      );
      return "ended";
    }
    const sub = await currentProSubscription(userId);
    if (!sub) return "none";
    if (sub.cancelAtPeriodEnd) return "already";
    if (sub.appleOriginalTransactionId) {
      await notify({ userId, type: "PAYMENT", title: PRO_LEAVE_APPLE_TITLE, body: proLeaveAppleBody(reason, false), url: PRO_PAGE_PATH, sms: false }).catch(
        (e) => console.error("[pro] leave notice failed", userId, e),
      );
      return "apple";
    }
    await cancelPro(userId);
    const me = await db.user.findUnique({ where: { id: userId }, select: { country: true } });
    const date = formatDate(sub.currentPeriodEnd, me?.country, { year: "numeric", month: "long", day: "numeric" });
    await notify({ userId, type: "PAYMENT", title: PRO_LEAVE_TITLE, body: proLeaveBody(reason, date), url: PRO_PAGE_PATH, sms: false }).catch((e) =>
      console.error("[pro] leave notice failed", userId, e),
    );
    return "stopped";
  } catch (e) {
    console.error("[pro] stopping renewal on leave failed", userId, e);
    await sendAdminAlert(
      "Pro renewal not stopped for a member who left",
      `Member ${userId} ${reason === "paused" ? "paused the account" : "asked to delete the account"}, but stopping the Pro renewal failed ` +
        `(${e instanceof Error ? e.message : String(e)}). Set it to cancel at the period end in Stripe by hand (no refund); ` +
        `if its renewal is failing (past due), cancel it now so Stripe stops retrying.`,
      { userId },
    ).catch(() => {});
    return "failed";
  }
}
