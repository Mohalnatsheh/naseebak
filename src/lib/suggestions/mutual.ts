/**
 * Simultaneous suggestions (switch `new_suggestions_flow`): one Suggestion row is shown to both
 * people, each records "مهتم" or "لا" once, and a mutual match is created only when both say yes.
 * Nobody is told about the other's answer: no notification on a decline, and the feed hides rows
 * by the viewer's own decision and the expiry date only.
 *
 * Credit on interest (switch `credit_on_interest`): "مهتم" costs 1 credit, taken in the same
 * transaction that records the decision, and carries the chat/family preference; "لا" is free.
 * At 0 credits "مهتم" is refused (NO_CREDITS) until a recharge; "لا" stays free and the profile stays visible.
 * Refund: when the suggestion closes and the other side NEVER answered, the "مهتم" credit comes back
 * (`refundUnansweredInterests`). A "لا" closes the row as REJECTED at once (owner decision 2026-10-18):
 * the other side's card disappears as if it expired (no notice, no way to pay for it), the slot frees,
 * and a card hidden from a full candidate is never revealed. A "لا" is never refunded; the owner
 * accepted that this lets people infer a "لا" (no refund) from silence (refund). Whoever blocks the person they
 * are waiting for ended the card themselves, so their credit stays spent (owner decision 2026-11-06).
 */
