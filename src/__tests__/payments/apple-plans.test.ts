import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const db = vi.hoisted(() => ({ user: { findUnique: vi.fn() } }));
vi.mock("@/lib/db", () => ({ db }));
vi.mock("@/lib/auth", () => ({ currentSession: async () => ({ user: { id: "u1" } }) }));
vi.mock("@/lib/countries/server", () => ({ getVisitorCountry: async () => "JO" }));
vi.mock("@/lib/countries/settings", async (orig) => {
  const real = await orig<typeof import("@/lib/countries/settings")>();
  return { ...real, getCountrySettings: async (c: "JO" | "SA" | "LB") => real.defaultCountrySettings(c), purchasesAvailable: () => true };
});
vi.mock("@/lib/settings", () => ({ jodChargingFor: async () => false, activeOfferFor: async () => null }));

import { GET } from "@/app/api/payments/plans/route";

const req = (platform?: string) => new Request("http://x/api/payments/plans", { headers: platform ? { "x-app-platform": platform } : {} });
type Pack = { id: string; credits: number; appleProductId?: string };

beforeEach(() => {
  process.env.APPLE_IAP_PHONES = "962790000001";
  db.user.findUnique.mockResolvedValue({ country: "JO", phone: "962790000001" });
});
afterEach(() => {
  delete process.env.APPLE_IAP_PHONES;
});

describe("GET /api/payments/plans, Apple product ids", () => {
  it("an Apple-gated iOS request gets each pack's App Store product", async () => {
    const body = await (await GET(req("ios"))).json();
    for (const p of body.packages as Pack[]) expect(p.appleProductId).toBe(`com.naseebak.credits.${p.credits}`);
    expect(body.packages.length).toBeGreaterThan(0);
  });

  it("the same phone on Android, or with no platform, gets the same JSON as before (no key)", async () => {
    const plain = await (await GET(new Request("http://x"))).json();
    const android = await (await GET(req("android"))).json();
    expect(android).toEqual(plain);
    expect(JSON.stringify(plain)).not.toContain("appleProductId");
  });

  it("an iOS request from a phone that is not listed gets no product ids", async () => {
    db.user.findUnique.mockResolvedValue({ country: "JO", phone: "+962790000002" });
    expect(JSON.stringify(await (await GET(req("ios"))).json())).not.toContain("appleProductId");
  });
});
