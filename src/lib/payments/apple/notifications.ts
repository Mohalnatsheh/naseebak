/**
 * App Store Server Notifications V2, already verified by the route: what Apple tells us about an Apple purchase or an
 * Apple Pro subscription after the fact (renewals, renewal turned off, failed renewals, expiry, refunds). The Pro row
 * is found by `appleOriginalTransactionId`. Apple resends a notification until it gets a 2xx, so every handler is safe
 * to run again: the same state is written, and a notice goes out only on the change (or at most once a day).
 * The member sees what a Stripe member sees for the same event (stripe-events: PAST_DUE + failed notice, ENDED + ended
 * notice), with Apple wording where the Stripe one speaks of a card. REFUND_REVERSED, RENEWAL_EXTENDED and REVOKE are
 * not handled automatically: the admins get an alert to act by hand.
 */
import type { ProSubscription } from "@prisma/client";
import { db } from "@/lib/db";
import { notify } from "@/lib/notify";
import { sendAdminAlert } from "@/lib/admin-alert";
import { applyRefund } from "@/lib/payments/refund";
import { endProLocally } from "@/lib/pro/manage";
import { PRO_ENDED_BODY, PRO_ENDED_TITLE, PRO_FAILED_APPLE_BODY, PRO_FAILED_TITLE } from "@/lib/pro/notices";
import { PRO_PAGE_PATH } from "@/lib/pro/plans";
import { applyAppleTransaction } from "@/lib/payments/apple/apply";
import type { AppleNotification, AppleTx } from "@/lib/payments/apple/verify";

export type AppleNotificationResult = "ok" | "ignored";

const isLive = (row: ProSubscription) => row.status === "ACTIVE" || row.status === "PAST_DUE";

function ignored(n: AppleNotification, why: string): AppleNotificationResult {
  console.log("[apple] notification ignored:", n.type, n.subtype ?? "", why, n.tx?.originalTransactionId ?? "");
  return "ignored";
}

function proRowOf(tx: AppleTx): Promise<ProSubscription | null> {
  return db.proSubscription.findUnique({ where: { appleOriginalTransactionId: tx.originalTransactionId } });
}

/**
 * A failed renewal or an expiry whose transaction paid an earlier period than the row's (the member resubscribed, or a
 * late resend): the current membership is not the one it speaks of
 */
function isStale(tx: AppleTx, row: ProSubscription): boolean {
  return !!tx.expiresDate && tx.expiresDate < row.currentPeriodEnd;
}

export async function handleAppleNotification(n: AppleNotification): Promise<AppleNotificationResult> {
  switch (n.type) {
    case "SUBSCRIBED":
    case "DID_RENEW":
      if (!n.tx) return ignored(n, "no transaction");
      // A refusal (no member found, not gated…) is recorded and alerted by apply: nothing more to do here
      await applyAppleTransaction(n.tx);
      return "ok";
    case "DID_CHANGE_RENEWAL_STATUS":
      return renewalStatusChanged(n);
    case "DID_FAIL_TO_RENEW":
      return renewalFailed(n);
    case "EXPIRED":
    case "GRACE_PERIOD_EXPIRED":
      return expired(n);
    case "REFUND":
      return refunded(n);
    case "REFUND_REVERSED":
    case "RENEWAL_EXTENDED":
    case "REVOKE":
      return needsAdmin(n);
    default:
      // DID_CHANGE_RENEWAL_PREF too: a plan switch takes effect with the next DID_RENEW
      return ignored(n, "type not handled");
  }
}

/** The member turned auto-renew off (Pro stays until the period ends) or on again */
async function renewalStatusChanged(n: AppleNotification): Promise<AppleNotificationResult> {
  const autoRenew =
    n.renewal?.autoRenewStatus ?? (n.subtype === "AUTO_RENEW_ENABLED" ? true : n.subtype === "AUTO_RENEW_DISABLED" ? false : null);
  if (!n.tx || autoRenew === null) return ignored(n, "no renewal status");
  const row = await proRowOf(n.tx);
  if (!row) return ignored(n, "no Apple Pro row");
  await db.proSubscription.updateMany({
    where: { id: row.id, status: { in: ["ACTIVE", "PAST_DUE"] } },
    data: { cancelAtPeriodEnd: !autoRenew },
  });
  return "ok";
}

