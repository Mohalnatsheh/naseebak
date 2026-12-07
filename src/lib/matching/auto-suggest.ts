/**
 * Automatic suggestions: a user starts receiving suggestions as soon as their profile
 * reaches SUGGESTIONS_MIN_COMPLETENESS, without waiting for an admin "Generate" run.
 * Same scoring, minimum score and exclusion rules as /api/admin/suggestions/generate.
 *
 * Limits per mode: legacy tops up to 3 only when nothing is pending (score >= 30); per-request mode
 * adds the weekly cap (WEEKLY_FREE_SUGGESTIONS per rolling 7 days). Credit-on-interest (switch
 * `credit_on_interest`) has no weekly cap: a person holds at most MAX_OPEN_SUGGESTIONS (10) undecided
 * suggestions (a MUTUAL row counts for both sides), topped up on page open / profile save, after a
 * decision and when a suggestion expires; candidates already holding 5 are skipped; minimum score is
 * `minSuggestionScore()` (60, 30 otherwise); `emptyReason` is `pending` (5 open) or
 * `no_candidates`, never `weekly_cap`.
 */
import { db } from "@/lib/db";
import { acceptsAge, ageRangesFit, calculateCompatibility, mutuallyAcceptable } from "@/lib/matching/score";
import { religionsMatch } from "@/lib/profile-religion";
import { meetsSuggestionGate } from "@/lib/profile-completeness";
import { notifyCreditsExhausted, recordCredit, refundCredits, reserveCredits, WEEKLY_FREE_SUGGESTIONS } from "@/lib/credits";
import { getCycleFlags, type CycleFlags } from "@/lib/settings";
import { notify, notifyMany } from "@/lib/notify";
import { isTestPhone, testPhones } from "@/lib/test-accounts";
import { MUTUAL_SUGGESTION_MS, SLOT_IDLE_DAYS, notifyInterestShown, revealHiddenFor, slotMutualWhere } from "@/lib/suggestions/mutual";
import { NOT_ENGAGED, isEngaged } from "@/lib/intro/followup";
import { activeWhere, CANDIDATE_ACTIVE_DAYS, CANDIDATE_FALLBACK_DAYS, candidateActiveDays, isActive, recentlySeenWhere } from "@/lib/activity";
import { arabicCount } from "@/lib/utils";
import { startOfAmmanDay } from "@/lib/amman-day";
import type { SuggestionDecision, SuggestionStatus } from "@prisma/client";

const MAX_NEW_SUGGESTIONS = 3;
const MIN_SCORE = 30;
/** Credit-on-interest: a person holds at most this many undecided suggestions (replaces the weekly cap) */
export const MAX_OPEN_SUGGESTIONS = 10;
/** A pair whose card closed with neither side answering may be suggested again after this long */
export const RESUGGEST_AFTER_DAYS = 30;
/** `notify` once-per-day key shared by every "new suggestions" notice */
const NEW_SUGGESTIONS_DAILY = "new-suggestions";
// 60 since 2026-10-19 (owner, on production data: 50–54% cards got «مهتم» 5% of the time, no match below 60)
const MIN_SCORE_CREDIT_ON_INTEREST = 60;
/**
 * Cards from here go first; 60–69 only fill what's left (30 days to 6 Nov 2026: 60–69 was 48% of cards and 9% of
 * matches, 0.2% became a match against 3.2% at 80+). 60 stays the floor so small pools aren't left empty.
 */
export const PREFERRED_SCORE = 70;
// When a run finds no suitable candidate, wait before scanning again (per user, per server process)
const RETRY_COOLDOWN_MS = 30 * 60 * 1000;
// One map per server process, shared by every route (Next.js may give each route its own copy of this module)
const store = globalThis as unknown as { __naseebakEmptyRuns?: Map<string, number> };
const lastEmptyRun = (store.__naseebakEmptyRuns ??= new Map<string, number>());

/** The member changed what they look for: the next run searches at once, whatever the last search found */
export function clearSuggestCooldown(userId: string): void {
  lastEmptyRun.delete(userId);
}
const inFlight = new Map<string, Promise<SuggestOutcome>>();
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/** Why a run created nothing (null: created some, or the user isn't eligible at all). */
export type SuggestEmptyReason = "weekly_cap" | "no_candidates" | "pending";
export interface SuggestOutcome {
  created: number;
  reason: SuggestEmptyReason | null;
}
/** Pairs being created right now (see the pair check before createMany) */
const pairsInFlight = new Set<string>();
const outcome = (created: number, reason: SuggestEmptyReason | null = null): SuggestOutcome => ({ created, reason });

/**
 * One "new suggestions" notice to the person a run was for, counting both the cards just created and
 * the ones shown again now that they have room (revealed); once a day like every such notice.
 */
