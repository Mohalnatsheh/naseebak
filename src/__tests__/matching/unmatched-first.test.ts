import { describe, it, expect, vi, beforeEach } from "vitest";

const db = vi.hoisted(() => ({
  mutualMatch: { findMany: vi.fn() },
  conversation: { findMany: vi.fn() },
}));
vi.mock("@/lib/db", () => ({ db }));
vi.mock("@/lib/settings", () => ({ getCycleFlags: vi.fn() }));
vi.mock("@/lib/onesignal", () => ({ sendPushNotification: vi.fn() }));
vi.mock("@/lib/notify", () => ({ notify: vi.fn(), notifyMany: vi.fn() }));
vi.mock("@/lib/intro/match", () => ({ createMutualMatch: vi.fn() }));
vi.mock("@/lib/intro/followup", () => ({ isEngaged: vi.fn(async () => false), NOT_ENGAGED: {} }));

import { matchLevels, unmatchedFirstOrder } from "@/lib/matching/auto-suggest";

beforeEach(() => vi.clearAllMocks());

describe("suggest_unmatched_first: matchLevels", () => {
  it("0 = no match, 1 = matches but no open chat, 2 = an open chat", async () => {
    db.mutualMatch.findMany.mockResolvedValue([
      { femaleId: "b", maleId: "other1" },
      { femaleId: "c", maleId: "other2" },
    ]);
    db.conversation.findMany.mockResolvedValue([{ match: { femaleId: "c", maleId: "other2" } }]);
    const levels = await matchLevels(["a", "b", "c"]);
    expect(levels.get("a") ?? 0).toBe(0);
    expect(levels.get("b")).toBe(1);
    expect(levels.get("c")).toBe(2);
    // People outside the list (the partners) are not counted
    expect(levels.has("other1")).toBe(false);
    // Only open chats: ACTIVE and not run out
    expect(db.conversation.findMany.mock.calls[0][0].where).toMatchObject({ status: "ACTIVE", expiresAt: { gt: expect.any(Date) } });
  });

  it("no query for an empty list", async () => {
    expect((await matchLevels([])).size).toBe(0);
    expect(db.mutualMatch.findMany).not.toHaveBeenCalled();
  });
});

describe("suggest_unmatched_first: unmatchedFirstOrder", () => {
  const level: Record<string, number> = { a: 2, b: 0, c: 1, d: 0, e: 2, f: 0 };
  const full = new Set(["f"]);
  const list = [
    { id: "a", score: 90 },
    { id: "b", score: 85 },
    { id: "c", score: 80 },
    { id: "f", score: 78 }, // full: still after the free ones of its score level
    { id: "d", score: 60 }, // under 70: after every 70%+
    { id: "e", score: 65 },
  ];
  it("70%+ first, a free slot first, then no match → no open chat → open chat, score order inside", () => {
    const out = unmatchedFirstOrder(list, (id) => full.has(id), (id) => level[id] ?? 0, (r) => r.id);
    expect(out.map((r) => r.id)).toEqual(["b", "c", "a", "f", "d", "e"]);
  });

  it("everyone at the same level keeps the score order", () => {
    const out = unmatchedFirstOrder(list, () => false, () => 0, (r) => r.id);
    expect(out.map((r) => r.id)).toEqual(["a", "b", "c", "f", "d", "e"]);
  });
});