import type { IntroPreference, Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { interestChargeNote, NO_REFUND_NOTE, notifyInterestCreditsExhausted, recordCredit, refundableChargeWhere, reserveCredits } from "@/lib/credits";
import { notify } from "@/lib/notify";
import { IntroError, noCreditsError } from "@/lib/intro/errors";
import { createMutualMatch, type MatchOpened } from "@/lib/intro/match";
import { isUnavailable } from "@/lib/matches/state";
import { getCycleFlags } from "@/lib/settings";
import { activeWhere } from "@/lib/activity";
import { startOfAmmanDay } from "@/lib/amman-day";
import { replyNoticeLine } from "@/lib/payments/topup-prompt";

/** A MUTUAL suggestion stays open this long; after that "waiting" ends without a word. */
export const MUTUAL_SUGGESTION_DAYS = 7;
export const MUTUAL_SUGGESTION_MS = MUTUAL_SUGGESTION_DAYS * 24 * 60 * 60 * 1000;

const notFound = () => new IntroError("NOT_FOUND", "الاقتراح غير موجود");

/** The other person can still take part (not deactivated or suspended) */
const activePerson: Prisma.UserWhereInput = { isDeactivated: false, status: { not: "SUSPENDED" } };

/**
 * MUTUAL rows where `userId` still has to decide (either side, not expired). Rows with a partner who
 * deactivated or was suspended are left out: the feed hides them, so they must not fill a slot.
 */
export function openMutualWhere(userId: string, now = new Date()): Prisma.SuggestionWhereInput {
  return {
    flow: "MUTUAL",
    status: "PENDING",
    expiresAt: { gt: now },
    OR: [
      { recipientId: userId, recipientDecision: null, candidate: activePerson },
      // Made while I was full: not mine to see until the other says «مهتم» or I free a slot
      { candidateId: userId, candidateDecision: null, recipient: activePerson, hiddenFromCandidate: false },
    ],
  };
}

/**
 * A card stops holding my slot once it is this old and the other person hasn't been on the site
 * for this long: someone who went quiet must not keep an active person waiting for 7 days.
 * The card stays visible (openMutualWhere) until it expires, so a late «مهتم» still works.
 */
export const SLOT_IDLE_DAYS = 2;

/**
 * The open rows that count toward `userId`'s MAX_OPEN_SUGGESTIONS: openMutualWhere minus cards
 * older than SLOT_IDLE_DAYS whose other person hasn't been seen for SLOT_IDLE_DAYS. A hidden card fills
 * the recipient's slot (they see it and it waits on them), never the candidate's: leaving it out let
 * each top-up add 5 more (production 2026-11-06: 19,044 of 22,338 open cards were hidden). Only
 * «جديدة» counts: a card where the other already said «مهتم» sits in «مهتمون بك» and takes no slot.
 */
export function slotMutualWhere(userId: string, now = new Date()): Prisma.SuggestionWhereInput {
  const fresh = new Date(now.getTime() - SLOT_IDLE_DAYS * 24 * 60 * 60 * 1000);
  const partnerHere = activeWhere(SLOT_IDLE_DAYS, now);
  return {
    flow: "MUTUAL",
    status: "PENDING",
    expiresAt: { gt: now },
    OR: [
      { recipientId: userId, recipientDecision: null, candidateDecision: null, candidate: activePerson, OR: [{ createdAt: { gte: fresh } }, { candidate: partnerHere }] },
      { candidateId: userId, candidateDecision: null, recipientDecision: null, recipient: activePerson, hiddenFromCandidate: false, OR: [{ createdAt: { gte: fresh } }, { recipient: partnerHere }] },
    ],
  };
}

/** Shown to the candidate now, with at least a full window ahead (a late reveal must not be a short one). */
function revealData(expiresAt: Date | null, now: Date) {
  const full = new Date(now.getTime() + MUTUAL_SUGGESTION_MS);
  // A reminder sent while hidden reached only the recipient: the revealed card gets its own
  return { hiddenFromCandidate: false, expiresAt: expiresAt && expiresAt > full ? expiresAt : full, reminderSentAt: null };
}

/**
 * `userId` has room again: show up to `room` of the cards made for others while they were full, best
 * match first. Returns how many were revealed (each gets a full 7-day window from now).
 */
export async function revealHiddenFor(
  userId: string,
  room: number,
  now = new Date(),
  /** The member's country: only same-country cards are revealed (until a `cross_country_matching` setting exists) */
  country?: string,
): Promise<number> {
  if (room <= 0) return 0;
  const hidden = await db.suggestion.findMany({
    where: {
      flow: "MUTUAL", status: "PENDING", expiresAt: { gt: now }, candidateId: userId, hiddenFromCandidate: true,
      candidateDecision: null, recipient: country ? { ...activePerson, country } : activePerson,
      // A card the recipient refused is never shown (a «لا» closes it; this also covers older rows)
      OR: [{ recipientDecision: null }, { recipientDecision: "INTERESTED" }],
    },
    select: { id: true, expiresAt: true },
    orderBy: [{ compatibilityScore: "desc" }, { createdAt: "asc" }],
    take: room,
  });
  let revealed = 0;
  for (const h of hidden) {
    const { count } = await db.suggestion.updateMany({
      where: { id: h.id, hiddenFromCandidate: true, status: "PENDING", OR: [{ recipientDecision: null }, { recipientDecision: "INTERESTED" }] },
      data: revealData(h.expiresAt, now),
    });
    revealed += count;
  }
  return revealed;
}

/**
 * A block closes the open shared suggestions between the two right away (they're hidden from both
 * anyway), so the slots free up. The blocker's own unanswered «مهتم» is not refunded: the stamp keeps
 * the refund off the row, even after an unblock. A card whose 7 days already ran out earned its refund
 * first, and an unanswered «مهتم» of the blocked person is refunded like any other closing — but by the
 * morning job (06:00, `refundUnansweredInterests` with its 7-day look-back), together with the day's
 * natural expiries, never seconds after the block: a refund notice right after a tap would tell them
 * they were blocked (QA WC-14). User-scoped sweeps (anyone's visit, profile change, admin close) skip a
 * pair with a block between them, so only the morning job refunds it.
 */
export async function closeSuggestionsBetween(blockerId: string, blockedId: string): Promise<void> {
  const now = new Date();
  await db.suggestion.updateMany({
    where: {
      flow: "MUTUAL",
      status: "PENDING",
      expiresAt: { gt: now },
      OR: [
        { recipientId: blockerId, candidateId: blockedId, recipientDecision: "INTERESTED", candidateDecision: null },
        { recipientId: blockedId, candidateId: blockerId, candidateDecision: "INTERESTED", recipientDecision: null },
      ],
    },
    data: { status: "EXPIRED", expiresAt: now, interestRefundedAt: now },
  });
  await db.suggestion.updateMany({
    where: {
      flow: "MUTUAL",
      status: "PENDING",
      OR: [
        { recipientId: blockerId, candidateId: blockedId },
        { recipientId: blockedId, candidateId: blockerId },
      ],
    },
    data: { status: "EXPIRED", expiresAt: now },
  });
}

/**
 * The «مهتم» credit came back. Neutral wording: it is sent for every early close (expiry, being
 * blocked, dealbreaker, profile change, engagement, a match lost at the last moment), never says why.
 */
async function sendRefundNotice(userId: string, gender: string | null | undefined, suggestionId: string): Promise<void> {
  try {
    await notify({
      userId,
      type: "PAYMENT",
      title: "أعدنا لك رصيداً",
      body:
        gender === "FEMALE"
          ? "أُغلق اقتراح أبديتِ اهتمامكِ به قبل أن يكتمل التوافق، فأعدنا لكِ الرصيد."
          : "أُغلق اقتراح أبديت اهتمامك به قبل أن يكتمل التوافق، فأعدنا لك الرصيد.",
      url: "/dashboard/suggestions",
      metadata: { suggestionId },
    });
  } catch (e) {
    console.error("[suggestions] refund notice:", e);
  }
}

/**
 * The daily job only looks this far back (its first run must not dig up old rows); a person's own
 * visit closes their rows and checks them with no limit, however late they come back.
 */
const REFUND_LOOKBACK_MS = MUTUAL_SUGGESTION_MS;

/**
 * Give the "مهتم" credit back on suggestions that closed with the other side never answering.
 * Only a real charge is refunded (INTEREST ledger row for that suggestion); the claim on
 * `interestRefundedAt` and the credit run in one transaction, so it happens once even when the
 * lazy path and the daily job meet. `userId` limits it to that person's suggestions (either side).
 */
export async function refundUnansweredInterests(opts: { userId?: string; now?: Date } = {}): Promise<{ refunded: number }> {
  const now = opts.now ?? new Date();
  const rows = await db.suggestion.findMany({
    where: {
      flow: "MUTUAL",
      status: "EXPIRED",
      interestRefundedAt: null,
      expiresAt: opts.userId ? { lte: now } : { lte: now, gt: new Date(now.getTime() - REFUND_LOOKBACK_MS) },
      AND: [
        {
          OR: [
            { recipientDecision: "INTERESTED", candidateDecision: null },
            { candidateDecision: "INTERESTED", recipientDecision: null },
          ],
        },
        ...(opts.userId ? [{ OR: [{ recipientId: opts.userId }, { candidateId: opts.userId }] }] : []),
      ],
    },
    select: {
      id: true, recipientId: true, candidateId: true, recipientDecision: true,
      recipient: { select: { gender: true } }, candidate: { select: { gender: true } },
    },
    take: 500,
  });

  // A visit, a profile change or an admin close (user-scoped) never refunds a card a block closed: that
  // refund and its notice always wait for the morning job (no userId), so they can't follow a block within
  // seconds (QA WC-14). Two people with a block between them have no other open card to refund.
  let blockedPairs = new Set<string>();
  if (opts.userId && rows.length > 0) {
    const others = [...new Set(rows.map((r) => (r.recipientId === opts.userId ? r.candidateId : r.recipientId)))];
    const blocks = await db.block.findMany({
      where: {
        OR: [
          { blockerId: opts.userId, blockedId: { in: others } },
          { blockerId: { in: others }, blockedId: opts.userId },
        ],
      },
      select: { blockerId: true, blockedId: true },
    });
    blockedPairs = new Set(blocks.map((b) => (b.blockerId === opts.userId ? b.blockedId : b.blockerId)));
  }

  let refunded = 0;
  for (const row of rows) {
    if (blockedPairs.has(row.recipientId === opts.userId ? row.candidateId : row.recipientId)) continue;
    const recipientWaited = row.recipientDecision === "INTERESTED";
    const userId = recipientWaited ? row.recipientId : row.candidateId;
    const gender = (recipientWaited ? row.recipient : row.candidate).gender;
    try {
      const charged = await db.creditLedger.findFirst({
        where: { userId, reason: "INTEREST", refId: row.id },
        select: { id: true, note: true },
      });
      if (!charged) continue;
      // Charged while refunds were off (`interest_refund_enabled`): never refunded. Stamp it so the
      // sweeps stop picking it up (the daily job reads 500 rows at a time)
      if (charged.note === NO_REFUND_NOTE) {
        await db.suggestion.updateMany({ where: { id: row.id, interestRefundedAt: null }, data: { interestRefundedAt: now } });
        continue;
      }
      const done = await db.$transaction(async (tx) => {
        const claim = await tx.suggestion.updateMany({
          where: { id: row.id, interestRefundedAt: null },
          data: { interestRefundedAt: now },
        });
        if (claim.count !== 1) return false;
        await tx.user.update({ where: { id: userId }, data: { matchCredits: { increment: 1 } } });
        await recordCredit({ userId, delta: 1, reason: "REFUND", refId: row.id }, tx);
        return true;
      });
      if (!done) continue;
      refunded++;
      await sendRefundNotice(userId, gender, row.id);
    } catch (error) {
      console.error("[suggestions] refund failed:", row.id, error);
    }
  }
  return { refunded };
}

/** Lazily close MUTUAL rows of this user whose time ran out. */
export async function expireMutualSuggestions(userId: string): Promise<void> {
  const startedAt = new Date();
  // Rows from before «لا» closed the card at once: one side declined, still PENDING → closed the same way
  await db.suggestion.updateMany({
    where: {
      flow: "MUTUAL",
      status: "PENDING",
      OR: [{ recipientId: userId }, { candidateId: userId }],
      AND: [{ OR: [{ recipientDecision: "DECLINED" }, { candidateDecision: "DECLINED" }] }],
    },
    data: { status: "REJECTED" },
  });
  const { count } = await db.suggestion.updateMany({
    where: {
      flow: "MUTUAL",
      status: "PENDING",
      expiresAt: { lte: startedAt },
      OR: [{ recipientId: userId }, { candidateId: userId }],
    },
    data: { status: "EXPIRED" },
  });
  if (count === 0) return;
  // Unanswered "مهتم" on the rows that just closed: credit back (only real charges)
  await refundUnansweredInterests({ userId, now: startedAt }).catch((e) => console.error("[suggestions] refunds:", e));
  // Credit-on-interest: expiry frees slots, so both sides of the expired rows get topped up
  if (!(await getCycleFlags()).creditOnInterest) return;
  const rows = await db.suggestion.findMany({
    where: {
      flow: "MUTUAL",
      status: "EXPIRED",
      updatedAt: { gte: startedAt },
      OR: [{ recipientId: userId }, { candidateId: userId }],
    },
    select: { recipientId: true, candidateId: true },
  });
  const people = [...new Set([userId, ...rows.flatMap((r) => [r.recipientId, r.candidateId])])];
  // Fire-and-forget; lazy import avoids the auto-suggest <-> mutual cycle
  void import("@/lib/matching/auto-suggest")
    .then(({ autoSuggestForUser }) =>
      Promise.all(people.map((id) => autoSuggestForUser(id).catch((e) => console.error("[suggestions] expiry top-up:", id, e))))
    )
    .catch((e) => console.error("[suggestions] expiry top-up:", e));
}

/**
 * Credit on interest going live: older-style (LEGACY) suggestions still waiting for a decision are
 * closed, so everyone is on the shared flow only. Their received interests (Like rows) have no
 * status: the feed hides them and /api/interests/[id]/accept refuses them while the flag is on.
 */
export async function closeLegacyInFlight(): Promise<{ closed: number }> {
  const { count } = await db.suggestion.updateMany({
    where: { flow: "LEGACY", status: "PENDING" },
    data: { status: "EXPIRED" },
  });
  return { closed: count };
}

/** Fire-and-forget top-up after a decision freed slots; lazy import avoids the auto-suggest <-> mutual cycle. */
function topUpAfterDecision(userIds: string[]): void {
  void import("@/lib/matching/auto-suggest")
    .then(({ autoSuggestForUser }) =>
      Promise.all(userIds.map((id) => autoSuggestForUser(id).catch((e) => console.error("[suggestions] decision top-up:", id, e))))
    )
    .catch((e) => console.error("[suggestions] decision top-up:", userIds, e));
}

/** Credit on interest: the chosen introduction must be possible before "مهتم" is charged. */
async function checkIntroPreference(
  userId: string,
  pref: IntroPreference | undefined,
  chatEnabled: boolean,
  guardianConsent: boolean | undefined
): Promise<{ needsConsent: boolean }> {
  if (pref !== "CHAT" && pref !== "FAMILY") throw new IntroError("PREFERENCE_REQUIRED");
  if (pref === "CHAT") {
    if (!chatEnabled) throw new IntroError("DISABLED");
    return { needsConsent: false };
  }
  const guardian = await db.parentInfo.findUnique({ where: { userId }, select: { shareConsentAt: true } });
  if (!guardian) throw new IntroError("GUARDIAN_REQUIRED");
  if (guardian.shareConsentAt) return { needsConsent: false };
  if (guardianConsent !== true) throw new IntroError("CONSENT_REQUIRED");
  return { needsConsent: true };
}

/** Give a «مهتم» charge back on a match lost at the last moment (the row's interestRefundedAt is already set). */
async function refundLostMatch(userId: string, suggestionId: string): Promise<boolean> {
  // A charge made while refunds were off (`interest_refund_enabled`) is never refunded, here either
  const charged = await db.creditLedger.findFirst({
    where: { userId, reason: "INTEREST", refId: suggestionId, ...refundableChargeWhere },
    select: { id: true },
  });
  if (!charged) return false;
  // A second-chance card keeps the first «مهتم»'s refund: never give the same charge back twice
  const refunded = await db.creditLedger.findFirst({ where: { userId, reason: "REFUND", refId: suggestionId }, select: { id: true } });
  if (refunded) return false;
  try {
    await db.$transaction(async (tx) => {
      await tx.user.update({ where: { id: userId }, data: { matchCredits: { increment: 1 } } });
      await recordCredit({ userId, delta: 1, reason: "REFUND", refId: suggestionId }, tx);
    });
  } catch (e) {
    console.error("[suggestions] refund after a lost match:", suggestionId, userId, e);
    return false;
  }
  const person = await db.user.findUnique({ where: { id: userId }, select: { gender: true } }).catch(() => null);
  await sendRefundNotice(userId, person?.gender, suggestionId);
  return true;
}

/**
 * The other simultaneous «مهتم» created the match: find its id for the link (it may still be
 * being created, so look a few times before falling back to the general matches page).
 */
async function findMatchId(a: string, b: string): Promise<string | undefined> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const m = await db.mutualMatch
      .findFirst({ where: { OR: [{ femaleId: a, maleId: b }, { femaleId: b, maleId: a }] }, select: { id: true } })
      .catch(() => null);
    if (m) return m.id;
    if (attempt < 2) await new Promise((r) => setTimeout(r, 300));
  }
  return undefined;
}