async function notifyNewForMe(userId: string, count: number): Promise<void> {
  if (count <= 0) return;
  const body =
    count === 1
      ? "وصلك اقتراح توافق جديد. يمكنك الاطلاع عليه الآن."
      : `وصلك ${arabicCount(count, { one: "اقتراح توافق جديد", two: "اقتراحا توافق جديدان", few: "اقتراحات توافق جديدة", many: "اقتراح توافق جديد" })}. يمكنك الاطلاع عليها الآن.`;
  await notify({ userId, type: "SUGGESTION", title: "اقتراحات توافق جديدة", body, url: "/dashboard/suggestions", oncePerDay: NEW_SUGGESTIONS_DAILY });
}

/**
 * Lowest compatibility score that may be suggested (credit-on-interest raises it, since an "interested" costs a credit).
 * A country under relaxed matching (`sa_relaxed_matching`, `lb_relaxed_matching`) has none: everyone who passes «شروط أساسية» may be suggested,
 * still best score first.
 */
export function minSuggestionScore(flags: CycleFlags, country?: string | null): number {
  if (country && flags.relaxedCountries?.includes(country)) return 0;
  return flags.creditOnInterest ? MIN_SCORE_CREDIT_ON_INTEREST : MIN_SCORE;
}

/**
 * `respect_age_range` covers Jordan only (owner, 2026-11-28): in Lebanon, with about 3 men per woman, it left
 * 23% of active men with no cards and halved matches from new cards on its first day.
 */
export const AGE_RANGE_COUNTRIES: readonly string[] = ["JO"];

/** Both age ranges are respected for a new card made for a member of this country */
export function ageRangeApplies(flags: CycleFlags, country?: string | null): boolean {
  return !!flags.respectAgeRange && !!country && AGE_RANGE_COUNTRIES.includes(country);
}

/**
 * Suggestions filling this user's slots: MUTUAL rows they haven't decided on (either side) + legacy
 * PENDING. A card whose other person has been away SLOT_IDLE_DAYS no longer fills a slot (slotMutualWhere).
 */
export async function openSuggestionCount(userId: string): Promise<number> {
  const [mutual, legacy] = await Promise.all([
    db.suggestion.count({ where: slotMutualWhere(userId) }),
    db.suggestion.count({ where: { recipientId: userId, status: "PENDING", flow: "LEGACY" } }),
  ]);
  return mutual + legacy;
}

/** openSuggestionCount for many users at once (users with none are absent from the map). */
export async function openCounts(userIds: string[]): Promise<Map<string, number>> {
  const now = new Date();
  const open = { flow: "MUTUAL" as const, status: "PENDING" as const, expiresAt: { gt: now } };
  // Same rule as slotMutualWhere: an old card with a partner away SLOT_IDLE_DAYS doesn't fill a slot
  const fresh = { createdAt: { gte: new Date(now.getTime() - SLOT_IDLE_DAYS * 24 * 60 * 60 * 1000) } };
  const here = activeWhere(SLOT_IDLE_DAYS, now);
  const [asRecipient, asCandidate, legacy] = await Promise.all([
    db.suggestion.groupBy({
      by: ["recipientId"],
      // Same as openMutualWhere: a partner who left doesn't fill a slot; a hidden card still does, and a
      // card in «مهتمون بك» doesn't (slotMutualWhere)
      where: { ...open, recipientId: { in: userIds }, recipientDecision: null, candidateDecision: null, candidate: { isDeactivated: false, status: { not: "SUSPENDED" } }, OR: [fresh, { candidate: here }] },
      _count: true,
    }),
    db.suggestion.groupBy({
      by: ["candidateId"],
      where: { ...open, candidateId: { in: userIds }, candidateDecision: null, recipientDecision: null, hiddenFromCandidate: false, recipient: { isDeactivated: false, status: { not: "SUSPENDED" } }, OR: [fresh, { recipient: here }] },
      _count: true,
    }),
    db.suggestion.groupBy({
      by: ["recipientId"],
      where: { recipientId: { in: userIds }, status: "PENDING", flow: "LEGACY" },
      _count: true,
    }),
  ]);
  const counts = new Map<string, number>();
  for (const r of [...asRecipient, ...legacy]) counts.set(r.recipientId, (counts.get(r.recipientId) ?? 0) + r._count);
  for (const r of asCandidate) counts.set(r.candidateId, (counts.get(r.candidateId) ?? 0) + r._count);
  return counts;
}

export const scoringSelect = {
  id: true,
  gender: true,
  // Members are only paired within their own country (see the candidate query in `generate`)
  country: true,
  profile: true,
  personalityResult: { select: { vector: true, personalityType: true } },
  photos: { select: { id: true } },
  identityDoc: { select: { status: true } },
  parentInfo: { select: { id: true, parentName: true } },
  // `suggest_today_first` orders new cards by it; never sent to a client
  lastActiveAt: true,
} as const;

/**
 * Create up to 3 new suggestions for `userId` (as recipient) when they have none pending.
 * Returns the number of suggestions created. Never throws for "nothing to do" cases.
 */
export function autoSuggestForUser(userId: string): Promise<number> {
  return shared(userId).then((o) => o.created);
}

/**
 * Same run as autoSuggestForUser, plus why nothing was created (for the suggestions page empty state)
 * and, at the weekly cap, when the next suggestions can arrive.
 */
