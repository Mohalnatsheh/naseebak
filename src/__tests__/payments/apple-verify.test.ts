import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/**
 * The Apple library is replaced by a fake verifier: a "signed" value is the payload as JSON, and "bad" fails the
 * signature check. Like the real one, a verifier refuses data from another environment and needs an app id for
 * Production.
 */
const constructed = vi.hoisted(() => [] as { environment: string; bundleId: string; appAppleId?: number; online: boolean }[]);
vi.mock("@apple/app-store-server-library", () => {
  enum Environment {
    SANDBOX = "Sandbox",
    PRODUCTION = "Production",
    XCODE = "Xcode",
    LOCAL_TESTING = "LocalTesting",
  }
  enum AutoRenewStatus {
    OFF = 0,
    ON = 1,
  }
  enum VerificationStatus {
    OK = 0,
    VERIFICATION_FAILURE = 1,
    RETRYABLE_VERIFICATION_FAILURE = 2,
  }
  class VerificationException extends Error {
    constructor(public status: number) {
      super("VerificationException " + status);
    }
  }
  const decode = (jws: string, environment: string) => {
    if (jws === "bad") throw new VerificationException(1);
    // Apple's certificate status could not be fetched (Production only): the same data may pass later
    if (jws === "retry" && environment === Environment.PRODUCTION) throw new VerificationException(2);
    if (jws === "retry") throw new VerificationException(1);
    const payload = JSON.parse(jws);
    const env = payload.environment ?? payload.data?.environment;
    if (env !== environment) throw new VerificationException(5);
    return payload;
  };
  class SignedDataVerifier {
    constructor(_roots: Buffer[], online: boolean, private environment: string, bundleId: string, appAppleId?: number) {
      if (environment === Environment.PRODUCTION && appAppleId === undefined) {
        throw new Error("appAppleId is required when the environment is Production");
      }
      constructed.push({ environment, bundleId, appAppleId, online });
    }
    async verifyAndDecodeTransaction(jws: string) {
      return decode(jws, this.environment);
    }
    async verifyAndDecodeRenewalInfo(jws: string) {
      return decode(jws, this.environment);
    }
    async verifyAndDecodeNotification(jws: string) {
      return decode(jws, this.environment);
    }
  }
  return { Environment, AutoRenewStatus, VerificationException, VerificationStatus, SignedDataVerifier };
});

import { verifyAppleTransaction, verifyAppleNotification, AppleVerifyError } from "@/lib/payments/apple/verify";

const BUNDLE = "com.naseebak.naseebakApp";
const PURCHASED = Date.UTC(2026, 11, 4, 10, 0, 0);

function tx(over: Record<string, unknown> = {}) {
  return {
    transactionId: "2000000111",
    originalTransactionId: "2000000100",
    productId: "com.naseebak.pro.monthly",
    bundleId: BUNDLE,
    environment: "Production",
    appAccountToken: "6f1c2a7e-0000-4000-8000-000000000001",
    purchaseDate: PURCHASED,
    expiresDate: PURCHASED + 30 * 86400_000,
    price: 4990,
    currency: "USD",
    ...over,
  };
}
const sign = (payload: unknown) => JSON.stringify(payload);

