import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/analytics/analytics.dart';
import '../../core/auth/auth_controller.dart';
import '../../core/network/api_exception.dart';
import '../../core/theme/app_theme.dart';
import '../../shared/widgets/common.dart';
import '../chat/chat_models.dart' show chatListProvider;
import '../home/counts.dart';
import '../notifications/notifications_screen.dart' show openAppRoute;
import '../onboarding/first_visit.dart' show deckLine;
import '../profile/profile_repository.dart' show viewerReligionProvider;
import 'candidate_profile_screen.dart';
import 'interest_sheet.dart';
import 'recharge_sheet.dart';
import 'suggestion_card.dart';
import 'suggestion_models.dart';
import 'suggestions_repository.dart';

/// A mutual match made from a deck: the banner's name and where its button leads
typedef DeckMatch = ({String name, String? conversationId, String? matchId});

/// One shared card at a time with «لا» / «مهتم» (the existing «مهتم» sheet, the server's `/decide`), used by «ابدأ نصيبك»
/// and the home «مهتمون بك» deck (the website's decision-deck.tsx). The parent owns the list: [onDone] drops the card
/// answered (or closed meanwhile), [onCredits] keeps its balance in step with the server's `creditsLeft`.
/// [builder] places the two parts: the card (line, card, why) and the answers (full-screen pages pin them at the bottom).
class DecisionDeck extends ConsumerStatefulWidget {
  const DecisionDeck({
    super.key,
    required this.item,
    required this.counts,
    required this.balance,
    required this.onCredits,
    required this.onDone,
    required this.builder,
    this.onAnswered,
    this.keyPrefix = 'deck',
  });

  final FeedItem item;
  final Counts counts;
  final int balance;
  final ValueChanged<int> onCredits;
  final ValueChanged<FeedItem> onDone;

  /// After a saved answer; [match] when a «مهتم» made a mutual match
  final void Function(bool interested, DeckMatch? match)? onAnswered;
  final Widget Function(BuildContext context, Widget card, Widget answers) builder;

  /// Keys: `<prefix>-line`, `<prefix>-why`, `<prefix>-no`, `<prefix>-yes`
  final String keyPrefix;

  @override
  ConsumerState<DecisionDeck> createState() => _DecisionDeckState();
}

class _DecisionDeckState extends ConsumerState<DecisionDeck> {
  static const _failed = 'تعذّر حفظ قرارك، يمكنك المحاولة مرة أخرى';
  bool _acting = false;

  bool get _female => ref.read(authControllerProvider).me?.isFemale ?? false;

  bool get _free => widget.counts.flags.freeInterestReply && widget.item.likedYou;

  /// 0 credits on a paid «مهتم» (website outOfCredits)
  bool get _outOfCredits => widget.counts.flags.creditOnInterest && widget.balance <= 0 && !_free;

  /// interest_paywall for a member who can buy: at 0 «مهتم» opens the «انتهى رصيدك» step instead of being greyed
  bool get _paywall => widget.counts.interestPaywall && ref.read(appPaymentsProvider);

  void _setCredits(int n) {
    widget.onCredits(n);
    ref.read(authControllerProvider.notifier).updateCredits(n);
  }

  /// The badges (notifications, «مهتمون بك») follow an answer, like the website's refreshUnread
  void _refreshBadges() => ref.invalidate(unreadNotificationsProvider);

  Future<void> _decline(FeedItem item) async {
    if (_acting) return;
    setState(() => _acting = true);
    var saved = false;
    try {
      await ref.read(suggestionsRepositoryProvider).answer(item, interested: false);
      saved = true;
      ref.read(analyticsProvider).suggestionDeclined();
    } catch (_) {
      if (mounted) showSnack(context, _failed);
    } finally {
      if (mounted) setState(() => _acting = false);
    }
    // Answered or gone either way: the next card
    widget.onDone(item);
    if (saved) widget.onAnswered?.call(false, null);
    if (mounted) _refreshBadges();
  }

