import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Prisma } from "@prisma/client";

// The real apply and grant code over the in-memory database of the Pro tests (money followed over several posts)
const fake = vi.hoisted(() => ({ current: null as unknown as ReturnType<typeof import("../pro/fake-db").createFakeDb> }));
vi.mock("@/lib/db", async () => {
  const { createFakeDb } = await import("../pro/fake-db");
  fake.current = createFakeDb(() => new Date("2026-12-04T10:00:00Z"));
  // Payment.appleTransactionId is unique, like the schema
  const create = fake.current.db.payment.create;
  fake.current.db.payment.create = async (a: { data: Record<string, unknown> }) => {
    const id = a.data.appleTransactionId;
    if (id != null && fake.current.store.payments.some((p) => p.appleTransactionId === id)) {
      throw new Prisma.PrismaClientKnownRequestError("Unique constraint", { code: "P2002", clientVersion: "test" });
    }
    return create(a);
  };
  // Transactions run one at a time, as Postgres serialises two inserts of one unique key (the loser fails with P2002)
  const run = fake.current.db.$transaction;
  let queue: Promise<unknown> = Promise.resolve();
  fake.current.db.$transaction = <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => {
    const next = queue.then(() => run(fn));
    queue = next.catch(() => {});
    return next;
  };
  return { db: fake.current.db };
});
// The real keyed grant, which a test can make fail once (after the payment is committed)
const grantFail = vi.hoisted(() => ({ once: false }));
vi.mock("@/lib/pro/grants", async (orig) => {
  const real = await orig<typeof import("@/lib/pro/grants")>();
  return {
    ...real,
    grantProCredits: async (...a: Parameters<typeof real.grantProCredits>) => {
      if (grantFail.once) {
        grantFail.once = false;
        throw new Error("db connection lost");
      }
      return real.grantProCredits(...a);
    },
  };
});
const notifyMock = vi.hoisted(() => ({ notify: vi.fn(async () => {}) }));
const alertMock = vi.hoisted(() => ({ sendAdminAlert: vi.fn(async () => {}) }));
vi.mock("@/lib/notify", () => notifyMock);
vi.mock("@/lib/admin-alert", () => alertMock);
const country = vi.hoisted(() => ({
  settings: {} as Record<string, unknown>,
}));
vi.mock("@/lib/countries/settings", async (orig) => {
  const real = await orig<typeof import("@/lib/countries/settings")>();
  return { ...real, getCountrySettings: async () => country.settings };
});
// A sale offer running now: never applies to an Apple purchase
vi.mock("@/lib/settings", async (orig) => {
  const real = await orig<typeof import("@/lib/settings")>();
  return { ...real, activeOfferFor: async () => ({ percent: 50 }) };
});

import { applyAppleTransaction } from "@/lib/payments/apple/apply";
import type { AppleTx } from "@/lib/payments/apple/verify";

const PHONE = "962796922292";
const TOKEN = "6f1c2a7e-0000-4000-8000-000000000001";
const DAY = 86400_000;
const T0 = new Date("2026-12-04T10:00:00Z");

const s = () => fake.current.store;
const user = (id = "u1") => s().users.find((u) => u.id === id)!;

function tx(over: Partial<AppleTx> = {}): AppleTx {
  return {
    transactionId: "1000",
    originalTransactionId: "1000",
    productId: "com.naseebak.credits.25",
    bundleId: "com.naseebak.naseebakApp",
    environment: "Production",
    appAccountToken: TOKEN,
    purchaseDate: T0,
    expiresDate: null,
    price: 7.99,
    currency: "USD",
    revocationDate: null,
    ...over,
  };
}
const monthly = (over: Partial<AppleTx> = {}) =>
  tx({ productId: "com.naseebak.pro.monthly", expiresDate: new Date(T0.getTime() + 30 * DAY), price: 4.99, ...over });

