import { describe, it, expect } from "vitest";
import { FIRST_VISIT_PATH, firstVisitOrder, uniqueById } from "@/lib/first-visit";

describe("«ابدأ نصيبك» card order", () => {
  it("someone who already said «مهتم» first, then people active recently, then the rest (score order kept)", () => {
    const items = [
      { id: "a" },
      { id: "b", activity: "نشط اليوم" },
      { id: "c", likedYou: true as const },
      { id: "d" },
      { id: "e", activity: "نشطة هذا الأسبوع" },
      { id: "f", likedYou: true as const, activity: "نشط اليوم" },
    ];
    expect(firstVisitOrder(items).map((i) => i.id)).toEqual(["c", "f", "b", "e", "a", "d"]);
  });

  it("drops a card that is on both tabs, keeping the first", () => {
    expect(uniqueById([{ id: "x", n: 1 }, { id: "y", n: 2 }, { id: "x", n: 3 }])).toEqual([{ id: "x", n: 1 }, { id: "y", n: 2 }]);
  });

  it("lives under the dashboard", () => {
    expect(FIRST_VISIT_PATH).toBe("/dashboard/start");
  });
});
