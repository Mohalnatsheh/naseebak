import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// The real notification handler, refund and Pro code over the in-memory database of the Pro tests. Apple's verification
// and the transaction apply step (tested in apple-apply) are fakes; Stripe must never be called for an Apple row.
const fake = vi.hoisted(() => ({ current: null as unknown as ReturnType<typeof import("../pro/fake-db").createFakeDb> }));
vi.mock("@/lib/db", async () => {
  const { createFakeDb } = await import("../pro/fake-db");
  fake.current = createFakeDb();
  return { db: fake.current.db };
});
const applyMock = vi.hoisted(() => ({ applyAppleTransaction: vi.fn() }));
vi.mock("@/lib/payments/apple/apply", () => applyMock);
const refundSpy = vi.hoisted(() => ({ applyRefund: null as unknown as ReturnType<typeof vi.fn> }));
vi.mock("@/lib/payments/refund", async (orig) => {
  const real = await orig<typeof import("@/lib/payments/refund")>();
  refundSpy.applyRefund = vi.fn(real.applyRefund);
  return { ...real, applyRefund: refundSpy.applyRefund };
});
const verifyMock = vi.hoisted(() => ({ verifyAppleNotification: vi.fn() }));
vi.mock("@/lib/payments/apple/verify", async (orig) => {
  const real = await orig<typeof import("@/lib/payments/apple/verify")>();
  return { ...real, verifyAppleNotification: verifyMock.verifyAppleNotification };
});
const stripe = vi.hoisted(() => ({ getStripe: vi.fn(() => { throw new Error("Stripe called for an Apple row"); }) }));
vi.mock("@/lib/stripe", () => stripe);
const notifyMock = vi.hoisted(() => ({ notify: vi.fn(async () => {}) }));
const alertMock = vi.hoisted(() => ({ sendAdminAlert: vi.fn(async () => {}) }));
vi.mock("@/lib/notify", () => notifyMock);
vi.mock("@/lib/admin-alert", () => alertMock);

import { handleAppleNotification } from "@/lib/payments/apple/notifications";
import { POST } from "@/app/api/payments/apple/notifications/route";
import { AppleVerifyError, type AppleNotification, type AppleTx } from "@/lib/payments/apple/verify";
import { isPro } from "@/lib/pro/status";

const DAY = 86400_000;
const s = () => fake.current.store;
const periodEnd = () => new Date(Date.now() + 20 * DAY);

function tx(over: Partial<AppleTx> = {}): AppleTx {
  return {
    transactionId: "2000",
    originalTransactionId: "1000",
    productId: "com.naseebak.pro.monthly",
    bundleId: "com.naseebak.naseebakApp",
    environment: "Production",
    appAccountToken: null,
    purchaseDate: new Date(Date.now() - 10 * DAY),
    expiresDate: periodEnd(),
    price: 4.99,
    currency: "USD",
    revocationDate: null,
    ...over,
  };
}
const note = (type: string, over: Partial<AppleNotification> = {}): AppleNotification => ({
  type,
  subtype: null,
  tx: tx(),
  renewal: null,
  ...over,
});

function addAppleSub(over: Record<string, unknown> = {}) {
  const row = {
    id: "ps1", userId: "u1", country: "JO", plan: "MONTHLY", status: "ACTIVE", stripeSubscriptionId: null,
    appleOriginalTransactionId: "1000", appleEnvironment: "Production", currentPeriodEnd: periodEnd(),
    cancelAtPeriodEnd: false, price: 4.99, currency: "USD", creditsPerGrant: 5, grantsMade: 1, nextCreditGrantAt: null,
    endedAt: null, createdAt: new Date(Date.now() - 40 * DAY), ...over,
  };
  s().subs.push(row);
  return row;
}

