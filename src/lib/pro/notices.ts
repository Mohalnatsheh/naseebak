/** Texts of Pro notices shared by several modules (db-free, so no module cycle between the webhook and manage code) */
/** Pro became live (a first paid Stripe invoice, a new Apple subscription) */
export const PRO_STARTED_TITLE = "أصبحت عضوية Pro فعّالة";
export const PRO_STARTED_BODY = "يمكنك الآن إرسال الصور والرسائل الصوتية في المحادثات.";
export const PRO_ENDED_TITLE = "انتهت عضوية Pro";
export const PRO_ENDED_BODY = "يمكنك الاشتراك في Pro من جديد في أي وقت من صفحة عضوية Pro.";
/** A renewal payment failed: there is no card update here (Stripe retries), so say what happens and what can be done */
export const PRO_FAILED_TITLE = "تعذّر تجديد اشتراك Pro";
export const PRO_FAILED_BODY = "سنحاول الدفع مرة أخرى خلال الأيام القادمة. إن انتهت العضوية يمكنك الاشتراك من جديد ببطاقة أخرى من صفحة عضوية Pro.";
/** The same for an Apple subscription (DID_FAIL_TO_RENEW): Apple retries, the payment method is changed at Apple */
export const PRO_FAILED_APPLE_BODY = "تعذّر تجديد اشتراك Pro عبر Apple. حدّث طريقة الدفع في إعدادات Apple.";
/**
 * A paid Pro invoice that did not make Pro live (QA WEB-PAY-05). The policy refunds such a payment in full, and refunds
 * are made by an admin (owner rule), so the notice promises the team's refund (QA WP2-03). Its credits, granted like any
 * paid invoice, are told here in the same notice, not in a separate «رصيد Pro» (QA WP2-08).
 */
export const PRO_NOT_LIVE_TITLE = "دفعة Pro إضافية";
export const PRO_DUPLICATE_BODY = "وصلتنا دفعة لاشتراك Pro ثانٍ بينما اشتراكك فعّال، فأوقفنا الاشتراك الثاني. سيستردّ فريق نصيبك مبلغ هذه الدفعة إلى بطاقتك.";
export const PRO_AFTER_END_BODY = "وصلتنا دفعة تجديد بعد انتهاء عضوية Pro، ولم تُستأنف العضوية. سيستردّ فريق نصيبك مبلغ هذه الدفعة إلى بطاقتك.";
/** The credits line added when the not-live payment granted credits; `count` from arabicCount */
export function proNotLiveCreditsLine(count: string): string {
  return `أُضيف ${count} إلى رصيدك من هذه الدفعة، ويُزال عند استردادها.`;
}
/** Added to the refund notice when the refunded payment paid the current period (QA WP2-04) */
export const PRO_REFUND_ENDED_LINE = "وانتهت عضوية Pro.";

/** The member paused or asked to delete the account: renewal stops at the period end, no refund (IOS-H01 ruling) */
export const PRO_LEAVE_TITLE = "توقّف تجديد Pro";
export function proLeaveBody(reason: "paused" | "deletion", date: string): string {
  return reason === "paused"
    ? `أوقفت حسابك مؤقتاً، فأوقفنا تجديد اشتراك Pro دون استرداد. تبقى مزايا Pro حتى ${date}، ويمكنك متابعة الاشتراك من صفحة عضوية Pro بعد إعادة تفعيل حسابك.`
    : `طلبت حذف حسابك، فأوقفنا تجديد اشتراك Pro دون استرداد. تبقى مزايا Pro حتى ${date} ما لم يُحذف الحساب قبل ذلك.`;
}

/**
 * The member paused or asked to delete the account while a renewal payment was failing (PAST_DUE): Stripe would keep
 * retrying the open invoice, so Pro ends now, with no further charge and no refund (QA WP2-05 ruling). Title: PRO_ENDED_TITLE
 */
export function proLeavePastDueBody(reason: "paused" | "deletion"): string {
  return reason === "paused"
    ? "أوقفت حسابك مؤقتاً بينما لم يكتمل دفع تجديد Pro، فأنهينا العضوية دون أي دفعة أخرى ودون استرداد. يمكنك الاشتراك من جديد بعد إعادة تفعيل حسابك."
    : "طلبت حذف حسابك بينما لم يكتمل دفع تجديد Pro، فأنهينا العضوية دون أي دفعة أخرى ودون استرداد.";
}

/**
 * The member paused or asked to delete the account with an Apple Pro subscription: we can't stop Apple's renewal, so the
 * member is told to cancel it in Apple settings. `ended`: a failing renewal (PAST_DUE) ended Pro here, but Apple may
 * still charge until it is cancelled there. Title: PRO_LEAVE_APPLE_TITLE, or PRO_ENDED_TITLE when `ended`
 */
export const PRO_LEAVE_APPLE_TITLE = "ألغِ تجديد Pro من إعدادات Apple";
export const PRO_APPLE_CANCEL_LINE = "اشتراك Pro عبر Apple لا يُلغى من نصيبك: ألغِ التجديد من إعدادات Apple → الاشتراكات.";
export function proLeaveAppleBody(reason: "paused" | "deletion", ended: boolean): string {
  const what = reason === "paused" ? "أوقفت حسابك مؤقتاً" : "طلبت حذف حسابك";
  const head = ended ? `${what} بينما لم يكتمل دفع تجديد Pro، فأنهينا العضوية دون استرداد.` : `${what}.`;
  return `${head} ${PRO_APPLE_CANCEL_LINE}`;
}
