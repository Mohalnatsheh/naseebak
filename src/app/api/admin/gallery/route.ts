import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/auth";
import { getAdminCountry } from "@/lib/admin/country-filter";
import { enumParam, safePagination } from "@/lib/admin/query";
import { GALLERY_GENDERS, GALLERY_PAGE_SIZE, listGallery } from "@/lib/admin/gallery";

/** Admin → User Gallery: one tile per member with a photo (main photo), ?gender=FEMALE|MALE, ?page=N */
export async function GET(request: Request) {
  try {
    const result = await requireAdmin();
    if ("error" in result) return result.error;

    const params = new URL(request.url).searchParams;
    const { page } = safePagination(params, GALLERY_PAGE_SIZE);
    const gender = enumParam(params.get("gender"), GALLERY_GENDERS);
    return NextResponse.json(await listGallery(await getAdminCountry(request), gender, page));
  } catch (error) {
    console.error("[admin gallery] list failed:", error);
    return NextResponse.json({ error: "Server error" }, { status: 500 });
  }
}