function addApplePayment(id: string, appleTransactionId: string, over: Record<string, unknown> = {}) {
  s().payments.push({
    id, userId: "u1", type: "SUBSCRIPTION", planName: "pro_monthly", amount: 4.99, currency: "USD", provider: "APPLE",
    status: "COMPLETED", providerTxId: appleTransactionId, appleTransactionId, proSubscriptionId: "ps1",
    createdAt: new Date(), ...over,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  const st = s();
  st.subs.length = 0;
  st.payments.length = 0;
  st.grants.length = 0;
  st.ledger.length = 0;
  st.users.length = 0;
  st.users.push({ id: "u1", country: "JO", matchCredits: 30 });
  applyMock.applyAppleTransaction.mockResolvedValue({ status: "applied" });
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe("handleAppleNotification: purchases and renewals", () => {
  it("SUBSCRIBED and DID_RENEW apply the transaction (the same path as the app's post)", async () => {
    const t = tx();
    expect(await handleAppleNotification(note("SUBSCRIBED", { subtype: "INITIAL_BUY", tx: t }))).toBe("ok");
    expect(await handleAppleNotification(note("DID_RENEW", { tx: t }))).toBe("ok");
    expect(applyMock.applyAppleTransaction).toHaveBeenCalledTimes(2);
    expect(applyMock.applyAppleTransaction).toHaveBeenNthCalledWith(1, t);
    expect(applyMock.applyAppleTransaction).toHaveBeenNthCalledWith(2, t);
  });

  it("a renewal apply refuses (no member found) is still handled: apply already alerted the admins", async () => {
    applyMock.applyAppleTransaction.mockResolvedValue({ status: "not_applied", reason: "NO_MEMBER" });
    expect(await handleAppleNotification(note("DID_RENEW"))).toBe("ok");
    expect(alertMock.sendAdminAlert).not.toHaveBeenCalled();
  });

  it("a renewal without a transaction is ignored", async () => {
    expect(await handleAppleNotification(note("DID_RENEW", { tx: null }))).toBe("ignored");
    expect(applyMock.applyAppleTransaction).not.toHaveBeenCalled();
  });
});

describe("handleAppleNotification: renewal status", () => {
  it("auto-renew off sets cancelAtPeriodEnd, on clears it; Pro stays until the period ends", async () => {
    addAppleSub();
    const off = note("DID_CHANGE_RENEWAL_STATUS", { subtype: "AUTO_RENEW_DISABLED", renewal: { autoRenewStatus: false, autoRenewProductId: null } });
    expect(await handleAppleNotification(off)).toBe("ok");
    expect(s().subs[0]).toMatchObject({ cancelAtPeriodEnd: true, status: "ACTIVE" });
    expect(await isPro("u1")).toBe(true);
    const on = note("DID_CHANGE_RENEWAL_STATUS", { subtype: "AUTO_RENEW_ENABLED", renewal: { autoRenewStatus: true, autoRenewProductId: null } });
    expect(await handleAppleNotification(on)).toBe("ok");
    expect(s().subs[0].cancelAtPeriodEnd).toBe(false);
    expect(notifyMock.notify).not.toHaveBeenCalled();
  });

  it("an Apple subscription we have no row for is ignored", async () => {
    const off = note("DID_CHANGE_RENEWAL_STATUS", { renewal: { autoRenewStatus: false, autoRenewProductId: null } });
    expect(await handleAppleNotification(off)).toBe("ignored");
  });
});

describe("handleAppleNotification: failed renewal", () => {
  it("PAST_DUE and the Apple failed notice (no card wording), at most once a day", async () => {
    addAppleSub();
    expect(await handleAppleNotification(note("DID_FAIL_TO_RENEW"))).toBe("ok");
    expect(s().subs[0].status).toBe("PAST_DUE");
    expect(notifyMock.notify).toHaveBeenCalledTimes(1);
    const [n] = notifyMock.notify.mock.calls[0] as unknown as [Record<string, unknown>];
    expect(n).toMatchObject({
      userId: "u1",
      type: "PAYMENT",
      title: "تعذّر تجديد اشتراك Pro",
      body: "تعذّر تجديد اشتراك Pro عبر Apple. حدّث طريقة الدفع في إعدادات Apple.",
      url: "/dashboard/pro",
      sms: false,
      oncePerDay: "pro-payment-failed",
    });
    expect(n.body).not.toContain("بطاقة");
  });

  it("a failed renewal of an earlier period (the member resubscribed since) keeps the current membership", async () => {
    addAppleSub({ currentPeriodEnd: new Date(Date.now() + 30 * DAY) });
    expect(await handleAppleNotification(note("DID_FAIL_TO_RENEW", { tx: tx({ expiresDate: new Date(Date.now() - DAY) }) }))).toBe("ok");
    expect(s().subs[0].status).toBe("ACTIVE");
    expect(notifyMock.notify).not.toHaveBeenCalled();
  });

  it("an ended membership is left alone; no row is ignored", async () => {
    addAppleSub({ status: "ENDED", endedAt: new Date() });
    expect(await handleAppleNotification(note("DID_FAIL_TO_RENEW"))).toBe("ok");
    expect(s().subs[0].status).toBe("ENDED");
    expect(notifyMock.notify).not.toHaveBeenCalled();
    expect(await handleAppleNotification(note("DID_FAIL_TO_RENEW", { tx: tx({ originalTransactionId: "9999" }) }))).toBe("ignored");
  });
});

describe("handleAppleNotification: expiry", () => {
  it.each(["EXPIRED", "GRACE_PERIOD_EXPIRED"])("%s ends Pro here and tells the member once", async (type) => {
    addAppleSub({ status: "PAST_DUE" });
    expect(await handleAppleNotification(note(type, { subtype: "VOLUNTARY" }))).toBe("ok");
    expect(s().subs[0].status).toBe("ENDED");
    expect(s().subs[0].endedAt).toBeInstanceOf(Date);
    expect(await isPro("u1")).toBe(false);
    expect(notifyMock.notify).toHaveBeenCalledTimes(1);
    expect(notifyMock.notify).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "u1", type: "PAYMENT", title: "انتهت عضوية Pro", url: "/dashboard/pro", sms: false }),
    );
    // Apple resends: no second notice
    expect(await handleAppleNotification(note(type))).toBe("ok");
    expect(notifyMock.notify).toHaveBeenCalledTimes(1);
  });

  it("an expiry of an earlier period (the member resubscribed since) keeps the current membership", async () => {
    addAppleSub({ currentPeriodEnd: new Date(Date.now() + 30 * DAY) });
    expect(await handleAppleNotification(note("EXPIRED", { tx: tx({ expiresDate: new Date(Date.now() - DAY) }) }))).toBe("ok");
    expect(s().subs[0].status).toBe("ACTIVE");
    expect(notifyMock.notify).not.toHaveBeenCalled();
  });

  it("an original transaction id with no row is ignored", async () => {
    expect(await handleAppleNotification(note("EXPIRED"))).toBe("ignored");
    expect(await handleAppleNotification(note("GRACE_PERIOD_EXPIRED"))).toBe("ignored");
  });
});

