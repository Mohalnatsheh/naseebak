/**
 * «ابدأ نصيبك» (switch `first_visit_flow`, 2026-12-07): once, right after the setup, a new member goes through how it
 * works, then their first cards one at a time, then the notifications step. Db-free (client and server).
 *
 * Why (Jordan production, members who joined 7–60 days before 2026-12-07): members with 3+ «مهتم» in their first
 * 24 hours came back after day 1 62% of the time (37% with none) and paid 5.5% (1.0%); a chat in the first 3 days
 * kept 57% coming after week 1 (25% for a match with no chat).
 */
export const FIRST_VISIT_PATH = "/dashboard/start";

/** The fields of a feed card the ordering reads */
interface Orderable {
  likedYou?: true;
  activity?: string;
}

/**
 * The order of the first cards: someone who already said «مهتم» first (a «مهتم» back is a match at once), then people
 * active recently (the card says «نشط اليوم» / «نشطة هذا الأسبوع»), then the rest. Stable inside each group, so the
 * feed's score order stays.
 */
export function firstVisitOrder<T extends Orderable>(items: T[]): T[] {
  const group = (i: T) => (i.likedYou ? 0 : i.activity ? 1 : 2);
  return items.map((item, index) => ({ item, index })).sort((a, b) => group(a.item) - group(b.item) || a.index - b.index).map((x) => x.item);
}

/** Drop repeats (a card can be on both tabs while the feed refreshes), keeping the first */
export function uniqueById<T extends { id: string }>(items: T[]): T[] {
  const seen = new Set<string>();
  return items.filter((i) => (seen.has(i.id) ? false : (seen.add(i.id), true)));
}
