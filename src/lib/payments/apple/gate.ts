/**
 * Apple in-app purchase gate. Apple IAP is on only for an iOS request (`X-App-Platform: ios`) from a phone listed in
 * the server setting APPLE_IAP_PHONES (comma separated, any phone format; the single value `*` = every phone), so
 * it can be tried on one account before it is opened up.
 */
import { randomUUID } from "node:crypto";
import { db } from "@/lib/db";
import { normalizePhone } from "@/lib/phone";

/** The listed phones in international format, or "*" for everyone; [] when unset */
export function appleIapPhones(): string[] | "*" {
  const items = (process.env.APPLE_IAP_PHONES ?? "")
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);
  if (items.includes("*")) return "*";
  return items.map((p) => normalizePhone(p));
}

export function isAppleIapPhone(phone: string | null | undefined): boolean {
  if (!phone) return false;
  const list = appleIapPhones();
  return list === "*" || list.includes(phone);
}

/** Apple IAP applies to this phone on this platform (the app sends `X-App-Platform`) */
export function appleIapFor(phone: string | null | undefined, platform: string | null | undefined): boolean {
  return platform?.trim().toLowerCase() === "ios" && isAppleIapPhone(phone);
}

/** The app's platform from `X-App-Platform: android | ios`; null for the website and older builds */
export function platformOf(request: Request | undefined): "ios" | "android" | null {
  const p = request?.headers.get("x-app-platform")?.trim().toLowerCase();
  return p === "ios" || p === "android" ? p : null;
}

/**
 * The UUID Apple ties a member's purchases to (appAccountToken). Created once; if two requests race, the one that
 * lost reads the winner's value.
 */
export async function ensureAppleAccountToken(userId: string): Promise<string> {
  const read = () => db.user.findUnique({ where: { id: userId }, select: { appleAccountToken: true } });
  const existing = (await read())?.appleAccountToken;
  if (existing) return existing;
  await db.user.updateMany({ where: { id: userId, appleAccountToken: null }, data: { appleAccountToken: randomUUID() } });
  const token = (await read())?.appleAccountToken;
  if (!token) throw new Error("Apple account token missing for user " + userId);
  return token;
}