export const INTEREST_TITLE = "شخص أبدى اهتمامه بك";

/**
 * Someone said «مهتم» on a card the other person hasn't answered (owner decision 2026-10-19: interest
 * is shown openly, in the «مهتمون بك» tab): tell them, at most once per Amman day. Never sent for a
 * «لا». Push + SMS fallback (event "interest") through notify().
 */
export async function notifyInterestShown(userId: string, suggestionId: string, now: Date): Promise<void> {
  const already = await db.notification.findFirst({
    where: { userId, type: "SUGGESTION", title: INTEREST_TITLE, createdAt: { gte: startOfAmmanDay(now) } },
    select: { id: true },
  });
  if (already) return;
  const person = await db.user.findUnique({ where: { id: userId }, select: { gender: true, matchCredits: true, country: true, phone: true } });
  const female = person?.gender === "FEMALE";
  // Free reply on: "the reply is free"; else at 0 credits the smallest package (lib/payments/topup-prompt)
  const topUp = person ? ((await replyNoticeLine(person).catch(() => null)) ?? "") : "";
  await notify({
    userId,
    type: "SUGGESTION",
    title: INTEREST_TITLE,
    body:
      (female
        ? "وصلكِ اقتراح توافق من شخص مهتم بكِ. اطّلعي عليه وقرّري قبل أن تنتهي مدته."
        : "وصلك اقتراح توافق من شخص مهتم بك. اطّلع عليه وقرّر قبل أن تنتهي مدته.") + topUp,
    url: "/dashboard/suggestions?tab=interested",
    metadata: { suggestionId },
    sms: "interest",
  });
}