describe("handleAppleNotification: refunds", () => {
  it("a credit pack refund calls applyRefund once: credits taken back, payment REFUNDED; a resend changes nothing", async () => {
    s().payments.push({
      id: "pk1", userId: "u1", type: "PACKAGE", planName: "launch_25", amount: 7.99, currency: "USD", provider: "APPLE",
      status: "COMPLETED", providerTxId: "3000", appleTransactionId: "3000", createdAt: new Date(),
    });
    const refund = note("REFUND", { tx: tx({ transactionId: "3000", originalTransactionId: "3000", productId: "com.naseebak.credits.25", expiresDate: null }) });
    expect(await handleAppleNotification(refund)).toBe("ok");
    expect(refundSpy.applyRefund).toHaveBeenCalledTimes(1);
    expect(refundSpy.applyRefund).toHaveBeenCalledWith(expect.objectContaining({ paymentId: "pk1" }));
    expect(s().payments[0].status).toBe("REFUNDED");
    expect(s().users[0].matchCredits).toBe(5);
    expect(s().ledger).toHaveLength(1);
    expect(s().ledger[0]).toMatchObject({ userId: "u1", delta: -25, reason: "REFUND", refId: "pk1" });

    expect(await handleAppleNotification(refund)).toBe("ok");
    expect(s().users[0].matchCredits).toBe(5);
    expect(s().ledger).toHaveLength(1);
  });

  it("a refund of the latest Pro payment takes its credits back and ends Pro, never calling Stripe", async () => {
    addAppleSub();
    addApplePayment("pay1", "2000");
    s().grants.push({ id: "g1", key: "apple:2000", subscriptionId: "ps1", paymentId: "pay1", userId: "u1", credits: 5, takenBack: false, createdAt: new Date() });
    expect(await handleAppleNotification(note("REFUND"))).toBe("ok");
    expect(s().payments[0].status).toBe("REFUNDED");
    expect(s().users[0].matchCredits).toBe(25);
    expect(s().subs[0].status).toBe("ENDED");
    expect(stripe.getStripe).not.toHaveBeenCalled();
    expect(await isPro("u1")).toBe(false);
  });

  it("a refund of a transaction we never applied: nothing to reverse, logged and the admins are told", async () => {
    expect(await handleAppleNotification(note("REFUND", { tx: tx({ transactionId: "7777" }) }))).toBe("ok");
    expect(refundSpy.applyRefund).not.toHaveBeenCalled();
    expect(alertMock.sendAdminAlert).toHaveBeenCalledTimes(1);
    const [subject, text] = alertMock.sendAdminAlert.mock.calls[0] as unknown as [string, string];
    expect(subject).toContain("Apple refund");
    expect(text).toContain("7777");
  });

  it("a refund of a transaction recorded as not applied (FAILED APPLE_NOT_APPLIED) alerts the admins too; nothing is reversed", async () => {
    s().payments.push({
      id: "nf1", userId: "u1", type: "PACKAGE", planName: null, amount: 7.99, currency: "USD", provider: "APPLE",
      status: "FAILED", failureReason: "APPLE_NOT_APPLIED:NOT_GATED", providerTxId: "4000", appleTransactionId: "4000", createdAt: new Date(),
    });
    const refund = note("REFUND", { tx: tx({ transactionId: "4000", originalTransactionId: "4000", productId: "com.naseebak.credits.25", expiresDate: null }) });
    expect(await handleAppleNotification(refund)).toBe("ok");
    expect(refundSpy.applyRefund).not.toHaveBeenCalled();
    expect(s().payments[0].status).toBe("FAILED");
    expect(s().users[0].matchCredits).toBe(30);
    expect(alertMock.sendAdminAlert).toHaveBeenCalledTimes(1);
    const [subject, text, about] = alertMock.sendAdminAlert.mock.calls[0] as unknown as [string, string, unknown];
    expect(subject).toContain("Apple refund");
    expect(text).toContain("4000");
    expect(text).toContain("APPLE_NOT_APPLIED:NOT_GATED");
    expect(about).toEqual({ userId: "u1" });
  });

  it("an Apple refund notice never mentions a card", async () => {
    s().payments.push({
      id: "pk1", userId: "u1", type: "PACKAGE", planName: "launch_25", amount: 7.99, currency: "USD", provider: "APPLE",
      status: "COMPLETED", providerTxId: "3000", appleTransactionId: "3000", createdAt: new Date(),
    });
    await handleAppleNotification(note("REFUND", { tx: tx({ transactionId: "3000", originalTransactionId: "3000", expiresDate: null }) }));
    const [n] = notifyMock.notify.mock.calls[0] as unknown as [{ title: string; body: string }];
    expect(n.title).toBe("تم استرداد المبلغ");
    expect(n.body).toContain("عبر Apple");
    expect(n.body).not.toContain("بطاقت");
  });
});

