import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";

export const NO_PRO_ERROR = "لا يوجد اشتراك Pro فعّال.";
export const PRO_MANAGE_FAILED = "تعذّر تحديث الاشتراك الآن. يمكنك المحاولة مرة أخرى بعد قليل.";
/** An Apple subscription can't be cancelled or resumed here (global constraints copy) */
export const PRO_MANAGE_AT_APPLE = "إدارة الاشتراك من إعدادات Apple";

/**
 * POST /api/pro/cancel and /api/pro/resume (website session or app Bearer). `allowDeactivated`: cancel only — a paused
 * member may still stop the renewal (QA WP2-02); resuming waits for reactivation.
 * An Apple subscription: 409 APPLE_MANAGED, nothing changed (only Apple settings can cancel or resume it).
 */
export async function manageProRoute(
  action: (userId: string) => Promise<"ok" | "none" | "apple">,
  cancelAtPeriodEnd: boolean,
  { allowDeactivated = false }: { allowDeactivated?: boolean } = {},
) {
  const result = await requireUser({ allowDeactivated });
  if ("error" in result) return result.error;
  try {
    const outcome = await action(result.session.user.id);
    if (outcome === "none") return NextResponse.json({ error: NO_PRO_ERROR }, { status: 404 });
    if (outcome === "apple") return NextResponse.json({ error: PRO_MANAGE_AT_APPLE, code: "APPLE_MANAGED" }, { status: 409 });
    return NextResponse.json({ ok: true, cancelAtPeriodEnd });
  } catch (e) {
    console.error("[pro] cancel/resume failed", result.session.user.id, e);
    return NextResponse.json({ error: PRO_MANAGE_FAILED }, { status: 502 });
  }
}