export async function autoSuggestWithReason(
  userId: string
): Promise<SuggestOutcome & { nextSuggestionsAt: Date | null }> {
  const o = await shared(userId);
  const nextSuggestionsAt = o.reason === "weekly_cap" ? await nextSuggestionsAtFor(userId) : null;
  return { ...o, nextSuggestionsAt };
}

function shared(userId: string): Promise<SuggestOutcome> {
  // Concurrent requests for the same user share one run (avoids duplicate notifications)
  const running = inFlight.get(userId);
  if (running) return running;
  const run = generate(userId).finally(() => inFlight.delete(userId));
  inFlight.set(userId, run);
  return run;
}

/** When the oldest suggestion of the rolling 7-day window ages out (a free slot opens). */
export async function nextSuggestionsAtFor(userId: string, now = new Date()): Promise<Date | null> {
  const { mutualSuggestions: mutual, creditOnInterest } = await getCycleFlags();
  // Credit-on-interest has no weekly cap, so there is no "next suggestions" date
  if (creditOnInterest) return null;
  const weekAgo = new Date(now.getTime() - WEEK_MS);
  const oldest = await db.suggestion.findFirst({
    where: mutual
      ? { OR: [{ recipientId: userId }, { candidateId: userId }], createdAt: { gte: weekAgo } }
      : { recipientId: userId, createdAt: { gte: weekAgo } },
    orderBy: { createdAt: "asc" },
    select: { createdAt: true },
  });
  return oldest ? new Date(oldest.createdAt.getTime() + WEEK_MS) : null;
}

/**
 * Order to hand out free slots: 70%+ first, then the rest; within each, people with a free slot (a card they can see
 * at once), then by score. A full candidate still gets the card, hidden until they have room.
 */
export function orderForSlots<T extends { score: number }>(list: T[], isFull: (id: string) => boolean, idOf: (item: T) => string): T[] {
  const weak = (r: T) => Number(r.score < PREFERRED_SCORE);
  return [...list].sort((a, b) => weak(a) - weak(b) || Number(isFull(idOf(a))) - Number(isFull(idOf(b))) || b.score - a.score);
}

/**
 * Switch `suggest_unmatched_first` (2026-12-07): how taken a candidate already is. 0 = no match yet, 1 = matches but no
 * open chat, 2 = an open chat (ACTIVE, not run out). Jordan, men's «مهتم» in the 30 days to 2026-12-07: a woman with no
 * match yet ended in a match ≈53% of the time, with an open chat ≈45%.
 */
export async function matchLevels(ids: string[], now: Date = new Date()): Promise<Map<string, number>> {
  const levels = new Map<string, number>();
  if (ids.length === 0) return levels;
  const either = { OR: [{ femaleId: { in: ids } }, { maleId: { in: ids } }] };
  const [matches, chats] = await Promise.all([
    db.mutualMatch.findMany({ where: either, select: { femaleId: true, maleId: true } }),
    db.conversation.findMany({
      where: { status: "ACTIVE", expiresAt: { gt: now }, match: either },
      select: { match: { select: { femaleId: true, maleId: true } } },
    }),
  ]);
  const wanted = new Set(ids);
  for (const m of matches) for (const id of [m.femaleId, m.maleId]) if (wanted.has(id)) levels.set(id, Math.max(levels.get(id) ?? 0, 1));
  for (const c of chats) for (const id of [c.match.femaleId, c.match.maleId]) if (wanted.has(id)) levels.set(id, 2);
  return levels;
}

/**
 * Switch `suggest_unmatched_first`: inside `orderForSlots`' groups (70%+ first, a free slot first), people with no match
 * yet come first, then people with matches but no open chat, then people in an open chat; score order inside. Stable.
 */
export function unmatchedFirstOrder<T extends { score: number }>(
  list: T[],
  isFull: (id: string) => boolean,
  level: (id: string) => number,
  idOf: (item: T) => string,
): T[] {
  const weak = (r: T) => Number(r.score < PREFERRED_SCORE);
  return list
    .map((r, i) => ({ r, i }))
    .sort((a, b) =>
      weak(a.r) - weak(b.r) ||
      Number(isFull(idOf(a.r))) - Number(isFull(idOf(b.r))) ||
      level(idOf(a.r)) - level(idOf(b.r)) ||
      a.i - b.i)
    .map((x) => x.r);
}

/**
 * Switch `respect_age_range`: below this many open cards, the gap may be filled with people outside either age range,
 * so a member with a narrow range is never left with a short «جديدة»
 */
export const AGE_SAFETY_OPEN = 5;
/** Switch `suggest_today_first`: "today" = seen in the last 24 hours */
export const TODAY_MS = 24 * 60 * 60 * 1000;

/**
 * Switch `suggest_today_first` (2026-11-27): 70%+ seen today, 70%+ others, under 70% seen today, then the rest. Stable,
 * so the slot order inside each group stays. Production (Jordan): a «مهتم» to someone seen that day became a match 30%
 * of the time for men, 10% one day later.
 */