/** Apple could not charge the renewal: PAST_DUE (Apple retries) and the Apple failed notice, at most once a day */
async function renewalFailed(n: AppleNotification): Promise<AppleNotificationResult> {
  if (!n.tx) return ignored(n, "no transaction");
  const row = await proRowOf(n.tx);
  if (!row) return ignored(n, "no Apple Pro row");
  if (!isLive(row) || isStale(n.tx, row)) return "ok";
  if (row.status === "ACTIVE") {
    await db.proSubscription.updateMany({ where: { id: row.id, status: "ACTIVE" }, data: { status: "PAST_DUE" } });
  }
  if (row.userId) {
    try {
      await notify({
        userId: row.userId,
        type: "PAYMENT",
        title: PRO_FAILED_TITLE,
        body: PRO_FAILED_APPLE_BODY,
        url: PRO_PAGE_PATH,
        sms: false,
        oncePerDay: "pro-payment-failed",
      });
    } catch (e) {
      console.error("[apple] payment failed notice failed", row.id, e);
    }
  }
  return "ok";
}

/** The subscription ended at Apple (cancelled, billing retry over, grace period over): ENDED and the ended notice once */
async function expired(n: AppleNotification): Promise<AppleNotificationResult> {
  if (!n.tx) return ignored(n, "no transaction");
  const row = await proRowOf(n.tx);
  if (!row) return ignored(n, "no Apple Pro row");
  if (isStale(n.tx, row)) {
    console.log("[apple] expiry of an earlier period, membership kept:", row.id, n.tx.transactionId);
    return "ok";
  }
  const ended = await endProLocally(row.id);
  if (ended && isLive(row) && !row.endedAt && row.userId) {
    try {
      await notify({ userId: row.userId, type: "PAYMENT", title: PRO_ENDED_TITLE, body: PRO_ENDED_BODY, url: PRO_PAGE_PATH, sms: false });
    } catch (e) {
      console.error("[apple] ended notice failed", row.id, e);
    }
  }
  return "ok";
}

/** Apple refunded a transaction: the existing refund path (credits taken back, Pro ended if it paid the current period) */
async function refunded(n: AppleNotification): Promise<AppleNotificationResult> {
  if (!n.tx) return ignored(n, "no transaction");
  const tx = n.tx;
  const payment = await db.payment.findUnique({
    where: { appleTransactionId: tx.transactionId },
    select: { id: true, userId: true, status: true, failureReason: true },
  });
  // Never applied here (no member found, the post never came, or recorded as APPLE_NOT_APPLIED): nothing to reverse
  if (!payment || (payment.status !== "COMPLETED" && payment.status !== "REFUNDED")) {
    const recorded = payment ? `recorded as payment ${payment.id} (${payment.status}, ${payment.failureReason ?? "no reason"})` : "never recorded";
    console.warn("[apple] refund of a transaction never applied:", tx.transactionId, tx.productId, payment?.id ?? "");
    await sendAdminAlert(
      "Apple refund of a purchase never applied",
      `Apple refunded transaction ${tx.transactionId} (original ${tx.originalTransactionId}, ${tx.productId}, ${tx.environment}, ` +
        `${tx.price ?? "?"} ${tx.currency ?? ""}), which was never applied here (${recorded}). Nothing was reversed.`,
      { userId: payment?.userId ?? null },
    );
    return "ok";
  }
  const result = await applyRefund({ paymentId: payment.id, note: "Refunded by Apple" });
  console.log("[apple] refund:", tx.transactionId, payment.id, result);
  return "ok";
}

/**
 * Rare Apple events we do not act on automatically (a refund reversed, a renewal date extended by Apple, Family Sharing
 * access revoked): the admins are told (type, transaction, member) to check by hand. Apple gets 200, so no resends.
 */
async function needsAdmin(n: AppleNotification): Promise<AppleNotificationResult> {
  const tx = n.tx;
  const payment = tx
    ? await db.payment.findUnique({ where: { appleTransactionId: tx.transactionId }, select: { id: true, userId: true } })
    : null;
  const row = tx && !payment?.userId ? await proRowOf(tx) : null;
  const userId = payment?.userId ?? row?.userId ?? null;
  const what = `${n.type}${n.subtype ? ` (${n.subtype})` : ""}`;
  console.warn("[apple] notification needs an admin:", what, tx?.transactionId ?? "", tx?.originalTransactionId ?? "", userId ?? "");
  await sendAdminAlert(
    `Apple ${n.type}: check by hand`,
    `Apple sent ${what} for transaction ${tx?.transactionId ?? "none"} (original ${tx?.originalTransactionId ?? "none"}, ` +
      `${tx?.productId ?? "no product"}, ${tx?.environment ?? "?"}). Member: ${userId ?? "none found"}` +
      `${payment ? `, payment ${payment.id}` : ""}. Nothing was changed automatically.`,
    { userId },
  );
  return "ok";
}
