// Admin → Success Stories: entries of the public /story form
import { db } from "@/lib/db";
import { userCountryWhere, type AdminCountry } from "@/lib/admin/country-filter";

export const STORIES_PAGE_SIZE = 20;
const MAX_EXPORT_ROWS = 20000;

/** Adds the member with that phone (if any) and whether it is the number's first story: only that one is in the draw */
async function withDrawInfo<T extends { id: string; phone: string }>(rows: T[]) {
  const phones = [...new Set(rows.map((r) => r.phone))];
  if (phones.length === 0) return [];
  const [firsts, members] = await Promise.all([
    db.successStory.findMany({
      where: { phone: { in: phones } },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      distinct: ["phone"],
      select: { id: true },
    }),
    db.user.findMany({
      where: { phone: { in: phones }, role: "USER" },
      select: { id: true, phone: true, firstName: true, lastName: true, status: true },
    }),
  ]);
  const firstIds = new Set(firsts.map((f) => f.id));
  const byPhone = new Map(members.map((m) => [m.phone, m]));
  return rows.map((r) => ({ ...r, inDraw: firstIds.has(r.id), member: byPhone.get(r.phone) ?? null }));
}

export async function listStories(country: AdminCountry, page: number) {
  const where = userCountryWhere(country);
  const [rows, total, entrants] = await Promise.all([
    db.successStory.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: (page - 1) * STORIES_PAGE_SIZE,
      take: STORIES_PAGE_SIZE,
    }),
    db.successStory.count({ where }),
    db.successStory.groupBy({ by: ["phone"], where }),
  ]);
  return {
    stories: await withDrawInfo(rows),
    total,
    /** Different phone numbers = chances in the draw */
    entrants: entrants.length,
    page,
    totalPages: Math.max(1, Math.ceil(total / STORIES_PAGE_SIZE)),
  };
}

export type AdminStory = Awaited<ReturnType<typeof listStories>>["stories"][number];

export async function exportStories(country: AdminCountry) {
  return withDrawInfo(
    await db.successStory.findMany({ where: userCountryWhere(country), orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: MAX_EXPORT_ROWS }),
  );
}