/** My claim on the row was lost to a concurrent request (the other tap of a double tap, usually) */
class LostClaim extends Error {}

/**
 * The same answer sent twice (a double tap, a retry after a lost response): the first one stands, the
 * second gets the card's current state instead of «الاقتراح غير موجود» (QA WC-17). null = not a repeat
 * of my own answer (the caller refuses it as before).
 */
async function repeatedAnswer(
  row: { id: string; flow: string; status: string; recipientId: string; candidateId: string; recipientDecision: string | null; candidateDecision: string | null },
  userId: string,
  interested: boolean,
  creditOnInterest: boolean,
): Promise<{ match: boolean; matchId?: string; creditsLeft?: number; repeated: true } | null> {
  if (row.flow !== "MUTUAL") return null;
  const side = row.recipientId === userId ? "recipient" : row.candidateId === userId ? "candidate" : null;
  if (!side) return null;
  const mine = side === "recipient" ? row.recipientDecision : row.candidateDecision;
  if (mine !== (interested ? "INTERESTED" : "DECLINED")) return null;
  let creditsLeft: number | undefined;
  if (creditOnInterest && interested) {
    const me = await db.user.findUnique({ where: { id: userId }, select: { matchCredits: true } });
    creditsLeft = me?.matchCredits ?? 0;
  }
  const extra = creditsLeft === undefined ? {} : { creditsLeft };
  if (interested && row.status === "ACCEPTED") {
    const matchId = await findMatchId(userId, side === "recipient" ? row.candidateId : row.recipientId);
    return { match: true, ...(matchId && { matchId }), ...extra, repeated: true };
  }
  return { match: false, ...extra, repeated: true };
}