export function todayFirstOrder<T extends { score: number }>(list: T[], seenToday: (item: T) => boolean): T[] {
  const group = (r: T) => (r.score < PREFERRED_SCORE ? 2 : 0) + (seenToday(r) ? 0 : 1);
  return list.map((r, i) => ({ r, i, g: group(r) })).sort((a, b) => a.g - b.g || a.i - b.i).map((x) => x.r);
}

/**
 * Switch `respect_age_range`: people inside both age ranges first (up to `limit`), then people outside only to bring
 * the member up to AGE_SAFETY_OPEN open cards. `openNow` = open cards before these.
 */
export function pickNewCards<T>(fit: T[], outside: T[], limit: number, openNow: number): T[] {
  const taken = fit.slice(0, Math.max(0, limit));
  const room = Math.min(limit - taken.length, AGE_SAFETY_OPEN - openNow - taken.length);
  return room > 0 ? [...taken, ...outside.slice(0, room)] : taken;
}

/** A past row between two people, as far as "may they be suggested again?" is concerned */
export interface PastRow {
  id?: string;
  recipientId: string;
  candidateId: string;
  status: SuggestionStatus;
  recipientDecision: SuggestionDecision | null;
  candidateDecision: SuggestionDecision | null;
  expiresAt: Date | null;
  updatedAt: Date;
  closedByChange?: boolean;
}

/**
 * Closed with neither side answering, more than RESUGGEST_AFTER_DAYS ago, or at once when a member's own change
 * closed it: they never really met.
 */
export function isResuggestable(row: PastRow, now = new Date()): boolean {
  if (row.status !== "EXPIRED" || row.recipientDecision || row.candidateDecision) return false;
  if (row.closedByChange) return true;
  const closedAt = row.expiresAt ?? row.updatedAt;
  return closedAt.getTime() <= now.getTime() - RESUGGEST_AFTER_DAYS * 24 * 60 * 60 * 1000;
}

/**
 * How `userId` and each other person may be paired now, from all their past rows: absent = never
 * suggested (new row userId → them); "reverse" = only an old unanswered row userId → them exists, so
 * the new one goes the other way (one row per direction); "no" = they met, or both directions are used.
 */
export function pairAvailability(userId: string, rows: PastRow[], now = new Date()): Map<string, "reverse" | "no"> {
  const byPartner = new Map<string, PastRow[]>();
  // A card closed by a change is given back as it is (`generate`), so it takes up neither direction
  for (const r of rows) {
    if (r.closedByChange && isResuggestable(r, now)) continue;
    const other = r.recipientId === userId ? r.candidateId : r.recipientId;
    byPartner.set(other, [...(byPartner.get(other) ?? []), r]);
  }
  const result = new Map<string, "reverse" | "no">();
  for (const [other, list] of byPartner) {
    const forward = list.some((r) => r.recipientId === userId);
    const backward = list.some((r) => r.candidateId === userId);
    if (!list.every((r) => isResuggestable(r, now)) || (forward && backward)) result.set(other, "no");
    else if (forward) result.set(other, "reverse");
    // Only an old row them → userId: the usual direction userId → them is free (not in the map)
  }
  return result;
}

/** A «مهتم» can still come back this long after its card closed */
export const SECOND_CHANCE_DAYS = 30;
/**
 * At most this many second-chance cards come back to one member per Amman day. They land in «مهتمون بك», which
 * takes no «جديدة» slot, so they no longer wait for room there (2026-11-07: 120 of 165 were blocked by a full «جديدة»).
 */
export const SECOND_CHANCE_PER_DAY = 3;

/** How many more second-chance cards may come back to `userId` today (the other side's «مهتم» is from before today) */
async function secondChanceRoomToday(userId: string, now: Date): Promise<number> {
  const today = startOfAmmanDay(now);
  const done = await db.suggestion.count({
    where: {
      reopenedAt: { gte: today },
      OR: [
        { recipientId: userId, candidateDecision: "INTERESTED", candidateDecidedAt: { lt: today } },
        { candidateId: userId, recipientDecision: "INTERESTED", recipientDecidedAt: { lt: today } },
      ],
    },
  });
  return Math.max(0, SECOND_CHANCE_PER_DAY - done);
}

/** On the site between the other's «مهتم» and the card closing: they could have answered it. */
export function seenDuringWait(days: Date[], saidAt: Date | null, closedAt: Date | null): boolean {
  if (!saidAt || !closedAt) return true;
  return days.some((d) => d > saidAt && d <= closedAt);
}

/**
 * Cards closed by time with the other's «مهتم» never answered because this member was away. A silent
 * «مهتم» would otherwise end the pair for good (`isResuggestable`). Best match first; each comes back
 * once, and only if the pair still fits and neither has moved on.
 */