describe("handleAppleNotification: other types", () => {
  it.each(["REFUND_REVERSED", "RENEWAL_EXTENDED", "REVOKE"])("%s alerts the admins with the type, transaction and member, and answers ok", async (type) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    addAppleSub();
    addApplePayment("pay1", "2000");
    expect(await handleAppleNotification(note(type))).toBe("ok");
    expect(alertMock.sendAdminAlert).toHaveBeenCalledTimes(1);
    const [title, body, opts] = alertMock.sendAdminAlert.mock.calls[0] as unknown as [string, string, { userId: string | null }];
    expect(title).toContain(type);
    expect(body).toContain(type);
    expect(body).toContain("2000");
    expect(body).toContain("u1");
    expect(opts).toEqual({ userId: "u1" });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("[apple]"), type, "2000", "1000", "u1");
    // Nothing changed automatically
    expect(s().subs[0]).toMatchObject({ status: "ACTIVE" });
    expect(s().payments[0]).toMatchObject({ status: "COMPLETED" });
    expect(refundSpy.applyRefund).not.toHaveBeenCalled();
  });

  it("an admin-only type finds the member by the Apple Pro row when the transaction was never recorded", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    addAppleSub();
    expect(await handleAppleNotification(note("RENEWAL_EXTENDED", { tx: tx({ transactionId: "3000" }) }))).toBe("ok");
    expect(alertMock.sendAdminAlert).toHaveBeenCalledWith(expect.any(String), expect.stringContaining("3000"), { userId: "u1" });
  });

  it("an admin-only type with no transaction still alerts, with no member", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await handleAppleNotification(note("REVOKE", { tx: null }))).toBe("ok");
    expect(alertMock.sendAdminAlert).toHaveBeenCalledWith(expect.stringContaining("REVOKE"), expect.stringContaining("none"), { userId: null });
  });

  it("DID_CHANGE_RENEWAL_PREF is ignored (the plan changes on the next DID_RENEW)", async () => {
    addAppleSub();
    const pref = note("DID_CHANGE_RENEWAL_PREF", { subtype: "DOWNGRADE", renewal: { autoRenewStatus: true, autoRenewProductId: "com.naseebak.pro.weekly" } });
    expect(await handleAppleNotification(pref)).toBe("ignored");
    expect(s().subs[0]).toMatchObject({ plan: "MONTHLY", status: "ACTIVE", cancelAtPeriodEnd: false });
  });

  it("unknown types are ignored", async () => {
    expect(await handleAppleNotification(note("TEST", { tx: null }))).toBe("ignored");
    expect(await handleAppleNotification(note("CONSUMPTION_REQUEST"))).toBe("ignored");
    expect(applyMock.applyAppleTransaction).not.toHaveBeenCalled();
  });
});

