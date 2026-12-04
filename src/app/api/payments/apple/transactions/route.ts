import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { appleIapFor, platformOf } from "@/lib/payments/apple/gate";
import { AppleVerifyError, verifyAppleTransaction } from "@/lib/payments/apple/verify";
import { applyAppleTransaction } from "@/lib/payments/apple/apply";

const NOT_APPLIED_MESSAGE = "لم نتمكن من إضافة هذا الشراء إلى حسابك. يمكنك طلب استرداد المبلغ من Apple.";
const OTHER_ACCOUNT_MESSAGE = "هذا الاشتراك مرتبط بحساب آخر في نصيبك.";

/**
 * The iPhone app posts each StoreKit transaction here (`{ jws }`: its `jwsRepresentation`), signed in with its Bearer
 * token, before it finishes the transaction.
 * - 403 APPLE_IAP_DISABLED: Apple purchases are off for this member or platform (the app keeps the transaction).
 * - 400 INVALID_TRANSACTION: Apple's signature did not check out (the app keeps it).
 * - 503 TRY_AGAIN: the check failed for a passing reason (the app keeps it and posts again later).
 * - 200 `{ status, reason?, message? }`: applied, already applied, or not applied (the app finishes the transaction and
 *   shows `message`).
 */
export async function POST(request: Request) {
  const result = await requireUser();
  if ("error" in result) return result.error;
  const userId = result.session.user.id;

  const me = await db.user.findUnique({ where: { id: userId }, select: { phone: true, country: true } });
  const bearer = request.headers.get("authorization")?.startsWith("Bearer ") ?? false;
  if (!bearer || !appleIapFor(me?.phone, platformOf(request))) {
    return NextResponse.json({ error: "الشراء عبر Apple غير متاح حالياً", code: "APPLE_IAP_DISABLED" }, { status: 403 });
  }

  const body = await request.json().catch(() => null);
  const jws = typeof body?.jws === "string" ? body.jws.trim() : "";
  if (!jws) return NextResponse.json({ error: "عملية الشراء غير صالحة", code: "INVALID_TRANSACTION" }, { status: 400 });

  let tx;
  try {
    tx = await verifyAppleTransaction(jws);
  } catch (e) {
    if (!(e instanceof AppleVerifyError)) throw e;
    console.warn("[apple] transaction not verified:", e.message, { userId, retryable: e.retryable });
    return e.retryable
      ? NextResponse.json({ error: "تعذّر التحقق من الشراء الآن. سنحاول مرة أخرى.", code: "TRY_AGAIN" }, { status: 503 })
      : NextResponse.json({ error: "عملية الشراء غير صالحة", code: "INVALID_TRANSACTION" }, { status: 400 });
  }

  const applied = await applyAppleTransaction(tx, { userId });
  if (applied.status !== "not_applied") return NextResponse.json({ status: applied.status });
  return NextResponse.json({
    status: applied.status,
    reason: applied.reason,
    message: applied.reason === "OTHER_ACCOUNT" ? OTHER_ACCOUNT_MESSAGE : NOT_APPLIED_MESSAGE,
  });
}
