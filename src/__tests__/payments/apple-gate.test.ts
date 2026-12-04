import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const store = vi.hoisted(() => new Map<string, string>());
vi.mock("@/lib/settings", () => ({
  getSetting: vi.fn(async (k: string) => store.get(k) ?? ""),
  setSetting: vi.fn(async (k: string, v: string) => void store.set(k, v)),
  getMaintenanceState: vi.fn(async () => ({ enabled: false, message: "" })),
}));

const users = vi.hoisted(() => new Map<string, { appleAccountToken: string | null }>());
vi.mock("@/lib/db", () => ({
  db: {
    user: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => users.get(where.id) ?? null),
      updateMany: vi.fn(async ({ where, data }: { where: { id: string; appleAccountToken: null }; data: { appleAccountToken: string } }) => {
        const u = users.get(where.id);
        if (!u || u.appleAccountToken !== null) return { count: 0 };
        u.appleAccountToken = data.appleAccountToken;
        return { count: 1 };
      }),
    },
  },
}));

import { appleIapFor, appleIapPhones, isAppleIapPhone, platformOf, ensureAppleAccountToken } from "@/lib/payments/apple/gate";
import { appPaymentsFor } from "@/lib/mobile-config";

const PHONE = "962796922292";

beforeEach(() => {
  store.clear();
  users.clear();
});
afterEach(() => {
  delete process.env.APPLE_IAP_PHONES;
  delete process.env.EXTRA_TEST_PHONES;
});

describe("Apple IAP gate", () => {
  it("only the listed phone, only on iOS (any phone format in the env)", () => {
    process.env.APPLE_IAP_PHONES = "0796922292";
    expect(appleIapFor(PHONE, "ios")).toBe(true);
    expect(appleIapFor(PHONE, "android")).toBe(false);
    expect(appleIapFor(PHONE, null)).toBe(false);
    expect(appleIapFor("962791112233", "ios")).toBe(false);
    expect(appleIapFor(null, "ios")).toBe(false);
  });

  it("a comma list works; empty or unset means nobody", () => {
    process.env.APPLE_IAP_PHONES = " 0791112233 , 962796922292 ";
    expect(appleIapPhones()).toEqual(["962791112233", "962796922292"]);
    expect(isAppleIapPhone(PHONE)).toBe(true);
    delete process.env.APPLE_IAP_PHONES;
    expect(appleIapPhones()).toEqual([]);
    expect(appleIapFor(PHONE, "ios")).toBe(false);
  });

  it("* opens it to every phone, still iOS only", () => {
    process.env.APPLE_IAP_PHONES = "*";
    expect(appleIapPhones()).toBe("*");
    expect(appleIapFor("962791112233", "ios")).toBe(true);
    expect(appleIapFor("962791112233", "android")).toBe(false);
  });

  it("platformOf reads X-App-Platform", () => {
    const req = (v?: string) => new Request("http://x", { headers: v ? { "x-app-platform": v } : {} });
    expect(platformOf(req("ios"))).toBe("ios");
    expect(platformOf(req(" Android "))).toBe("android");
    expect(platformOf(req("web"))).toBeNull();
    expect(platformOf(req())).toBeNull();
    expect(platformOf(undefined)).toBeNull();
  });
});

describe("appPaymentsFor with the Apple gate", () => {
  it("true for a gated iOS request even when the phone is a test account; unchanged without a platform", async () => {
    process.env.APPLE_IAP_PHONES = "0796922292";
    process.env.EXTRA_TEST_PHONES = "0796922292";
    expect(await appPaymentsFor(PHONE, "ios")).toBe(true);
    expect(await appPaymentsFor(PHONE)).toBe(false);
    expect(await appPaymentsFor(PHONE, "android")).toBe(false);
  });
});

describe("ensureAppleAccountToken", () => {
  it("creates a UUID once and returns the same value afterwards", async () => {
    users.set("u1", { appleAccountToken: null });
    const a = await ensureAppleAccountToken("u1");
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(await ensureAppleAccountToken("u1")).toBe(a);
  });
});