export async function decideSuggestion(args: {
  suggestionId: string;
  userId: string;
  interested: boolean;
  introPreference?: IntroPreference;
  guardianConsent?: boolean;
}): Promise<{ match: boolean; matchId?: string; creditsLeft?: number; repeated?: true } & Omit<Partial<MatchOpened>, "matchId">> {
  const { suggestionId, userId, interested } = args;
  const now = new Date();
  const flags = await getCycleFlags();

  const s = await db.suggestion.findUnique({ where: { id: suggestionId } });
  // My own answer again: nothing new happens, the current state comes back
  const repeat = s ? await repeatedAnswer(s, userId, interested, !!flags.creditOnInterest) : null;
  if (repeat) return repeat;
  if (!s || s.flow !== "MUTUAL" || s.status !== "PENDING") throw notFound();
  if (!s.expiresAt || s.expiresAt <= now) throw notFound();
  const side = s.recipientId === userId ? "recipient" : s.candidateId === userId ? "candidate" : null;
  if (!side) throw notFound();
  if ((side === "recipient" ? s.recipientDecision : s.candidateDecision) !== null) throw notFound();
  if (side === "candidate" && s.hiddenFromCandidate) throw notFound();
  // A row from before «لا» closed the card at once: the other side already declined, so it is gone
  if ((side === "recipient" ? s.candidateDecision : s.recipientDecision) === "DECLINED") {
    await db.suggestion.updateMany({ where: { id: s.id, status: "PENDING" }, data: { status: "REJECTED" } });
    throw notFound();
  }

  const otherId = side === "recipient" ? s.candidateId : s.recipientId;
  const blocked = await db.block.findFirst({
    where: {
      OR: [
        { blockerId: userId, blockedId: otherId },
        { blockerId: otherId, blockedId: userId },
      ],
    },
    select: { id: true },
  });
  if (blocked) throw notFound();

  // Deactivated or suspended since: the suggestion is gone (it is hidden from the feed too)
  const other = await db.user.findUnique({ where: { id: otherId }, select: { isDeactivated: true, status: true } });
  if (isUnavailable(other)) throw notFound();

  // Under credit on interest every «مهتم» picks chat/family (and guardian consent). It costs 1 credit,
  // except a reply to someone who already said «مهتم» while `free_interest_reply` is on
  const introChoice = flags.creditOnInterest && interested;
  const otherDecision = side === "recipient" ? s.candidateDecision : s.recipientDecision;
  const freeReply = introChoice && !!flags.freeInterestReply && otherDecision === "INTERESTED";
  const charge = introChoice && !freeReply;
  // Switch `interest_refund_enabled` off: this charge is tagged and never refunded (read before the transaction)
  const chargeNote = charge ? await interestChargeNote() : undefined;
  const preference = introChoice ? args.introPreference : undefined;
  // The phone only words NO_CREDITS: a test account (store review) gets no «اشحن» (`noCreditsError`)
  let myPhone: string | null | undefined;
  if (charge) {
    // At 0 only "مهتم" waits for a recharge ("لا" is free); checked before any consent is stored
    const me = await db.user.findUnique({ where: { id: userId }, select: { matchCredits: true, phone: true } });
    myPhone = me?.phone;
    if ((me?.matchCredits ?? 0) < 1) throw noCreditsError(myPhone);
  }
  // Validated now, stored only inside the transaction that records and charges the «مهتم» (below)
  const { needsConsent } = introChoice
    ? await checkIntroPreference(userId, preference, flags.chat, args.guardianConsent)
    : { needsConsent: false };

  // Record my decision once (a concurrent second tap loses here). A «لا» closes the row at once:
  // the other side's card disappears as if it expired and can no longer be paid for.
  const decision = interested ? "INTERESTED" : "DECLINED";
  const close = interested ? {} : { status: "REJECTED" as const };
  const claim = (client: Pick<typeof db, "suggestion">) =>
    client.suggestion.updateMany({
      where:
        side === "recipient"
          ? { id: s.id, flow: "MUTUAL", status: "PENDING", expiresAt: { gt: now }, recipientDecision: null, ...(freeReply && { candidateDecision: "INTERESTED" as const }) }
          : { id: s.id, flow: "MUTUAL", status: "PENDING", expiresAt: { gt: now }, candidateDecision: null, ...(freeReply && { recipientDecision: "INTERESTED" as const }) },
      data:
        side === "recipient"
          ? { recipientDecision: decision, recipientDecidedAt: now, ...close, ...(preference && { recipientIntroPreference: preference }) }
          : { candidateDecision: decision, candidateDecidedAt: now, ...close, ...(preference && { candidateIntroPreference: preference }) },
    });

  let creditsLeft: number | undefined;
  try {
    if (charge) {
      // Claim + charge + consent together: a lost claim charges nothing and stores no consent, a failed
      // reserve rolls the claim back. The balance is read inside the transaction (row locked by the
      // decrement), so of two concurrent charges only the one that really reached 0 sends the exhausted notice
      creditsLeft = await db.$transaction(async (tx) => {
        const recorded = await claim(tx);
        if (recorded.count === 0) throw new LostClaim();
        if (!(await reserveCredits(userId, 1, tx))) throw noCreditsError(myPhone);
        await recordCredit({ userId, delta: -1, reason: "INTEREST", refId: s.id, ...(chargeNote && { note: chargeNote }) }, tx);
        if (needsConsent) {
          await tx.parentInfo.updateMany({ where: { userId, shareConsentAt: null }, data: { shareConsentAt: now } });
        }
        const left = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { matchCredits: true } });
        return left.matchCredits;
      });
      if (creditsLeft <= 0) {
        await notifyInterestCreditsExhausted(userId).catch((e) => console.error("[suggestions] exhausted notice:", e));
      }
    } else if (freeReply) {
      // Free reply: claim (only while the other «مهتم» is still there) + consent together, no charge.
      // The unchanged balance goes back so clients never take a credit off on their own
      creditsLeft = await db.$transaction(async (tx) => {
        const recorded = await claim(tx);
        if (recorded.count === 0) throw new LostClaim();
        if (needsConsent) {
          await tx.parentInfo.updateMany({ where: { userId, shareConsentAt: null }, data: { shareConsentAt: now } });
        }
        const left = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { matchCredits: true } });
        return left.matchCredits;
      });
    } else {
      const recorded = await claim(db);
      if (recorded.count === 0) throw new LostClaim();
    }
  } catch (error) {
    if (!(error instanceof LostClaim)) throw error;
    // Lost to a concurrent request: my own same answer won (a double tap) → its state; anything else → gone
    const latest = await db.suggestion.findUnique({ where: { id: s.id } });
    const repeated = latest ? await repeatedAnswer(latest, userId, interested, !!flags.creditOnInterest) : null;
    if (repeated) return repeated;
    throw notFound();
  }
  // Made while the other was full: their card appears now, whatever their «جديدة» holds, with a full window
  if (interested && side === "recipient" && s.hiddenFromCandidate) {
    const { count } = await db.suggestion.updateMany({
      where: { id: s.id, hiddenFromCandidate: true, status: "PENDING" },
      data: revealData(s.expiresAt, now),
    });
    if (count === 1) {
      await notifyInterestShown(s.candidateId, s.id, now).catch((e) => console.error("[suggestions] reveal notice:", s.id, e));
    }
  }
  if (flags.creditOnInterest) {
    // My «لا» freed the other side's slot too (a card still hidden from them held none)
    const otherFreed = !interested && !(side === "recipient" && s.hiddenFromCandidate);
    topUpAfterDecision(otherFreed ? [userId, otherId] : [userId]);
  }
  const extra = creditsLeft === undefined ? {} : { creditsLeft };
  if (!interested) return { match: false, ...extra };

  // Re-read: the other side may have decided at the same moment
  const after = await db.suggestion.findUnique({ where: { id: s.id } });
  if (!after) return { match: false, ...extra };

  if (after.recipientDecision === "INTERESTED" && after.candidateDecision === "INTERESTED") {
    // Only one of two simultaneous callers closes the row and creates the match
    const closed = await db.suggestion.updateMany({
      where: { id: s.id, status: "PENDING" },
      data: { status: "ACCEPTED" },
    });
    if (closed.count === 0) {
      // The other caller is creating the match: link to it when it is there
      const matchId = await findMatchId(userId, otherId);
      return { match: true, ...(matchId && { matchId }), ...extra };
    }
    // Re-check at the last moment: never create a match with someone who just left
    const partner = await db.user.findUnique({ where: { id: otherId }, select: { isDeactivated: true, status: true } });
    if (isUnavailable(partner)) {
      // Both said «مهتم» but the partner left a moment ago: no match, so give both charges back
      await db.suggestion.updateMany({ where: { id: s.id }, data: { status: "EXPIRED", interestRefundedAt: new Date() } });
      let refundedMe = false;
      for (const id of [userId, otherId]) {
        const done = await refundLostMatch(id, s.id);
        if (id === userId) refundedMe = done;
      }
      const back = extra.creditsLeft !== undefined && refundedMe ? { creditsLeft: extra.creditsLeft + 1 } : {};
      return { match: false, ...extra, ...back };
    }
    const me = await db.user.findUnique({ where: { id: userId }, select: { gender: true } });
    const femaleId = me?.gender === "FEMALE" ? userId : otherId;
    const maleId = femaleId === userId ? otherId : userId;
    // The row is already ACCEPTED and both "مهتم" were charged. On a failure here we do NOT
    // reopen the row: both decisions and charges are valid, and reopening would let the pair be
    // charged again. The decision is saved, so the member sees success (link to the matches page);
    // the daily job (healMissingMatches) creates the match on its next run.
    try {
      const opened = await createMutualMatch({ femaleId, maleId, suggestionId: s.id });
      return { match: true, ...opened, ...extra };
    } catch (e) {
      console.error("[suggestions] createMutualMatch failed after ACCEPTED", { suggestionId: s.id, femaleId, maleId }, e);
      return { match: true, ...extra };
    }
  }

  // Older rows only: the other side declined before «لا» closed rows at once
  if (after.recipientDecision !== null && after.candidateDecision !== null) {
    await db.suggestion.updateMany({ where: { id: s.id, status: "PENDING" }, data: { status: "REJECTED" } });
    return { match: false, ...extra };
  }
  // The other side hasn't answered yet: tell them someone is interested (a card just revealed from
  // hidden was told above; a card still hidden from them can't be answered, so nothing yet)
  const otherUndecided = (side === "recipient" ? after.candidateDecision : after.recipientDecision) === null;
  if (after.status === "PENDING" && otherUndecided && !(side === "recipient" && s.hiddenFromCandidate)) {
    await notifyInterestShown(otherId, s.id, now).catch((e) => console.error("[suggestions] interest notice:", s.id, e));
  }
  return { match: false, ...extra };
}