beforeEach(() => {
  vi.clearAllMocks();
  // The code reads the real clock: held at T0, or the dates below run out as time passes
  vi.useFakeTimers({ now: T0, toFake: ["Date"] });
  grantFail.once = false;
  // Refusals are logged on purpose
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const st = s();
  st.subs.length = 0;
  st.payments.length = 0;
  st.grants.length = 0;
  st.ledger.length = 0;
  st.users.length = 0;
  st.users.push({ id: "u1", phone: PHONE, country: "JO", matchCredits: 0, appleAccountToken: TOKEN });
  st.users.push({ id: "u2", phone: "962790000099", country: "JO", matchCredits: 0, appleAccountToken: "other-token" });
  country.settings = {
    code: "JO",
    active: true,
    purchasesEnabled: true,
    pricesApproved: true,
    packagePrices: null,
    proPlans: { weekly: { enabled: true, price: 1.5, credits: 1 }, monthly: { enabled: true, price: 4, credits: 5 }, yearly: { enabled: true, price: 40, credits: 10 } },
  };
  vi.stubEnv("APPLE_IAP_PHONES", "0796922292");
  vi.stubEnv("EXTRA_TEST_PHONES", "");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("applyAppleTransaction: credit packs", () => {
  it("adds the pack once (payment, credits, ledger, notice), then answers already", async () => {
    expect(await applyAppleTransaction(tx(), { userId: "u1" })).toEqual({ status: "applied" });
    expect(user().matchCredits).toBe(25);
    expect(s().payments).toHaveLength(1);
    expect(s().payments[0]).toMatchObject({
      userId: "u1",
      provider: "APPLE",
      type: "PACKAGE",
      status: "COMPLETED",
      planName: "launch_25",
      amount: 7.99,
      currency: "USD",
      appleTransactionId: "1000",
    });
    expect(s().ledger).toEqual([expect.objectContaining({ userId: "u1", delta: 25, reason: "PURCHASE", refId: s().payments[0].id })]);
    expect(notifyMock.notify).toHaveBeenCalledWith(expect.objectContaining({ userId: "u1", title: "تم شراء الرصيد بنجاح" }));

    expect(await applyAppleTransaction(tx(), { userId: "u1" })).toEqual({ status: "already" });
    // The notification path finds the member by the token
    expect(await applyAppleTransaction(tx())).toEqual({ status: "already" });
    expect(user().matchCredits).toBe(25);
    expect(s().payments).toHaveLength(1);
  });

  it("records the package price when Apple sends none, and never adds a sale offer's bonus", async () => {
    await applyAppleTransaction(tx({ productId: "com.naseebak.credits.10", price: null, currency: null }), { userId: "u1" });
    expect(s().payments[0]).toMatchObject({ planName: "launch_10", amount: 3, currency: "JOD" });
    expect(user().matchCredits).toBe(10);
  });

  it("two posts of one transaction at once add the credits once", async () => {
    const [a, b] = await Promise.all([applyAppleTransaction(tx(), { userId: "u1" }), applyAppleTransaction(tx())]);
    expect([a.status, b.status].sort()).toEqual(["already", "applied"]);
    expect(user().matchCredits).toBe(25);
    expect(s().payments).toHaveLength(1);
  });
});

describe("applyAppleTransaction: refusals", () => {
  it("another account's token: not applied (OTHER_ACCOUNT) with an alert, never recorded against the transaction", async () => {
    const t = tx({ appAccountToken: "other-token" });
    expect(await applyAppleTransaction(t, { userId: "u1" })).toEqual({ status: "not_applied", reason: "OTHER_ACCOUNT" });
    expect(user().matchCredits).toBe(0);
    expect(user("u2").matchCredits).toBe(0);
    expect(s().payments).toHaveLength(0);
    expect(alertMock.sendAdminAlert).toHaveBeenCalledTimes(1);
    expect(alertMock.sendAdminAlert).toHaveBeenCalledWith(expect.any(String), expect.stringContaining("OTHER_ACCOUNT"), { userId: "u1" });

    // A repeat by the wrong account is refused again (and alerted again), still with no row
    expect(await applyAppleTransaction(t, { userId: "u1" })).toEqual({ status: "not_applied", reason: "OTHER_ACCOUNT" });
    expect(s().payments).toHaveLength(0);
  });

  it("the wrong account posts first (OTHER_ACCOUNT), then the owner's post applies it", async () => {
    // u1 bought it (u1's token); u2, signed in on the same iPhone, posts it first
    expect(await applyAppleTransaction(tx(), { userId: "u2" })).toEqual({ status: "not_applied", reason: "OTHER_ACCOUNT" });
    expect(s().payments).toHaveLength(0);
    expect(await applyAppleTransaction(tx(), { userId: "u1" })).toEqual({ status: "applied" });
    expect(user().matchCredits).toBe(25);
    expect(user("u2").matchCredits).toBe(0);
    expect(s().payments).toEqual([expect.objectContaining({ userId: "u1", status: "COMPLETED", appleTransactionId: "1000" })]);
  });

  it("the wrong account posts first, then Apple's notification (no caller) applies it to the token's owner", async () => {
    expect(await applyAppleTransaction(tx(), { userId: "u2" })).toMatchObject({ reason: "OTHER_ACCOUNT" });
    expect(await applyAppleTransaction(tx())).toEqual({ status: "applied" });
    expect(user().matchCredits).toBe(25);
  });

  it("compares appAccountToken without regard to case", async () => {
    // Our tokens are stored lowercase; an upper-case token is the same member's (the caller's and the notification's)
    expect(await applyAppleTransaction(tx({ appAccountToken: TOKEN.toUpperCase() }), { userId: "u1" })).toEqual({ status: "applied" });
    expect(await applyAppleTransaction(tx({ transactionId: "1001", appAccountToken: TOKEN.toUpperCase() }))).toEqual({ status: "applied" });
    expect(user().matchCredits).toBe(50);
    expect(s().payments.map((p) => p.userId)).toEqual(["u1", "u1"]);
    // Another account's token in upper case is still another account's
    expect(await applyAppleTransaction(tx({ transactionId: "1002", appAccountToken: "OTHER-TOKEN" }), { userId: "u1" })).toMatchObject({ reason: "OTHER_ACCOUNT" });
  });

  it("an unknown token is another account's too", async () => {
    expect(await applyAppleTransaction(tx({ appAccountToken: "nobody" }), { userId: "u1" })).toMatchObject({ reason: "OTHER_ACCOUNT" });
  });

  it("an Apple Pro subscription bought on another account: OTHER_ACCOUNT", async () => {
    vi.stubEnv("APPLE_IAP_PHONES", "*");
    await applyAppleTransaction(monthly({ appAccountToken: "other-token" }));
    expect(s().subs[0]).toMatchObject({ userId: "u2" });
    const restore = await applyAppleTransaction(monthly({ transactionId: "1001", appAccountToken: null }), { userId: "u1" });
    expect(restore).toEqual({ status: "not_applied", reason: "OTHER_ACCOUNT" });
  });

  it("a live Stripe Pro: ALREADY_PRO with a FAILED row and an alert", async () => {
    s().subs.push({ id: "stripe1", userId: "u1", plan: "MONTHLY", status: "ACTIVE", stripeSubscriptionId: "sub_1", currentPeriodEnd: new Date(T0.getTime() + 10 * DAY), creditsPerGrant: 5, grantsMade: 1 });
    const r = await applyAppleTransaction(monthly(), { userId: "u1" });
    expect(r).toEqual({ status: "not_applied", reason: "ALREADY_PRO" });
    expect(s().payments).toEqual([
      expect.objectContaining({ type: "SUBSCRIPTION", planName: "pro_monthly", status: "FAILED", failureReason: "APPLE_NOT_APPLIED:ALREADY_PRO", appleTransactionId: "1000" }),
    ]);
    expect(s().subs).toHaveLength(1);
    expect(s().grants).toHaveLength(0);
    expect(alertMock.sendAdminAlert).toHaveBeenCalledTimes(1);
  });

  it("a member off the Apple list: NOT_GATED", async () => {
    vi.stubEnv("APPLE_IAP_PHONES", "962700000000");
    expect(await applyAppleTransaction(tx(), { userId: "u1" })).toEqual({ status: "not_applied", reason: "NOT_GATED" });
    expect(user().matchCredits).toBe(0);
  });

  it("Sandbox (and Xcode) only for a listed phone: with * the phone must also be a test phone", async () => {
    vi.stubEnv("APPLE_IAP_PHONES", "*");
    vi.stubEnv("NODE_ENV", "production"); // built-in test numbers don't count on production
    expect(await applyAppleTransaction(tx({ environment: "Sandbox" }), { userId: "u1" })).toEqual({ status: "not_applied", reason: "NOT_GATED" });
    expect(await applyAppleTransaction(tx({ transactionId: "1001", environment: "Xcode" }), { userId: "u1" })).toMatchObject({ reason: "NOT_GATED" });
    // Production is fine for everyone with *
    expect(await applyAppleTransaction(tx({ transactionId: "1002" }), { userId: "u1" })).toEqual({ status: "applied" });

    vi.stubEnv("EXTRA_TEST_PHONES", PHONE);
    expect(await applyAppleTransaction(tx({ transactionId: "1003", environment: "Sandbox" }), { userId: "u1" })).toEqual({ status: "applied" });
    vi.stubEnv("EXTRA_TEST_PHONES", "");
    vi.stubEnv("APPLE_IAP_PHONES", PHONE);
    expect(await applyAppleTransaction(tx({ transactionId: "1004", environment: "Sandbox" }), { userId: "u1" })).toEqual({ status: "applied" });
  });

  it("a product the country doesn't sell, or an unknown product: NOT_SOLD", async () => {
    country.settings = { ...country.settings, proPlans: { monthly: { enabled: false, price: 4, credits: 5 } } };
    expect(await applyAppleTransaction(monthly(), { userId: "u1" })).toEqual({ status: "not_applied", reason: "NOT_SOLD" });
    expect(await applyAppleTransaction(tx({ transactionId: "1001", productId: "com.naseebak.credits.7" }), { userId: "u1" })).toMatchObject({ reason: "NOT_SOLD" });
    country.settings = { ...country.settings, purchasesEnabled: false };
    expect(await applyAppleTransaction(tx({ transactionId: "1002" }), { userId: "u1" })).toMatchObject({ reason: "NOT_SOLD" });
  });

  it("nobody to credit: NO_MEMBER with an alert but no row, so the member's own post still applies it", async () => {
    const t = tx({ appAccountToken: null });
    expect(await applyAppleTransaction(t)).toEqual({ status: "not_applied", reason: "NO_MEMBER" });
    expect(s().payments).toHaveLength(0);
    expect(alertMock.sendAdminAlert).toHaveBeenCalledTimes(1);
    expect(await applyAppleTransaction(t, { userId: "u1" })).toEqual({ status: "applied" });
    expect(user().matchCredits).toBe(25);
  });

  it("a revoked transaction: REVOKED, recorded once, nothing granted", async () => {
    const t = monthly({ revocationDate: new Date(T0.getTime() + DAY) });
    expect(await applyAppleTransaction(t, { userId: "u1" })).toEqual({ status: "not_applied", reason: "REVOKED" });
    expect(s().payments).toEqual([expect.objectContaining({ status: "FAILED", failureReason: "APPLE_NOT_APPLIED:REVOKED", appleTransactionId: "1000" })]);
    expect(s().subs).toHaveLength(0);
    expect(user().matchCredits).toBe(0);
    expect(await applyAppleTransaction(t, { userId: "u1" })).toEqual({ status: "not_applied", reason: "REVOKED" });
    expect(alertMock.sendAdminAlert).toHaveBeenCalledTimes(1);
  });
});

describe("applyAppleTransaction: Pro", () => {
  it("monthly: creates the row and grants the plan's credits keyed apple:<transactionId>", async () => {
    expect(await applyAppleTransaction(monthly(), { userId: "u1" })).toEqual({ status: "applied" });
    expect(s().subs).toEqual([
      expect.objectContaining({
        userId: "u1",
        country: "JO",
        plan: "MONTHLY",
        status: "ACTIVE",
        currentPeriodEnd: new Date(T0.getTime() + 30 * DAY),
        cancelAtPeriodEnd: false,
        creditsPerGrant: 5,
        price: 4.99,
        currency: "USD",
        appleOriginalTransactionId: "1000",
        appleEnvironment: "Production",
      }),
    ]);
    expect(s().payments).toEqual([
      expect.objectContaining({ provider: "APPLE", type: "SUBSCRIPTION", status: "COMPLETED", planName: "pro_monthly", proSubscriptionId: s().subs[0].id, appleTransactionId: "1000" }),
    ]);
    expect(s().grants).toEqual([expect.objectContaining({ key: "apple:1000", credits: 5, paymentId: s().payments[0].id })]);
    expect(user().matchCredits).toBe(5);
    expect(await applyAppleTransaction(monthly(), { userId: "u1" })).toEqual({ status: "already" });
    expect(user().matchCredits).toBe(5);
  });

  it("a renewal (new transaction, same original) extends the period and grants again", async () => {
    await applyAppleTransaction(monthly(), { userId: "u1" });
    s().subs[0].status = "PAST_DUE";
    s().subs[0].cancelAtPeriodEnd = true;
    const end2 = new Date(T0.getTime() + 60 * DAY);
    const r = await applyAppleTransaction(monthly({ transactionId: "1001", purchaseDate: new Date(T0.getTime() + 30 * DAY), expiresDate: end2 }));
    expect(r).toEqual({ status: "applied" });
    expect(s().subs).toHaveLength(1);
    expect(s().subs[0]).toMatchObject({ currentPeriodEnd: end2, status: "ACTIVE", cancelAtPeriodEnd: false });
    expect(s().grants.map((g) => g.key)).toEqual(["apple:1000", "apple:1001"]);
    expect(user().matchCredits).toBe(10);
  });

  it("an older renewal posted late never moves the period back", async () => {
    const end2 = new Date(T0.getTime() + 60 * DAY);
    await applyAppleTransaction(monthly({ transactionId: "1001", expiresDate: end2 }), { userId: "u1" });
    await applyAppleTransaction(monthly({ transactionId: "1000" }), { userId: "u1" });
    expect(s().subs[0].currentPeriodEnd).toEqual(end2);
    expect(user().matchCredits).toBe(10);
  });

  it("monthly → yearly upgrade: plan and credits change, the yearly credits come now and the drip restarts", async () => {
    await applyAppleTransaction(monthly(), { userId: "u1" });
    const up = new Date(T0.getTime() + 10 * DAY);
    const r = await applyAppleTransaction(
      tx({ transactionId: "1001", productId: "com.naseebak.pro.yearly", purchaseDate: up, expiresDate: new Date(up.getTime() + 365 * DAY), price: 39.99 }),
      { userId: "u1" },
    );
    expect(r).toEqual({ status: "applied" });
    expect(s().subs[0]).toMatchObject({ plan: "YEARLY", creditsPerGrant: 10, grantsMade: 1, nextCreditGrantAt: new Date("2027-01-14T10:00:00Z") });
    expect(s().payments[1]).toMatchObject({ planName: "pro_yearly", amount: 39.99 });
    expect(s().grants.map((g) => [g.key, g.credits])).toEqual([["apple:1000", 5], ["apple:1001", 10]]);
    // The monthly period's credits are kept
    expect(user().matchCredits).toBe(15);
  });

  it("a renewal still applies when the country stopped selling the plan (it grants the stored credits)", async () => {
    await applyAppleTransaction(monthly(), { userId: "u1" });
    country.settings = { ...country.settings, purchasesEnabled: false, proPlans: null };
    const r = await applyAppleTransaction(monthly({ transactionId: "1001", expiresDate: new Date(T0.getTime() + 60 * DAY) }), { userId: "u1" });
    expect(r).toEqual({ status: "applied" });
    expect(user().matchCredits).toBe(10);
  });

  it("a grant that failed after the payment was recorded is made on the repeat post, once", async () => {
    grantFail.once = true;
    await expect(applyAppleTransaction(monthly(), { userId: "u1" })).rejects.toThrow("db connection lost");
    expect(s().payments).toHaveLength(1);
    expect(user().matchCredits).toBe(0);
    expect(await applyAppleTransaction(monthly(), { userId: "u1" })).toEqual({ status: "already" });
    expect(s().grants).toEqual([expect.objectContaining({ key: "apple:1000", credits: 5 })]);
    expect(user().matchCredits).toBe(5);
    expect(await applyAppleTransaction(monthly(), { userId: "u1" })).toEqual({ status: "already" });
    expect(user().matchCredits).toBe(5);
  });

  it("a yearly grant retried on the repeat still starts the paid year", async () => {
    grantFail.once = true;
    const yearly = tx({ productId: "com.naseebak.pro.yearly", expiresDate: new Date(T0.getTime() + 365 * DAY), price: 39.99 });
    await expect(applyAppleTransaction(yearly, { userId: "u1" })).rejects.toThrow();
    expect(await applyAppleTransaction(yearly)).toEqual({ status: "already" });
    expect(s().subs[0]).toMatchObject({ grantsMade: 1, nextCreditGrantAt: new Date("2027-01-04T10:00:00Z") });
    expect(user().matchCredits).toBe(10);
  });

  it("the app's post and Apple's notice at once: one row, one payment, one grant", async () => {
    const [a, b] = await Promise.all([applyAppleTransaction(monthly(), { userId: "u1" }), applyAppleTransaction(monthly())]);
    expect([a.status, b.status].sort()).toEqual(["already", "applied"]);
    expect(s().subs).toHaveLength(1);
    expect(s().payments).toHaveLength(1);
    expect(s().grants).toHaveLength(1);
  });
});