  Future<void> _interested(FeedItem item) async {
    if (_acting) return;
    if (_outOfCredits) {
      if (_paywall) await _recharge();
      return;
    }
    final counts = widget.counts;
    final me = ref.read(authControllerProvider).me;
    final free = _free;
    final balance = widget.balance;
    final repo = ref.read(suggestionsRepositoryProvider);
    setState(() => _acting = true);
    try {
      final res = await InterestSheet.show(
        context,
        InterestSheet(
          firstName: item.candidate.firstName,
          chatAvailable: counts.flags.chat && (me?.country.chatEnabled ?? true),
          creditOnInterest: counts.flags.creditOnInterest,
          free: free,
          likedYou: item.likedYou,
          credits: balance,
          canRecharge: ref.read(rechargeShownProvider),
          closeOnNoCredits: _paywall,
          noRefund: counts.flags.noInterestRefund,
          closeOnCardClosed: true,
          guardianConsented: counts.guardianConsented ?? false,
          viewerFemale: me?.isFemale ?? false,
          onNoCredits: () {
            if (mounted) _setCredits(0);
          },
          onSubmit: (pref, consent) =>
              repo.answer(item, interested: true, introPreference: pref, guardianConsent: consent),
        ),
      );
      if (!mounted) return;
      if (res is DecisionResult) {
        _afterInterest(item, res, free: free, balance: balance);
      } else if (res is ApiException) {
        if (res.kind == ApiErrorKind.noCredits) {
          _setCredits(0);
          await _recharge();
        } else {
          // The card closed meanwhile: the next one
          widget.onDone(item);
        }
      }
    } finally {
      if (mounted) setState(() => _acting = false);
    }
  }

  Future<void> _recharge() async {
    final buy = await RechargeSheet.show(context, viewerFemale: _female);
    if (buy && mounted) unawaited(context.push('/credits'));
  }

  void _afterInterest(FeedItem item, DecisionResult res, {required bool free, required int balance}) {
    final analytics = ref.read(analyticsProvider);
    analytics.interestSent(introPreference: res.myPreference, likedYou: item.likedYou);
    if (res.match) analytics.matchCreated(res.intro ?? 'NONE');
    _setCredits(res.creditsLeft ?? (free ? balance : math.max(0, balance - 1)));
    // A guardian consent given in the sheet is in the counts from now on
    if (res.myPreference == 'FAMILY') ref.invalidate(countsProvider);
    final DeckMatch? match = res.match
        ? (name: item.candidate.firstName, conversationId: res.conversationId, matchId: res.matchId)
        : null;
    // A match opens a chat (CHAT+CHAT) or a family introduction: home's «المحادثات» shows it at once
    if (res.match) ref.invalidate(chatListProvider);
    widget.onDone(item);
    widget.onAnswered?.call(true, match);
    _refreshBadges();
  }

  /// The full profile over the page; its answers run the deck's own handlers
  Future<void> _openProfile(FeedItem item) async {
    if (_acting) return;
    final me = ref.read(authControllerProvider).me;
    final answer = await Navigator.of(context, rootNavigator: true).push<ProfileAnswer>(MaterialPageRoute(
      builder: (_) => CandidateProfileScreen(
        item: item,
        tab: FeedTab.newTab,
        candidateFemale: !(me?.isFemale ?? false),
        tribeLabel: me?.country.tribeWord ?? 'العائلة',
        answerNote: const SizedBox.shrink(),
        interestEnabled: !_outOfCredits || _paywall,
      ),
    ));
    if (!mounted || answer == null) return;
    switch (answer) {
      case ProfileAnswer.interested:
        await _interested(item);
      case ProfileAnswer.declined:
        await _decline(item);
    }
  }

