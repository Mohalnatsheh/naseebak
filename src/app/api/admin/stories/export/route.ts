import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/auth";
import { getAdminCountry } from "@/lib/admin/country-filter";
import { csvResponse } from "@/lib/admin/csv";
import { exportStories } from "@/lib/admin/stories";
import { STORY_PUBLISH, STORY_STAGES, type StoryPublish, type StoryStage } from "@/lib/success-story";

/** Every story of the admin's country as CSV. Phone numbers leave the site here, so each download is logged */
export async function GET(request: Request) {
  try {
    const result = await requireAdmin();
    if ("error" in result) return result.error;
    const rows = await exportStories(await getAdminCountry(request));
    console.info(`[admin] stories export by ${result.session.user.id}: ${rows.length} rows`);
    return csvResponse(`naseebak-stories-${new Date().toISOString().slice(0, 10)}.csv`, [
      ["Date", "Name", "Phone", "Country", "Stage", "Story", "Publish", "In the draw", "Member"],
      ...rows.map((s) => [
        s.createdAt.toISOString(),
        s.name,
        s.phone,
        s.country,
        STORY_STAGES[s.stage as StoryStage]?.en ?? s.stage,
        s.story,
        STORY_PUBLISH[s.publish as StoryPublish]?.en ?? s.publish,
        s.inDraw ? "Yes" : "No (repeat number)",
        s.member ? `${s.member.firstName} ${s.member.lastName}` : "",
      ]),
    ]);
  } catch (error) {
    console.error("Admin stories export error:", error);
    return NextResponse.json({ error: "Server error" }, { status: 500 });
  }
}
