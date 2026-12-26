import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/auth";
import { getAdminCountry } from "@/lib/admin/country-filter";
import { galleryMember } from "@/lib/admin/gallery";

/** Admin → User Gallery viewer: one member's photos and details (404 for another country than the admin's) */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const result = await requireAdmin();
    if ("error" in result) return result.error;

    const { id } = await params;
    const member = await galleryMember(id, await getAdminCountry(request));
    if (!member) return NextResponse.json({ error: "Member not found" }, { status: 404 });
    return NextResponse.json({ member });
  } catch (error) {
    console.error("[admin gallery] member failed:", error);
    return NextResponse.json({ error: "Server error" }, { status: 500 });
  }
}