beforeEach(() => {
  constructed.length = 0;
  vi.stubEnv("APPLE_APP_ID", "1234567890");
  vi.stubEnv("APPLE_IAP_XCODE", "");
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("verifyAppleTransaction", () => {
  it("accepts a Production transaction and shapes it", async () => {
    const t = await verifyAppleTransaction(sign(tx()));
    expect(t).toEqual({
      transactionId: "2000000111",
      originalTransactionId: "2000000100",
      productId: "com.naseebak.pro.monthly",
      bundleId: BUNDLE,
      environment: "Production",
      appAccountToken: "6f1c2a7e-0000-4000-8000-000000000001",
      purchaseDate: new Date(PURCHASED),
      expiresDate: new Date(PURCHASED + 30 * 86400_000),
      price: 4.99,
      currency: "USD",
      revocationDate: null,
    });
    const prod = constructed.find((c) => c.environment === "Production");
    expect(prod).toMatchObject({ bundleId: BUNDLE, appAppleId: 1234567890, online: true });
  });

  it("falls back to Sandbox when Production refuses", async () => {
    const t = await verifyAppleTransaction(sign(tx({ environment: "Sandbox", expiresDate: undefined, price: undefined, currency: undefined, appAccountToken: undefined })));
    expect(t.environment).toBe("Sandbox");
    expect(t.expiresDate).toBeNull();
    expect(t.price).toBeNull();
    expect(t.currency).toBeNull();
    expect(t.appAccountToken).toBeNull();
    expect(constructed.find((c) => c.environment === "Sandbox")?.online).toBe(true);
  });

  it("reads a revocation date", async () => {
    const t = await verifyAppleTransaction(sign(tx({ revocationDate: PURCHASED + 1000 })));
    expect(t.revocationDate).toEqual(new Date(PURCHASED + 1000));
  });

  it("refuses another app's transaction", async () => {
    await expect(verifyAppleTransaction(sign(tx({ bundleId: "com.other.app" })))).rejects.toBeInstanceOf(AppleVerifyError);
  });

  it("refuses a bad signature", async () => {
    const err = await verifyAppleTransaction("bad").catch((e) => e);
    expect(err).toBeInstanceOf(AppleVerifyError);
    expect(err.retryable).toBe(false);
  });

  it("marks a failure retryable when any environment's check failed for a passing reason", async () => {
    const err = await verifyAppleTransaction("retry").catch((e) => e);
    expect(err).toBeInstanceOf(AppleVerifyError);
    expect(err.retryable).toBe(true);
  });

  it("refuses an Xcode transaction in production even with the local flag", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("APPLE_IAP_XCODE", "true");
    await expect(verifyAppleTransaction(sign(tx({ environment: "Xcode" })))).rejects.toBeInstanceOf(AppleVerifyError);
    expect(constructed.some((c) => c.environment === "Xcode")).toBe(false);
  });

  it("refuses an Xcode transaction without the local flag", async () => {
    await expect(verifyAppleTransaction(sign(tx({ environment: "Xcode" })))).rejects.toBeInstanceOf(AppleVerifyError);
  });

  it("accepts an Xcode transaction locally with the flag", async () => {
    vi.stubEnv("APPLE_IAP_XCODE", "true");
    const t = await verifyAppleTransaction(sign(tx({ environment: "Xcode" })));
    expect(t.environment).toBe("Xcode");
  });

  it("says APPLE_APP_ID is missing when Production can't be checked", async () => {
    vi.stubEnv("APPLE_APP_ID", "");
    const err = await verifyAppleTransaction(sign(tx())).catch((e) => e);
    expect(err).toBeInstanceOf(AppleVerifyError);
    expect(err.message).toContain("APPLE_APP_ID");
    // Sandbox still works without it
    const t = await verifyAppleTransaction(sign(tx({ environment: "Sandbox" })));
    expect(t.environment).toBe("Sandbox");
  });
});

describe("verifyAppleNotification", () => {
  it("returns the type, the transaction and the renewal info", async () => {
    const n = await verifyAppleNotification(
      sign({
        notificationType: "DID_RENEW",
        subtype: "BILLING_RECOVERY",
        data: {
          environment: "Sandbox",
          bundleId: BUNDLE,
          signedTransactionInfo: sign(tx({ environment: "Sandbox" })),
          signedRenewalInfo: sign({ environment: "Sandbox", autoRenewStatus: 1, autoRenewProductId: "com.naseebak.pro.yearly" }),
        },
      }),
    );
    expect(n.type).toBe("DID_RENEW");
    expect(n.subtype).toBe("BILLING_RECOVERY");
    expect(n.tx?.transactionId).toBe("2000000111");
    expect(n.tx?.environment).toBe("Sandbox");
    expect(n.renewal).toEqual({ autoRenewStatus: true, autoRenewProductId: "com.naseebak.pro.yearly" });
  });

  it("has no transaction or renewal when Apple sends none", async () => {
    const n = await verifyAppleNotification(sign({ notificationType: "TEST", data: { environment: "Production", bundleId: BUNDLE } }));
    expect(n).toEqual({ type: "TEST", subtype: null, tx: null, renewal: null });
  });

  it("reads auto-renew off", async () => {
    const n = await verifyAppleNotification(
      sign({
        notificationType: "DID_CHANGE_RENEWAL_STATUS",
        subtype: "AUTO_RENEW_DISABLED",
        data: { environment: "Production", bundleId: BUNDLE, signedRenewalInfo: sign({ environment: "Production", autoRenewStatus: 0 }) },
      }),
    );
    expect(n.renewal).toEqual({ autoRenewStatus: false, autoRenewProductId: null });
  });

  it("refuses a bad signature", async () => {
    await expect(verifyAppleNotification("bad")).rejects.toBeInstanceOf(AppleVerifyError);
  });
});
