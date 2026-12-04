import { describe, it, expect } from "vitest";
import {
  appleProduct,
  appleProductIdForPackage,
  appleProductIdForPlan,
  packageForAppleCredits,
} from "@/lib/payments/apple/products";
import { packagesFor } from "@/lib/payments/packages";
import { PRO_PLAN_IDS } from "@/lib/pro/plans";

describe("Apple product map", () => {
  it("maps the three consumables to their credits and back", () => {
    for (const credits of [10, 25, 50] as const) {
      const id = `com.naseebak.credits.${credits}`;
      expect(appleProduct(id)).toEqual({ kind: "credits", credits });
      const pkg = packagesFor("JO").find((p) => p.credits === credits)!;
      expect(appleProductIdForPackage(pkg)).toBe(id);
    }
  });

  it("maps the three subscriptions to their Pro plan and back", () => {
    for (const plan of PRO_PLAN_IDS) {
      const id = `com.naseebak.pro.${plan}`;
      expect(appleProduct(id)).toEqual({ kind: "pro", plan });
      expect(appleProductIdForPlan(plan)).toBe(id);
    }
  });

  it("returns null for an unknown product id", () => {
    expect(appleProduct("com.naseebak.credits.5")).toBeNull();
    expect(appleProduct("com.other.pro.weekly")).toBeNull();
    expect(appleProduct("")).toBeNull();
  });

  it("has no Apple product for a package with other credits", () => {
    const pkg = { ...packagesFor("JO")[0], credits: 3 };
    expect(appleProductIdForPackage(pkg)).toBeNull();
  });

  it("finds the country's package with those credits", () => {
    expect(packageForAppleCredits(25, "JO", null, false)?.id).toBe("launch_25");
    expect(packageForAppleCredits(10, "SA", null, false)?.id).toBe("sa_10");
    expect(packageForAppleCredits(50, "JO", { launch_50: 9 }, false)?.price).toBe(9);
    expect(packageForAppleCredits(7, "JO", null, false)).toBeNull();
  });
});
