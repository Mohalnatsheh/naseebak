import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse } from "next/server";

const db = vi.hoisted(() => ({
  successStory: { create: vi.fn(), findMany: vi.fn(), count: vi.fn(), groupBy: vi.fn() },
  user: { findMany: vi.fn() },
}));
vi.mock("@/lib/db", () => ({ db }));
const limit = vi.hoisted(() => ({ rateLimitDb: vi.fn() }));
vi.mock("@/lib/rate-limit-db", () => limit);
vi.mock("@/lib/countries/settings", async (orig) => ({
  ...(await orig<typeof import("@/lib/countries/settings")>()),
  activeCountryCodes: async () => ["JO", "SA", "LB"],
}));
const auth = vi.hoisted(() => ({ requireAdmin: vi.fn() }));
vi.mock("@/lib/auth", () => auth);

import { POST } from "@/app/api/stories/route";
import { GET as list } from "@/app/api/admin/stories/route";
import { GET as exportCsv } from "@/app/api/admin/stories/export/route";

const good = {
  name: " سارة ",
  phone: "٠٧٩ ١٢٣ ٤٥٦٧",
  country: "JO",
  stage: "ENGAGED",
  story: "تعارفنا عن طريق نصيبك قبل أشهر، والآن نحن مخطوبان.",
  publish: "ANONYMOUS",
};
const send = (body: unknown) => POST(new Request("http://x/api/stories", { method: "POST", body: JSON.stringify(body) }));
const admin = (url: string, country = "JO") => new Request(url, { headers: { cookie: `admin_country=${country}` } });

beforeEach(() => {
  vi.clearAllMocks();
  limit.rateLimitDb.mockResolvedValue({ success: true });
  auth.requireAdmin.mockResolvedValue({ session: { user: { id: "admin1" } } });
  db.successStory.count.mockResolvedValue(0);
  db.successStory.groupBy.mockResolvedValue([]);
  db.user.findMany.mockResolvedValue([]);
});

describe("sending a story", () => {
  it("saves it cleaned, with the international phone and nothing else from the body", async () => {
    const res = await send({ ...good, id: "hack", createdAt: "2020-01-01" });
    expect(res.status).toBe(201);
    expect(db.successStory.create).toHaveBeenCalledWith({
      data: { name: "سارة", phone: "962791234567", country: "JO", stage: "ENGAGED", story: good.story, publish: "ANONYMOUS" },
    });
  });

  it.each([
    ["name", { name: " " }],
    ["phone", { phone: "0512345678" }],
    ["stage", { stage: "toString" }],
    ["story", { story: "قصيرة" }],
    ["story", { story: "ق".repeat(3001) }],
    ["publish", { publish: undefined }],
  ])("points at a bad %s and saves nothing", async (field, over) => {
    const res = await send({ ...good, ...over });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ field, error: expect.stringMatching(/[؀-ۿ]/) });
    expect(db.successStory.create).not.toHaveBeenCalled();
  });

  it("answers a bot like a success without saving, and refuses a body that is not a form", async () => {
    expect((await send({ ...good, website: "spam" })).status).toBe(201);
    expect((await send(null)).status).toBe(400);
    expect(db.successStory.create).not.toHaveBeenCalled();
  });

  it("stops too many from one number", async () => {
    limit.rateLimitDb.mockImplementation(async (key: string) => ({ success: !key.startsWith("story:phone:962791234567") }));
    expect((await send(good)).status).toBe(429);
    expect(db.successStory.create).not.toHaveBeenCalled();
  });
});

describe("admin", () => {
  const row = { name: "سارة", phone: "962791234567", country: "JO", stage: "ENGAGED", story: "=قصة", publish: "NO", createdAt: new Date("2026-12-26T10:00:00Z") };
  beforeEach(() => {
    // The list / export query, then the first story of each number
    db.successStory.findMany.mockResolvedValueOnce([{ ...row, id: "second" }, { ...row, id: "first" }]).mockResolvedValueOnce([{ id: "first" }]);
    db.successStory.count.mockResolvedValue(2);
    db.successStory.groupBy.mockResolvedValue([{ phone: row.phone }]);
    db.user.findMany.mockResolvedValue([{ id: "u1", phone: row.phone, firstName: "سارة", lastName: "أحمد", status: "ACTIVE" }]);
  });

  it("lists the country's stories, counts each number once in the draw and links the member", async () => {
    const body = await (await list(admin("http://x/api/admin/stories", "SA"))).json();
    expect(db.successStory.findMany.mock.calls[0][0].where).toEqual({ country: "SA" });
    expect(body).toMatchObject({ total: 2, entrants: 1 });
    expect(body.stories.map((s: { id: string; inDraw: boolean }) => [s.id, s.inDraw])).toEqual([["second", false], ["first", true]]);
    expect(body.stories[0].member.id).toBe("u1");
  });

  it("exports them, with a story starting with = kept as text", async () => {
    const csv = await (await exportCsv(admin("http://x/api/admin/stories/export"))).text();
    expect(csv).toContain("'=قصة");
    expect(csv).toContain("No (repeat number)");
  });

  it("is for admins only", async () => {
    auth.requireAdmin.mockResolvedValue({ error: NextResponse.json({}, { status: 403 }) });
    expect((await list(admin("http://x/api/admin/stories"))).status).toBe(403);
    expect((await exportCsv(admin("http://x/api/admin/stories/export"))).status).toBe(403);
    expect(db.successStory.findMany).not.toHaveBeenCalled();
  });
});
