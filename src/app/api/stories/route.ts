import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { clientIp } from "@/lib/rate-limit";
import { rateLimitDb } from "@/lib/rate-limit-db";
import { activeCountryCodes } from "@/lib/countries/settings";
import { DEFAULT_COUNTRY, type CountryCode } from "@/lib/countries";
import { normalizePhone } from "@/lib/phone";
import { checkStory } from "@/lib/success-story";

const HOUR = 60 * 60 * 1000;

/**
 * Public success-story form (/story), saved for Admin → Success Stories. A phone number that already sent one is saved
 * and answered like any other: saying «already sent» would tell anyone typing a number that its owner uses Naseebak.
 * The admin list marks repeats, and the draw counts each number once.
 */
export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object") return NextResponse.json({ error: "بيانات غير صالحة" }, { status: 400 });
    // A filled honeypot: answer like a success so the bot learns nothing
    if (body.website) return NextResponse.json({ ok: true }, { status: 201 });

    const active = await activeCountryCodes();
    const country: CountryCode = active.includes(body.country) ? body.country : DEFAULT_COUNTRY;
    const checked = checkStory(body, country);
    if (!checked.ok) return NextResponse.json({ error: checked.message, field: checked.field }, { status: 400 });

    const phone = normalizePhone(checked.value.phone, country);
    // Generous per IP: many people on one mobile network share an address, and a social post brings them together
    const [byIp, byPhone] = await Promise.all([
      rateLimitDb(`story:ip:${clientIp(request)}`, { maxAttempts: 40, windowMs: HOUR }),
      rateLimitDb(`story:phone:${phone}`, { maxAttempts: 3, windowMs: 24 * HOUR }),
    ]);
    if (!byIp.success || !byPhone.success) {
      return NextResponse.json({ error: "وصلتنا عدة قصص منكم مؤخراً. يمكنكم المحاولة لاحقاً." }, { status: 429 });
    }

    await db.successStory.create({ data: { ...checked.value, phone, country } });
    return NextResponse.json({ ok: true }, { status: 201 });
  } catch (error) {
    console.error("Success story error:", error);
    return NextResponse.json({ error: "تعذّر إرسال القصة. يمكنكم المحاولة مرة أخرى." }, { status: 500 });
  }
}
