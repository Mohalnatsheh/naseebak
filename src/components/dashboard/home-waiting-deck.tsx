"use client";

import { useState } from "react";
import { useDashboardData } from "@/contexts/dashboard-context";
import { DecisionDeck, MatchBanner, type DeckMatch } from "@/components/suggestions/decision-deck";
import { firstVisitOrder } from "@/lib/first-visit";
import type { OpenFeedItem } from "@/lib/suggestions/feed-types";

/**
 * Home «مهتمون بك» as a deck (switch `home_waiting_deck`, 2026-12-07): the people who already said «مهتم» to the member,
 * one card at a time with «مهتم» / «لا» right on the home page (a «مهتم» back is a match at once, free while
 * `free_interest_reply` is on). People seen recently first (`firstVisitOrder`). The match banner stays after the last
 * card. `items`: the home's «مهتمون بك» list (feed tab `interested`).
 *
 * Why (Jordan, 2026-12-07): 421 women had 1,393 open cards a man already said «مهتم» to; a woman's «مهتم» became a
 * match 79% of the time.
 */
export function HomeWaitingDeck({ items }: { items: OpenFeedItem[] }) {
  const { counts } = useDashboardData();
  const [left, setLeft] = useState(() => firstVisitOrder(items.filter((i) => i.kind === "mutual")));
  const [credits, setCredits] = useState<number | null>(null);
  const [matched, setMatched] = useState<DeckMatch | null>(null);
  const current = left[0] ?? null;

  if (!current && !matched) return null;
  return (
    <div className="space-y-3">
      {matched && <MatchBanner name={matched.name} href={matched.href} />}
      {current && (
        <>
          {left.length > 1 && <p className="px-1 text-caption text-muted-ink">{`1 من ${left.length}`}</p>}
          <DecisionDeck
            current={current}
            credits={credits ?? counts.credits ?? 0}
            onCredits={setCredits}
            onDone={(item) => setLeft((prev) => prev.filter((i) => i.id !== item.id))}
            onAnswered={({ match }) => {
              if (match) setMatched(match);
            }}
          />
        </>
      )}
    </div>
  );
}
