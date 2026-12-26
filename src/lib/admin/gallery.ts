// Admin → User Gallery: every member who has a photo, one tile per member (their main photo), newest members first.
// Admin only: members never see photos before a mutual match.
import { db } from "@/lib/db";
import type { Prisma } from "@prisma/client";
import type { AdminCountry } from "@/lib/admin/country-filter";

export const GALLERY_PAGE_SIZE = 48;
export const GALLERY_GENDERS = ["FEMALE", "MALE"] as const;
export type GalleryGender = (typeof GALLERY_GENDERS)[number];

export interface GalleryTile {
  id: string;
  gender: string;
  photoUrl: string;
  photoCount: number;
}

export function galleryWhere(country: AdminCountry, gender?: GalleryGender): Prisma.UserWhereInput {
  return {
    role: "USER",
    photos: { some: {} },
    ...(country === "ALL" ? {} : { country }),
    ...(gender ? { gender } : {}),
  };
}

export async function listGallery(country: AdminCountry, gender: GalleryGender | undefined, page: number) {
  const where = galleryWhere(country, gender);
  const [users, total] = await Promise.all([
    db.user.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: (page - 1) * GALLERY_PAGE_SIZE,
      take: GALLERY_PAGE_SIZE,
      select: {
        id: true,
        gender: true,
        photos: { select: { url: true }, orderBy: [{ isPrimary: "desc" }, { order: "asc" }], take: 1 },
        _count: { select: { photos: true } },
      },
    }),
    db.user.count({ where }),
  ]);
  const tiles: GalleryTile[] = users
    .filter((u) => u.photos.length > 0)
    .map((u) => ({ id: u.id, gender: u.gender, photoUrl: u.photos[0].url, photoCount: u._count.photos }));
  return { tiles, total, page, hasMore: page * GALLERY_PAGE_SIZE < total };
}

function ageOn(birth: Date, now: Date): number {
  let age = now.getUTCFullYear() - birth.getUTCFullYear();
  const m = now.getUTCMonth() - birth.getUTCMonth();
  if (m < 0 || (m === 0 && now.getUTCDate() < birth.getUTCDate())) age--;
  return age;
}

/** One member for the gallery viewer: their photos and the facts an admin needs at a glance (null = not found / other country) */
export async function galleryMember(id: string, country: AdminCountry, now = new Date()) {
  const user = await db.user.findFirst({
    where: { id, role: "USER", ...(country === "ALL" ? {} : { country }) },
    select: {
      id: true,
      firstName: true,
      lastName: true,
      phone: true,
      gender: true,
      country: true,
      status: true,
      isDeactivated: true,
      isFlagged: true,
      createdAt: true,
      lastActiveAt: true,
      profile: {
        select: {
          dateOfBirth: true,
          city: true,
          nationality: true,
          maritalStatus: true,
          education: true,
          job: true,
          religiosity: true,
          height: true,
          isComplete: true,
        },
      },
      photos: { select: { id: true, url: true, isPrimary: true }, orderBy: [{ isPrimary: "desc" }, { order: "asc" }] },
    },
  });
  if (!user) return null;
  const { profile, ...rest } = user;
  return {
    ...rest,
    age: profile?.dateOfBirth ? ageOn(profile.dateOfBirth, now) : null,
    city: profile?.city ?? null,
    nationality: profile?.nationality ?? null,
    maritalStatus: profile?.maritalStatus ?? null,
    education: profile?.education ?? null,
    job: profile?.job ?? null,
    religiosity: profile?.religiosity ?? null,
    height: profile?.height ?? null,
    profileComplete: profile?.isComplete ?? false,
  };
}

export type GalleryMember = NonNullable<Awaited<ReturnType<typeof galleryMember>>>;