  @override
  Widget build(BuildContext context) {
    final item = widget.item;
    final p = widget.keyPrefix;
    final me = ref.watch(authControllerProvider).me;
    final female = me?.isFemale ?? false;
    final viewerReligion = item.candidate.religion != null ? ref.watch(viewerReligionProvider) : null;
    final card = Column(
      key: Key('$p-card-${item.id}'),
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text(
          deckLine(item, viewerFemale: female),
          key: Key('$p-line'),
          textAlign: TextAlign.center,
          style: AppText.labelRegular.copyWith(color: AppColors.muted),
        ),
        const SizedBox(height: AppSpace.md),
        SuggestionCard(
          item: item,
          tab: FeedTab.newTab,
          candidateFemale: !female,
          tribeLabel: me?.country.tribeWord ?? 'العائلة',
          lebanon: me?.country.code == 'LB',
          viewerReligion: viewerReligion,
          showAnswers: false,
          showStatus: false,
          onOpen: () => _openProfile(item),
          onInterested: () => _interested(item),
          onDecline: () => _decline(item),
        ),
        if (item.reason.trim().isNotEmpty) ...[
          const SizedBox(height: AppSpace.md),
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              const Icon(Icons.auto_awesome_rounded, size: 18, color: AppColors.gold),
              const SizedBox(width: AppSpace.sm),
              Expanded(
                child: Text(item.reason, key: Key('$p-why'), style: AppText.labelRegular.copyWith(color: AppColors.goldText)),
              ),
            ],
          ),
        ],
      ],
    );
    // 0 credits on a paid card with no paywall: «مهتم» waits for a recharge, «لا» stays free (the suggestions tab's lock)
    final interestEnabled = !_acting && (!_outOfCredits || _paywall);
    final answers = Row(
      children: [
        Expanded(
          child: OutlinedButton(
            key: Key('$p-no'),
            style: OutlinedButton.styleFrom(foregroundColor: AppColors.ink, minimumSize: const Size(0, 52)),
            onPressed: _acting ? null : () => _decline(item),
            child: const Text('لا'),
          ),
        ),
        const SizedBox(width: AppSpace.md),
        Expanded(
          child: FilledButton.icon(
            key: Key('$p-yes'),
            style: FilledButton.styleFrom(minimumSize: const Size(0, 52)),
            onPressed: interestEnabled ? () => _interested(item) : null,
            icon: const Icon(Icons.favorite_rounded, size: 20),
            label: const Text('مهتم'),
          ),
        ),
      ],
    );
    return widget.builder(context, card, answers);
  }
}

/// Opens a deck match: the chat (CHAT+CHAT), else that match
void openDeckMatch(BuildContext context, DeckMatch m) {
  final route = m.conversationId != null
      ? '/chats/${m.conversationId}'
      : (m.matchId != null ? '/matches/${m.matchId}' : '/matches');
  openAppRoute(GoRouter.of(context), route);
}

/// «توافق متبادل مع …!»: the chat (CHAT+CHAT) or the match
class DeckMatchBanner extends StatelessWidget {
  const DeckMatchBanner({super.key, required this.match, required this.onOpen, this.keyPrefix = 'deck'});
  final DeckMatch match;
  final VoidCallback onOpen;
  final String keyPrefix;

  @override
  Widget build(BuildContext context) {
    final chat = match.conversationId != null;
    return Container(
      key: Key('$keyPrefix-match'),
      padding: const EdgeInsets.all(AppSpace.md),
      decoration: BoxDecoration(
        color: AppColors.successBg,
        borderRadius: BorderRadius.circular(AppRadius.card),
        border: Border.all(color: AppColors.success.withValues(alpha: 0.35)),
      ),
      // The button under the words: beside them, a narrow phone squeezed the text into a thin column
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Icon(chat ? Icons.chat_bubble_outline_rounded : Icons.family_restroom_rounded, color: AppColors.success),
              const SizedBox(width: AppSpace.md),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text('توافق متبادل مع ${match.name}!',
                        style: AppText.label.copyWith(color: AppColors.success, fontWeight: FontWeight.w800)),
                    Text(chat ? 'المحادثة مفتوحة الآن.' : 'تفاصيل التعارف في التوافقات.',
                        style: AppText.caption.copyWith(color: AppColors.success)),
                  ],
                ),
              ),
            ],
          ),
          const SizedBox(height: AppSpace.sm),
          Align(
            alignment: AlignmentDirectional.centerEnd,
            child: FilledButton(
              key: Key('$keyPrefix-match-open'),
              style: FilledButton.styleFrom(minimumSize: const Size(0, 44), padding: const EdgeInsets.symmetric(horizontal: 18)),
              onPressed: onOpen,
              child: Text(chat ? 'افتح المحادثة' : 'عرض'),
            ),
          ),
        ],
      ),
    );
  }
}