describe("POST /api/payments/apple/notifications", () => {
  const post = (body: unknown) =>
    POST(new Request("http://localhost/api/payments/apple/notifications", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } }));

  it("verifies the signed payload and answers 200 with the result", async () => {
    verifyMock.verifyAppleNotification.mockResolvedValue(note("DID_RENEW"));
    const res = await post({ signedPayload: "jws.payload.sig" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ result: "ok" });
    expect(verifyMock.verifyAppleNotification).toHaveBeenCalledWith("jws.payload.sig");
    expect(applyMock.applyAppleTransaction).toHaveBeenCalledTimes(1);
  });

  it("an unknown type is 200 ignored", async () => {
    verifyMock.verifyAppleNotification.mockResolvedValue(note("SOMETHING_NEW", { tx: null }));
    const res = await post({ signedPayload: "x" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ result: "ignored" });
  });

  it("a bad signature is 400 and nothing is handled", async () => {
    verifyMock.verifyAppleNotification.mockRejectedValue(new AppleVerifyError("bad signature"));
    const res = await post({ signedPayload: "x" });
    expect(res.status).toBe(400);
    expect(applyMock.applyAppleTransaction).not.toHaveBeenCalled();
  });

  it("a passing verification failure (retryable) is 500, so Apple sends it again", async () => {
    verifyMock.verifyAppleNotification.mockRejectedValue(new AppleVerifyError("OCSP unreachable", true));
    expect((await post({ signedPayload: "x" })).status).toBe(500);
  });

  it("a missing payload is 400", async () => {
    expect((await post({})).status).toBe(400);
    expect((await POST(new Request("http://localhost/x", { method: "POST", body: "not json" }))).status).toBe(400);
    expect(verifyMock.verifyAppleNotification).not.toHaveBeenCalled();
  });

  it("a handler failure after verification is logged [apple], alerts the admins and answers 500 so Apple retries", async () => {
    verifyMock.verifyAppleNotification.mockResolvedValue(note("DID_RENEW"));
    applyMock.applyAppleTransaction.mockRejectedValue(new Error("db connection lost"));
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await post({ signedPayload: "x" });
    expect(res.status).toBe(500);
    expect(err.mock.calls.some((c) => String(c[0]).includes("[apple]"))).toBe(true);
    expect(alertMock.sendAdminAlert).toHaveBeenCalledWith(expect.stringContaining("Apple notification"), expect.stringContaining("db connection lost"), expect.anything());
  });
});
