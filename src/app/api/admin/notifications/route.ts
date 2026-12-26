import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/auth";
import { db } from "@/lib/db";
import { notify, type PushChannel } from "@/lib/notify";
import { broadcastInFlight, claimBroadcast, DUPLICATE_SEND_MINUTES, releaseBroadcast, startBroadcast } from "@/lib/admin/broadcast";
import { getAdminCountry } from "@/lib/admin/country-filter";
import { broadcastAudienceWhere, recentNotificationSends } from "@/lib/admin/reach-audience";
import { countryConfig } from "@/lib/countries";

export async function GET(request: Request) {
  try {
    const result = await requireAdmin();
    if ("error" in result) return result.error;

    // Admin's selected country ("ALL" = every country), one row per send
    return NextResponse.json({ sends: await recentNotificationSends(await getAdminCountry(request)) });
  } catch (error) {
    console.error("Admin notifications error:", error);
    return NextResponse.json({ error: "Server error" }, { status: 500 });
  }
}

/** Only in-site relative paths ("/dashboard/..."); anything else falls back to the dashboard. */
function safeUrl(url: unknown): string {
  if (typeof url !== "string") return "/dashboard";
  const u = url.trim();
  return u.startsWith("/") && !u.startsWith("//") ? u : "/dashboard";
}

export async function POST(request: Request) {
  try {
    const result = await requireAdmin();
    if ("error" in result) return result.error;

    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
    }
    const { userId } = body;
    const title = typeof body.title === "string" ? body.title.trim() : "";
    const notifBody = typeof body.body === "string" ? body.body.trim() : "";

    if (!title || !notifBody) {
      return NextResponse.json({ error: "Title and body are required" }, { status: 400 });
    }

    // "all" (website + app), "web" (OneSignal only) or "app" (FCM only, and only members who have the app)
    const channel: PushChannel = body.channel ?? "all";
    if (!(["all", "web", "app"] as const).includes(channel)) {
      return NextResponse.json({ error: "channel must be all, web or app" }, { status: 400 });
    }
    // `adminSend` tells admin sends apart from automatic SYSTEM notices in «Recent» (ADM-27); `verbatim`: the admin's
    // own words go out as written, never rewritten into a member's dialect
    const input = { type: "SYSTEM" as const, title, body: notifBody, url: safeUrl(body.url), channel, metadata: { adminSend: true }, verbatim: true };
    // Sends only reach the admin's selected country ("ALL" = every country)
    const country = await getAdminCountry(request);

    if (userId) {
      if (typeof userId !== "string") {
        return NextResponse.json({ error: "Invalid user" }, { status: 400 });
      }
      const user = await db.user.findUnique({ where: { id: userId }, select: { id: true, country: true } });
      if (!user) {
        return NextResponse.json({ error: "User not found" }, { status: 404 });
      }
      if (country !== "ALL" && user.country !== country) {
        return NextResponse.json(
          { error: `This member is in ${countryConfig(user.country).nameEn}: switch the admin country to send to them` },
          { status: 409 }
        );
      }
      await notify({ ...input, userId });
      return NextResponse.json({ message: "Notification sent to user" });
    }

    const running = broadcastInFlight();
    if (running) {
      const mins = Math.max(1, Math.round((Date.now() - running.startedAt) / 60_000));
      return NextResponse.json(
        {
          error: `Another notification («${running.title}»${running.total === null ? "" : `, ${running.total} members`}) is still being sent (started ${mins} min ago). Wait for it to finish.`,
        },
        { status: 409 }
      );
    }

    // Claimed before the awaits below: a second request at the same moment gets the 409 above
    claimBroadcast(title);
    let started = false;
    try {
      // Same title + text already sent to this country a moment ago (e.g. a retry after an error): never twice
      const earlier = await db.notification.findFirst({
        where: {
          type: "SYSTEM",
          title,
          body: notifBody,
          createdAt: { gte: new Date(Date.now() - DUPLICATE_SEND_MINUTES * 60_000) },
          ...(country === "ALL" ? {} : { user: { country } }),
        },
        select: { createdAt: true },
      });
      if (earlier) {
        const at = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Amman", hour: "2-digit", minute: "2-digit" }).format(earlier.createdAt);
        return NextResponse.json(
          {
            error: `This notification was already sent at ${at} (Amman time): see «Recent sends». To send it again, wait ${DUPLICATE_SEND_MINUTES} minutes or change the text.`,
          },
          { status: 409 }
        );
      }

      // Broadcast: see broadcastAudienceWhere (same rule as the confirmation's count)
      const users = await db.user.findMany({ where: broadcastAudienceWhere(country, channel, new Date()), select: { id: true } });

      if (users.length === 0) {
        return NextResponse.json({ message: "No users to notify" });
      }

      const userIds = users.map((u) => u.id);
      const where = country === "ALL" ? "" : ` in ${countryConfig(country).nameEn}`;
      const via = channel === "web" ? " (website push only)" : channel === "app" ? " (app push only)" : "";
      // Not awaited: the answer goes back at once and the sending carries on in this process
      started = true;
      void startBroadcast(userIds, input, `${userIds.length} users${where}${via}`);

      const minutes = Math.max(1, Math.ceil(userIds.length / 3000));
      return NextResponse.json(
        {
          message: `Sending to ${userIds.length} users${where}${via}. It runs in the background (about ${minutes} min) and shows under «Recent sends» as it goes. Don't send it again.`,
          total: userIds.length,
        },
        { status: 202 }
      );
    } finally {
      if (!started) releaseBroadcast();
    }
  } catch (error) {
    console.error("Admin send notification error:", error);
    return NextResponse.json({ error: "Server error" }, { status: 500 });
  }
}
