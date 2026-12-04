import { NextResponse } from "next/server";
import { sendAdminAlert } from "@/lib/admin-alert";
import { AppleVerifyError, verifyAppleNotification, type AppleNotification } from "@/lib/payments/apple/verify";
import { handleAppleNotification } from "@/lib/payments/apple/notifications";

/**
 * App Store Server Notifications V2 (public: Apple calls it, set in App Store Connect for production and sandbox).
 * Body `{ signedPayload }`, verified with Apple's root certificates before anything is read from it.
 * - 400: no payload, or Apple's signature did not check out (not Apple's, or another app's).
 * - 500: the check failed for a passing reason (`AppleVerifyError.retryable`), so Apple sends it again.
 * - 200 `{ result: "ok" | "ignored" }`: handled, or a type we don't act on.
 * - 500 when handling a verified notification throws (logged `[apple]`, admins alerted): every handler is safe to
 *   repeat, so Apple's retries (over about three days) finish the work once the cause (db down, a deploy) has passed.
 *   One rule for every throw, rather than guessing which errors are transient.
 */
export async function POST(request: Request) {
  const body = await request.json().catch(() => null);
  const signedPayload = typeof body?.signedPayload === "string" ? body.signedPayload.trim() : "";
  if (!signedPayload) return NextResponse.json({ error: "missing signedPayload" }, { status: 400 });

  let n: AppleNotification;
  try {
    n = await verifyAppleNotification(signedPayload);
  } catch (e) {
    if (!(e instanceof AppleVerifyError)) {
      console.error("[apple] notification verification threw:", e);
      throw e;
    }
    console.warn("[apple] notification not verified:", e.message, { retryable: e.retryable });
    return NextResponse.json({ error: "not verified" }, { status: e.retryable ? 500 : 400 });
  }

  try {
    const result = await handleAppleNotification(n);
    return NextResponse.json({ result });
  } catch (e) {
    const what = `${n.type}${n.subtype ? `/${n.subtype}` : ""}`;
    console.error("[apple] notification failed:", what, n.tx?.transactionId ?? "", n.tx?.originalTransactionId ?? "", e);
    await sendAdminAlert(
      "Apple notification failed",
      `Handling Apple notification ${what} (transaction ${n.tx?.transactionId ?? "none"}, original ` +
        `${n.tx?.originalTransactionId ?? "none"}) failed: ${e instanceof Error ? e.message : String(e)}. ` +
        "Apple will send it again; check the server log if this repeats.",
      {},
    );
    return NextResponse.json({ error: "failed" }, { status: 500 });
  }
}