export async function secondChanceCards(
  user: Parameters<typeof calculateCompatibility>[0] & { id: string; country: string },
  flags: CycleFlags,
  now = new Date(),
): Promise<string[]> {
  const partner = { isDeactivated: false, status: { not: "SUSPENDED" as const }, isFlagged: false, country: user.country, ...NOT_ENGAGED };
  const rows = await db.suggestion.findMany({
    where: {
      flow: "MUTUAL",
      status: "EXPIRED",
      closedByChange: false,
      reopenedAt: null,
      expiresAt: { gt: new Date(now.getTime() - SECOND_CHANCE_DAYS * 24 * 60 * 60 * 1000), lte: now },
      OR: [
        { recipientId: user.id, recipientDecision: null, candidateDecision: "INTERESTED", candidate: partner },
        { candidateId: user.id, candidateDecision: null, recipientDecision: "INTERESTED", recipient: partner },
      ],
    },
    select: {
      id: true, recipientId: true, candidateId: true, recipientDecidedAt: true, candidateDecidedAt: true, expiresAt: true,
      recipient: { select: scoringSelect }, candidate: { select: scoringSelect },
    },
    orderBy: { compatibilityScore: "desc" },
  });
  if (rows.length === 0) return [];
  const [days, blocks, matches] = await Promise.all([
    db.activityDay.findMany({
      where: { userId: user.id, day: { gte: new Date(now.getTime() - (SECOND_CHANCE_DAYS + 7) * 24 * 60 * 60 * 1000) } },
      select: { day: true },
    }),
    db.block.findMany({
      where: { OR: [{ blockerId: user.id }, { blockedId: user.id }] },
      select: { blockerId: true, blockedId: true },
    }),
    db.mutualMatch.findMany({
      where: { OR: [{ femaleId: user.id }, { maleId: user.id }] },
      select: { femaleId: true, maleId: true },
    }),
  ]);
  const seen = days.map((d) => d.day);
  const gone = new Set([...blocks.flatMap((b) => [b.blockerId, b.blockedId]), ...matches.flatMap((m) => [m.femaleId, m.maleId])]);
  return rows
    .filter((r) => {
      const mine = r.recipientId === user.id;
      const other = mine ? r.candidate : r.recipient;
      return !gone.has(other.id)
        && !seenDuringWait(seen, mine ? r.candidateDecidedAt : r.recipientDecidedAt, r.expiresAt)
        && meetsSuggestionGate(other, flags.introRequests)
        && mutuallyAcceptable(user, other)
        && calculateCompatibility(user, other) >= minSuggestionScore(flags, user.country);
    })
    .map((r) => r.id);
}

/** Bring up to `room` of them back for a full 7 days. The first person's refund stands: they aren't charged again. */
async function reopenSecondChances(user: Parameters<typeof secondChanceCards>[0], flags: CycleFlags, room: number): Promise<number> {
  if (room <= 0) return 0;
  const now = new Date();
  const ids = (await secondChanceCards(user, flags, now)).slice(0, room);
  let reopened = 0;
  for (const id of ids) {
    const { count } = await db.suggestion.updateMany({
      where: { id, status: "EXPIRED", reopenedAt: null },
      data: {
        status: "PENDING",
        reopenedAt: now,
        expiresAt: new Date(now.getTime() + MUTUAL_SUGGESTION_MS),
        hiddenFromCandidate: false,
        reminderSentAt: null,
      },
    });
    reopened += count;
  }
  if (reopened > 0) await notifyInterestShown(user.id, ids[0], now).catch((e) => console.error("[suggestions] second chance notice:", e));
  return reopened;
}

