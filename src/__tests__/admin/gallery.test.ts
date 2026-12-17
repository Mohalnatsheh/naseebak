import { describe, it, expect, vi, beforeEach } from "vitest";

const db = vi.hoisted(() => ({
  user: { findMany: vi.fn(), count: vi.fn(), findFirst: vi.fn() },
}));
const admin = vi.hoisted(() => ({ ok: true }));
const country = vi.hoisted(() => ({ value: "JO" as string }));

vi.mock("@/lib/db", () => ({ db }));
vi.mock("@/lib/auth", () => ({
  requireAdmin: vi.fn(async () =>
    admin.ok
      ? { session: { user: { id: "admin1", role: "ADMIN" } } }
      : { error: new Response(JSON.stringify({ error: "Forbidden" }), { status: 403 }) },
  ),
}));
vi.mock("@/lib/admin/country-filter", () => ({ getAdminCountry: async () => country.value }));

import { GET as list } from "@/app/api/admin/gallery/route";
import { GET as one } from "@/app/api/admin/gallery/[id]/route";
import { GALLERY_PAGE_SIZE } from "@/lib/admin/gallery";

const req = (qs = "") => new Request(`http://x/api/admin/gallery${qs}`);

beforeEach(() => {
  vi.clearAllMocks();
  admin.ok = true;
  country.value = "JO";
  db.user.findMany.mockResolvedValue([
    { id: "u1", gender: "FEMALE", photos: [{ url: "https://cdn/1.webp" }], _count: { photos: 3 } },
    { id: "u2", gender: "MALE", photos: [{ url: "https://cdn/2.webp" }], _count: { photos: 1 } },
  ]);
  db.user.count.mockResolvedValue(2);
});

describe("admin user gallery: list", () => {
  it("admins only", async () => {
    admin.ok = false;
    expect((await list(req()))!.status).toBe(403);
    expect(db.user.findMany).not.toHaveBeenCalled();
  });

  it("one tile per member with a photo (main photo first), in the admin's country", async () => {
    const res = (await list(req()))!;
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.tiles).toEqual([
      { id: "u1", gender: "FEMALE", photoUrl: "https://cdn/1.webp", photoCount: 3 },
      { id: "u2", gender: "MALE", photoUrl: "https://cdn/2.webp", photoCount: 1 },
    ]);
    const arg = db.user.findMany.mock.calls[0][0];
    expect(arg.where).toEqual({ role: "USER", photos: { some: {} }, country: "JO" });
    expect(arg.select.photos.orderBy).toEqual([{ isPrimary: "desc" }, { order: "asc" }]);
    expect(arg.select.photos.take).toBe(1);
    // tiles carry no name, phone or profile: the grid is photos only
    expect(Object.keys(arg.select).sort()).toEqual(["_count", "gender", "id", "photos"]);
  });

  it("filters by gender; a bad gender or page is ignored", async () => {
    await list(req("?gender=FEMALE&page=2"));
    let arg = db.user.findMany.mock.calls[0][0];
    expect(arg.where.gender).toBe("FEMALE");
    expect(arg.skip).toBe(GALLERY_PAGE_SIZE);
    await list(req("?gender=OTHER&page=abc"));
    arg = db.user.findMany.mock.calls[1][0];
    expect(arg.where.gender).toBeUndefined();
    expect(arg.skip).toBe(0);
  });

  it("every country when the admin picked ALL; hasMore from the total", async () => {
    country.value = "ALL";
    db.user.count.mockResolvedValue(GALLERY_PAGE_SIZE + 1);
    const data = await (await list(req()))!.json();
    expect(db.user.findMany.mock.calls[0][0].where.country).toBeUndefined();
    expect(data.hasMore).toBe(true);
  });
});

describe("admin user gallery: viewer", () => {
  const params = (id: string) => ({ params: Promise.resolve({ id }) });

  it("a member of another country (or not a member) is not found", async () => {
    db.user.findFirst.mockResolvedValue(null);
    const res = (await one(req(), params("u9")))!;
    expect(res.status).toBe(404);
    expect(db.user.findFirst.mock.calls[0][0].where).toEqual({ id: "u9", role: "USER", country: "JO" });
  });

  it("returns the photos and details with the age", async () => {
    db.user.findFirst.mockResolvedValue({
      id: "u1",
      firstName: "سلمى",
      lastName: "أحمد",
      phone: "962790000000",
      gender: "FEMALE",
      country: "JO",
      status: "PENDING",
      isDeactivated: false,
      isFlagged: false,
      createdAt: new Date("2026-11-01"),
      lastActiveAt: null,
      profile: { dateOfBirth: new Date("2000-01-01"), city: "عمّان", nationality: null, maritalStatus: "عزباء", education: null, job: null, religiosity: null, height: 165, isComplete: true },
      photos: [{ id: "p1", url: "https://cdn/1.webp", isPrimary: true }],
    });
    const res = (await one(req(), params("u1")))!;
    expect(res.status).toBe(200);
    const { member } = await res.json();
    expect(member).toMatchObject({ id: "u1", city: "عمّان", height: 165, profileComplete: true, photos: [{ id: "p1" }] });
    expect(member.age).toBeGreaterThanOrEqual(26);
    expect(member.profile).toBeUndefined();
  });
});
