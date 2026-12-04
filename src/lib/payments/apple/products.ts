/**
 * Apple in-app purchase products (fixed in code; prices live in App Store Connect). Three consumable credit packs
 * matched to the country's package by credits, and the three Pro plans as auto-renewing subscriptions.
 */
import { packagesFor, type CreditPackage, type PackagePrices } from "@/lib/payments/packages";
import { PRO_PLAN_IDS, type ProPlanId } from "@/lib/pro/plans";

export type AppleCredits = 10 | 25 | 50;
export type AppleProduct = { kind: "credits"; credits: AppleCredits } | { kind: "pro"; plan: ProPlanId };

const APPLE_CREDITS: readonly AppleCredits[] = [10, 25, 50];
const CREDITS_PREFIX = "com.naseebak.credits.";
const PRO_PREFIX = "com.naseebak.pro.";

const isAppleCredits = (n: number): n is AppleCredits => (APPLE_CREDITS as readonly number[]).includes(n);

/** What an Apple product id sells; null for an id that isn't ours */
export function appleProduct(productId: string): AppleProduct | null {
  if (productId.startsWith(CREDITS_PREFIX)) {
    const rest = productId.slice(CREDITS_PREFIX.length);
    const credits = Number(rest);
    return String(credits) === rest && isAppleCredits(credits) ? { kind: "credits", credits } : null;
  }
  if (productId.startsWith(PRO_PREFIX)) {
    const plan = PRO_PLAN_IDS.find((p) => p === productId.slice(PRO_PREFIX.length));
    return plan ? { kind: "pro", plan } : null;
  }
  return null;
}

/** The Apple product that sells a package (by its credits); null when Apple sells no pack of that size */
export function appleProductIdForPackage(pkg: Pick<CreditPackage, "credits">): string | null {
  return isAppleCredits(pkg.credits) ? CREDITS_PREFIX + pkg.credits : null;
}

export function appleProductIdForPlan(plan: ProPlanId): string {
  return PRO_PREFIX + plan;
}

/** The country's package with these credits (its id is the Apple payment's `planName`); null if none */
export function packageForAppleCredits(
  credits: number,
  country: unknown,
  prices?: PackagePrices | null,
  jod = false,
): CreditPackage | null {
  return packagesFor(country, prices, jod).find((p) => p.credits === credits) ?? null;
}