async function generate(userId: string): Promise<SuggestOutcome> {

  const user = await db.user.findUnique({
    where: { id: userId },
    select: {
      ...scoringSelect,
      role: true,
      isDeactivated: true,
      status: true,
      matchCredits: true,
      isFlagged: true,
      lastActiveAt: true,
      updatedAt: true,
      phone: true,
    },
  });
  if (!user || user.role !== "USER" || user.isDeactivated || !user.profile?.isComplete) return outcome(0);
  if (user.status === "SUSPENDED") return outcome(0);
  // Flagged by an admin (or by the old automatic rule before 2026-11-07): no new automatic suggestions until an admin clears the flag.
  // Existing suggestions and matches are left as they are.
  if (user.isFlagged) return outcome(0);
  // Told us an introduction ended in an engagement: no new suggestions (undo on the match card)
  if (await isEngaged(userId)) return outcome(0);
  // Idle 30+ days: nothing new is generated; they get suggestions lazily when they come back
  if (!isActive(user)) return outcome(0);
  // Per-request mode: suggestions are free (capped weekly); credits are spent on intro requests.
  // Legacy mode: each suggestion uses 1 credit — none left means the user must recharge.
  // Simultaneous flow: one row shown to both people, dealbreakers are hard filters
  const flags = await getCycleFlags();
  const { introRequests: perRequestCredits, mutualSuggestions: mutual, creditOnInterest } = flags;
  if (!perRequestCredits && user.matchCredits <= 0) return outcome(0);
  if (!meetsSuggestionGate(user, perRequestCredits)) return outcome(0);
  // Away 7+ days: no new cards pile up for them, nor are hidden ones shown. Opening the page marks them
  // active first, so everything resumes the moment they return
  // (3 days with `suggest_active_3_days`)
  if (creditOnInterest && !isActive(user, candidateActiveDays(flags))) return outcome(0);

  // Only top up when the user has nothing waiting
  // (credit-on-interest: top up to MAX_OPEN_SUGGESTIONS instead, with no weekly cap)
  const weekAgo = new Date(Date.now() - WEEK_MS);
  let limit = Math.min(MAX_NEW_SUGGESTIONS, user.matchCredits);
  // Cards made for others while I was full, shown now that I have room (before anyone new)
  let revealed = 0;
  // A «مهتم» I missed while away: first of all, and with its own notice rather than "new suggestions"
  let reopened = 0;
  if (creditOnInterest) {
    // Back in «مهتمون بك», so it takes no «جديدة» slot: it comes back whatever «جديدة» holds (a few a day)
    reopened = await reopenSecondChances(user, flags, await secondChanceRoomToday(userId, new Date()));
    const open = await openSuggestionCount(userId);
    limit = MAX_OPEN_SUGGESTIONS - open;
    if (limit <= 0) return outcome(reopened, reopened > 0 ? null : "pending");
    const shown = limit > 0 ? await revealHiddenFor(userId, limit, new Date(), user.country) : 0;
    revealed = reopened + shown;
    limit -= shown;
    if (limit <= 0) {
      await notifyNewForMe(userId, shown);
      return outcome(revealed);
    }
  } else {
    const pending = mutual
      ? await openSuggestionCount(userId)
      : await db.suggestion.count({ where: { recipientId: userId, status: "PENDING" } });
    if (pending > 0) return outcome(0, "pending");
  }
  if (perRequestCredits && !creditOnInterest) {
    // Both people see a MUTUAL row, so it counts on either side
    const thisWeek = await db.suggestion.count({
      where: mutual
        ? { OR: [{ recipientId: userId }, { candidateId: userId }], createdAt: { gte: weekAgo } }
        : { recipientId: userId, createdAt: { gte: weekAgo } },
    });
    limit = Math.min(MAX_NEW_SUGGESTIONS, WEEKLY_FREE_SUGGESTIONS - thisWeek);
    if (limit <= 0) return outcome(0, "weekly_cap");
  }

  // A recent scan found nobody new: wait before scanning again (cards waiting for me were shown above)
  const last = lastEmptyRun.get(userId);
  if (last && Date.now() - last < RETRY_COOLDOWN_MS) {
    if (revealed === 0) return outcome(0, "no_candidates");
    await notifyNewForMe(userId, revealed - reopened);
    return outcome(revealed);
  }

  const runStart = new Date();
  const pastSelect = {
    id: true, recipientId: true, candidateId: true, status: true, recipientDecision: true, candidateDecision: true, expiresAt: true, updatedAt: true, closedByChange: true,
  } as const;
  const [suggested, matches, blocks] = await Promise.all([
    db.suggestion.findMany({
      where: { OR: [{ recipientId: userId }, { candidateId: userId }] },
      select: pastSelect,
    }),
    db.mutualMatch.findMany({
      where: { OR: [{ femaleId: userId }, { maleId: userId }] },
      select: { femaleId: true, maleId: true },
    }),
    db.block.findMany({
      where: { OR: [{ blockerId: userId }, { blockedId: userId }] },
      select: { blockerId: true, blockedId: true },
    }),
  ]);
  // Shared flow: a pair whose card closed unanswered on both sides long ago may meet again
  const availability = mutual ? pairAvailability(userId, suggested) : null;
  const excluded = new Set<string>([
    ...(availability
      ? [...availability].filter(([, a]) => a === "no").map(([id]) => id)
      : suggested.flatMap((s) => [s.recipientId, s.candidateId])),
    ...matches.flatMap((m) => [m.femaleId, m.maleId]),
    ...blocks.flatMap((b) => [b.blockerId, b.blockedId]),
  ]);
  excluded.delete(userId);

  const findCandidates = (days: number) => db.user.findMany({
    where: {
      role: "USER",
      isDeactivated: false,
      status: { not: "SUSPENDED" },
      isFlagged: false,
      // Idle 30+ days (COALESCE(lastActiveAt, updatedAt)): not suggested to anyone until they return.
      // Shared flow: only people seen in the last 7 days, so a «مهتم» reaches someone who will answer
      ...(mutual ? recentlySeenWhere(days) : activeWhere()),
      gender: user.gender === "MALE" ? "FEMALE" : "MALE",
      // Same country only (an account's country follows its phone). A future system setting
      // `cross_country_matching` (off) will lift this; existing rows/matches are left as they are.
      country: user.country,
      profile: { isComplete: true },
      ...NOT_ENGAGED,
      // Test accounts only meet each other; real users never meet them
      phone: isTestPhone(user.phone) ? { in: testPhones() } : { notIn: testPhones() },
      ...(excluded.size > 0 && { id: { notIn: [...excluded] } }),
    },
    select: scoringSelect,
  });

  const rank = (list: Awaited<ReturnType<typeof findCandidates>>) => list
    .filter((c) => meetsSuggestionGate(c, perRequestCredits))
    .filter((c) => (mutual ? mutuallyAcceptable(user, c) : religionsMatch(user.profile, c.profile)))
    .map((c) => ({ candidate: c, score: calculateCompatibility(user, c) }))
    .filter(({ score }) => score >= minSuggestionScore(flags, user.country))
    .sort((a, b) => b.score - a.score);
  // `suggest_active_3_days`: people seen in 3 days first; nobody there → 7 days
  const firstDays = mutual ? candidateActiveDays(flags) : CANDIDATE_ACTIVE_DAYS;
  let ranked = rank(await findCandidates(firstDays));
  if (mutual && ranked.length === 0 && firstDays < CANDIDATE_ACTIVE_DAYS) ranked = rank(await findCandidates(CANDIDATE_ACTIVE_DAYS));
  // Nobody among people seen this week: look a little further rather than leave the member with nothing
  if (mutual && ranked.length === 0) ranked = rank(await findCandidates(CANDIDATE_FALLBACK_DAYS));
  // Credit-on-interest: the candidates' own open counts; a full candidate still gets the card, hidden
  // until I say «مهتم» or they free a slot (never skipped, so a good match never waits for their slots)
  let busy = new Map<string, number>();
  if (mutual && ranked.length > 0) {
    // Per-request mode: skip people who already got their weekly share, so popular profiles aren't flooded
    const ids = ranked.map((r) => r.candidate.id);
    if (creditOnInterest) {
      busy = await openCounts(ids);
      // Within a score level, a card they can see at once beats a slightly better one hidden behind their
      // full list (G53, production: 300 of 698 hidden)
      const full = (id: string) => (busy.get(id) ?? 0) >= MAX_OPEN_SUGGESTIONS;
      ranked = orderForSlots(ranked, full, (r) => r.candidate.id);
      // `suggest_unmatched_first`: people with no match / no open chat first (today-first below keeps this order inside its groups)
      if (flags.unmatchedFirst) {
        const levels = await matchLevels(ids);
        ranked = unmatchedFirstOrder(ranked, full, (id) => levels.get(id) ?? 0, (r) => r.candidate.id);
      }
    } else {
      const busy = await weeklyCounts(ids, weekAgo);
      ranked = ranked.filter((r) => (busy.get(r.candidate.id) ?? 0) < WEEKLY_FREE_SUGGESTIONS);
    }
  }
  // Two people topped up at once could each pick the other: a shared row (A,B) and (B,A) would be two
  // cards for the same pair. Reserve the pair in this process (PM2 fork = one process) and re-check the
  // database for a row in either direction just before creating.
  const pairKey = (id: string) => [userId, id].sort().join("|");
  let free = ranked.filter((r) => !pairsInFlight.has(pairKey(r.candidate.id)));
  if (mutual && flags.todayFirst) {
    const since = Date.now() - TODAY_MS;
    // A full candidate would get the card hidden, so they never count as "today" (orderForSlots keeps them after free ones)
    const full = (id: string) => creditOnInterest && (busy.get(id) ?? 0) >= MAX_OPEN_SUGGESTIONS;
    free = todayFirstOrder(free, (r) => !full(r.candidate.id) && !!r.candidate.lastActiveAt && r.candidate.lastActiveAt.getTime() >= since);
  }
  let top = mutual && ageRangeApplies(flags, user.country)
    ? pickNewCards(
        free.filter((r) => ageRangesFit(user, r.candidate)),
        // The safety net eases only the member's own range: never a card for someone whose range the member breaks
        free.filter((r) => !ageRangesFit(user, r.candidate) && acceptsAge(r.candidate, user)),
        limit,
        // Open cards right now (limit = room left under MAX_OPEN_SUGGESTIONS); the per-request mode has no slots
        creditOnInterest ? MAX_OPEN_SUGGESTIONS - limit : 0,
      )
    : free.slice(0, limit);
  top.forEach((r) => pairsInFlight.add(pairKey(r.candidate.id)));
  const reserved = top.map((r) => pairKey(r.candidate.id));
  // Pairs met before through an old unanswered row userId → them: the new row goes them → userId
  let reverse = new Set<string>();
  // Cards closed by a member's change: the pair's own row comes back rather than a second card
  const returning = new Map<string, PastRow>();
  const isFull = (id: string) => creditOnInterest && (busy.get(id) ?? 0) >= MAX_OPEN_SUGGESTIONS;
  try {
    if (top.length > 0) {
      const ids = top.map((r) => r.candidate.id);
      const taken = await db.suggestion.findMany({
        where: { OR: [{ recipientId: userId, candidateId: { in: ids } }, { candidateId: userId, recipientId: { in: ids } }] },
        select: pastSelect,
      });
      if (mutual) {
        for (const t of taken) if (t.closedByChange && isResuggestable(t)) returning.set(t.recipientId === userId ? t.candidateId : t.recipientId, t);
        const now = pairAvailability(userId, taken);
        reverse = new Set([...now].filter(([, a]) => a === "reverse").map(([id]) => id));
        // A reversed row would hide me, not them: a full partner is skipped in that rare case
        top = top.filter((r) => now.get(r.candidate.id) !== "no" && !(reverse.has(r.candidate.id) && isFull(r.candidate.id)));
      } else {
        const takenIds = new Set(taken.map((t) => (t.recipientId === userId ? t.candidateId : t.recipientId)));
        top = top.filter((r) => !takenIds.has(r.candidate.id));
      }
    }

    if (top.length === 0) {
      if (revealed > 0) {
        await notifyNewForMe(userId, revealed - reopened);
        return outcome(revealed);
      }
      lastEmptyRun.set(userId, Date.now());
      return outcome(0, "no_candidates");
    }
    lastEmptyRun.delete(userId);

    // Take the credits first (atomic), then create; unused credits are given back
    if (!perRequestCredits && !(await reserveCredits(userId, top.length))) return outcome(0);

    const given = await Promise.all(
      top.flatMap(({ candidate, score }) => {
        const row = returning.get(candidate.id);
        if (!row?.id) return [];
        return db.suggestion.updateMany({
          where: { id: row.id, status: "EXPIRED", closedByChange: true, recipientDecision: null, candidateDecision: null },
          data: {
            status: "PENDING",
            closedByChange: false,
            compatibilityScore: score,
            expiresAt: new Date(Date.now() + MUTUAL_SUGGESTION_MS),
            hiddenFromCandidate: row.recipientId === userId && isFull(candidate.id),
            createdAt: new Date(),
          },
        });
      }),
    );
    const fresh = top.filter(({ candidate }) => !returning.has(candidate.id));
    const inserted = fresh.length === 0 ? { count: 0 } : await db.suggestion.createMany({
      data: fresh.map(({ candidate, score }) => ({
        ...(reverse.has(candidate.id)
          ? { recipientId: candidate.id, candidateId: userId, compatibilityScore: calculateCompatibility(candidate, user) }
          : { recipientId: userId, candidateId: candidate.id, compatibilityScore: score, hiddenFromCandidate: isFull(candidate.id) }),
        source: "AI" as const,
        ...(mutual && { flow: "MUTUAL" as const, expiresAt: new Date(Date.now() + MUTUAL_SUGGESTION_MS) }),
      })),
      skipDuplicates: true,
    });
    const created = { count: inserted.count + given.reduce((sum, g) => sum + g.count, 0) };
    if (!perRequestCredits) {
      await refundCredits(userId, top.length - created.count);
      await recordCredit({ userId, delta: -created.count, reason: "SUGGESTION", note: "Automatic suggestions" });
    }
    // Top-ups run many times a day (after each decision, on expiry, on page open): one
    // "new suggestions" notice per person per day is enough, the rest wait in the list.
    // Cards shown again from hidden count as new for me.
    await notifyNewForMe(userId, created.count + revealed - reopened);
    if (created.count === 0) return outcome(revealed);

    if (mutual) {
      // The other people see the same suggestion
      const topIds = top.map((t) => t.candidate.id);
      const createdRows = await db.suggestion.findMany({
        where: {
          flow: "MUTUAL",
          createdAt: { gte: runStart },
          OR: [{ recipientId: userId, candidateId: { in: topIds } }, { candidateId: userId, recipientId: { in: topIds } }],
        },
        select: { recipientId: true, candidateId: true, hiddenFromCandidate: true },
      });
      // Hidden cards say nothing to the other person yet
      const created = createdRows
        .filter((r) => !r.hiddenFromCandidate)
        .map((r) => ({ candidateId: r.recipientId === userId ? r.candidateId : r.recipientId }));
      await notifyMany(created.map((c) => c.candidateId), {
        type: "SUGGESTION",
        title: "اقتراح توافق جديد",
        body: "وصلك اقتراح توافق جديد. يمكنك الاطلاع عليه الآن.",
        url: "/dashboard/suggestions",
        oncePerDay: NEW_SUGGESTIONS_DAILY,
      });
    }

    if (!perRequestCredits && user.matchCredits - created.count <= 0) await notifyCreditsExhausted(userId);

    return outcome(created.count + revealed);
  } finally {
    reserved.forEach((k) => pairsInFlight.delete(k));
  }
}

/** Suggestions per user (either side) since `since`, for the given users. */
export async function weeklyCounts(userIds: string[], since: Date): Promise<Map<string, number>> {
  const [asRecipient, asCandidate] = await Promise.all([
    db.suggestion.groupBy({
      by: ["recipientId"],
      where: { recipientId: { in: userIds }, createdAt: { gte: since } },
      _count: true,
    }),
    db.suggestion.groupBy({
      by: ["candidateId"],
      where: { candidateId: { in: userIds }, createdAt: { gte: since } },
      _count: true,
    }),
  ]);
  const counts = new Map<string, number>();
  for (const r of asRecipient) counts.set(r.recipientId, (counts.get(r.recipientId) ?? 0) + r._count);
  for (const r of asCandidate) counts.set(r.candidateId, (counts.get(r.candidateId) ?? 0) + r._count);
  return counts;
}
