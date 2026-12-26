import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/auth";
import { getAdminCountry } from "@/lib/admin/country-filter";
import { safePagination } from "@/lib/admin/query";
import { listStories } from "@/lib/admin/stories";

/** Admin → Success Stories, newest first, ?page=N */
export async function GET(request: Request) {
  try {
    const result = await requireAdmin();
    if ("error" in result) return result.error;
    const { page } = safePagination(new URL(request.url).searchParams);
    return NextResponse.json(await listStories(await getAdminCountry(request), page));
  } catch (error) {
    console.error("Admin stories error:", error);
    return NextResponse.json({ error: "Server error" }, { status: 500 });
  }
}
