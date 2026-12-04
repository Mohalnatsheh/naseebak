import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const db = vi.hoisted(() => ({ user: { findUnique: vi.fn() } }));
const apply = vi.hoisted(() => ({ applyAppleTransaction: vi.fn() }));
const verify = vi.hoisted(() => ({ verifyAppleTransaction: vi.fn() }));
vi.mock("@/lib/db", () => ({ db }));
vi.mock("@/lib/auth", () => ({ requireUser: async () => ({ session: { user: { id: "u1" } } }) }));
vi.mock("@/lib/payments/apple/apply", () => apply);
vi.mock("@/lib/payments/apple/verify", async (orig) => {
  const real = await orig<typeof import("@/lib/payments/apple/verify")>();
  return { ...real, verifyAppleTransaction: verify.verifyAppleTransaction };
});

import { POST } from "@/app/api/payments/apple/transactions/route";
import { AppleVerifyError } from "@/lib/payments/apple/verify";

const PHONE = "962796922292";
const TX = { transactionId: "1000" };

function post(body: unknown, headers: Record<string, string> = { "x-app-platform": "ios", authorization: "Bearer nsb_x" }) {
  return new Request("http://x/api/payments/apple/transactions", { method: "POST", headers, body: JSON.stringify(body) });
}

beforeEach(() => {
  vi.clearAllMocks();
  // Refusals are logged on purpose
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.stubEnv("APPLE_IAP_PHONES", PHONE);
  db.user.findUnique.mockResolvedValue({ phone: PHONE, country: "JO" });
  verify.verifyAppleTransaction.mockResolvedValue(TX);
  apply.applyAppleTransaction.mockResolvedValue({ status: "applied" });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("POST /api/payments/apple/transactions", () => {
  it("verifies the JWS and applies it for the caller", async () => {
    const res = await POST(post({ jws: "signed" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "applied" });
    expect(verify.verifyAppleTransaction).toHaveBeenCalledWith("signed");
    expect(apply.applyAppleTransaction).toHaveBeenCalledWith(TX, { userId: "u1" });
  });

  it("403 for the Android app, the website, or a phone off the Apple list (nothing verified)", async () => {
    for (const headers of <Record<string, string>[]>[
      { "x-app-platform": "android", authorization: "Bearer nsb_x" },
      { authorization: "Bearer nsb_x" },
      { "x-app-platform": "ios" },
    ]) {
      const res = await POST(post({ jws: "signed" }, headers));
      expect(res.status).toBe(403);
      expect((await res.json()).code).toBe("APPLE_IAP_DISABLED");
    }
    db.user.findUnique.mockResolvedValue({ phone: "962790000099", country: "JO" });
    expect((await POST(post({ jws: "signed" }))).status).toBe(403);
    expect(verify.verifyAppleTransaction).not.toHaveBeenCalled();
  });

  it("400 INVALID_TRANSACTION on a bad JWS or a missing one", async () => {
    verify.verifyAppleTransaction.mockRejectedValue(new AppleVerifyError("bad signature"));
    const res = await POST(post({ jws: "bad" }));
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("INVALID_TRANSACTION");
    expect((await POST(post({}))).status).toBe(400);
    expect(apply.applyAppleTransaction).not.toHaveBeenCalled();
  });

  it("503 TRY_AGAIN when the check failed for a passing reason", async () => {
    verify.verifyAppleTransaction.mockRejectedValue(new AppleVerifyError("certificate status unavailable", true));
    const res = await POST(post({ jws: "signed" }));
    expect(res.status).toBe(503);
    expect((await res.json()).code).toBe("TRY_AGAIN");
  });

  it("not applied: the reason and the Arabic line for the member", async () => {
    apply.applyAppleTransaction.mockResolvedValue({ status: "not_applied", reason: "ALREADY_PRO" });
    expect(await (await POST(post({ jws: "signed" }))).json()).toEqual({
      status: "not_applied",
      reason: "ALREADY_PRO",
      message: "لم نتمكن من إضافة هذا الشراء إلى حسابك. يمكنك طلب استرداد المبلغ من Apple.",
    });
    apply.applyAppleTransaction.mockResolvedValue({ status: "not_applied", reason: "OTHER_ACCOUNT" });
    expect(await (await POST(post({ jws: "signed" }))).json()).toEqual({
      status: "not_applied",
      reason: "OTHER_ACCOUNT",
      message: "هذا الاشتراك مرتبط بحساب آخر في نصيبك.",
    });
  });

  it("already: 200 with the status only", async () => {
    apply.applyAppleTransaction.mockResolvedValue({ status: "already" });
    const res = await POST(post({ jws: "signed" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "already" });
  });
});
