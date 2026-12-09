import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../core/auth/auth_controller.dart';
import '../../../core/theme/app_theme.dart';
import '../../discovery/decision_deck.dart';
import '../../discovery/suggestion_models.dart';
import '../../notifications/notifications_screen.dart' show openAppRoute;
import '../../onboarding/first_visit.dart' show firstVisitOrder;
import '../counts.dart';
import '../gendered_copy.dart';
import 'home_block_header.dart';
import 'home_load_error_row.dart';

/// Home «مهتمون بك» as a deck (switch home_waiting_deck, the website's home-waiting-deck.tsx): the people who already
/// said «مهتم», one card at a time with «لا» / «مهتم» right on home (a «مهتم» back is a match at once, free while
/// free_interest_reply is on). Ordered like the website (`firstVisitOrder`: everyone here already said «مهتم», so
/// the server's order stays). The match banner stays after the last card. [items]: the
/// home's «مهتمون بك» list (`homeInterestedProvider`, feed tab `interested`).
class HomeWaitingDeck extends ConsumerStatefulWidget {
  const HomeWaitingDeck({
    super.key,
    required this.items,
    required this.counts,
    required this.female,
    required this.onRetry,
  });

  final AsyncValue<List<FeedItem>> items;
  final Counts counts;
  final bool female;
  final VoidCallback onRetry;

  @override
  ConsumerState<HomeWaitingDeck> createState() => _HomeWaitingDeckState();
}

class _HomeWaitingDeckState extends ConsumerState<HomeWaitingDeck> {
  /// Answered (or closed) here: hidden at once, before the list reloads without them
  final Set<String> _done = {};

  /// The balance after the last answer here (the server's `creditsLeft`); null = the session's
  int? _credits;
  DeckMatch? _matched;

  @override
  Widget build(BuildContext context) {
    final items = widget.items;
    final female = widget.female;
    if (items.hasError && !items.isLoading && !items.hasValue) {
      return Padding(
        padding: const EdgeInsets.only(bottom: AppSpace.xl),
        child: HomeLoadErrorRow(
          key: const Key('home-interested-error'),
          text: forViewer(female, 'تعذّر تحميل من اهتم بك.', 'تعذّر تحميل من اهتم بكِ.'),
          onRetry: widget.onRetry,
        ),
      );
    }
    final left = firstVisitOrder([
      for (final i in items.valueOrNull ?? const <FeedItem>[])
        if (i.kind == FeedKind.mutual && !_done.contains(i.id)) i,
    ]);
    final matched = _matched;
    if (left.isEmpty && matched == null) return const SizedBox.shrink();
    final balance = _credits ?? ref.watch(authControllerProvider.select((s) => s.me?.credits)) ?? widget.counts.credits ?? 0;
    final current = left.isEmpty ? null : left.first;
    return Padding(
      key: const Key('home-waiting-deck'),
      padding: const EdgeInsets.only(bottom: AppSpace.xl),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          HomeBlockHeader(
            title: forViewer(female, 'مهتمون بك', 'مهتمون بكِ'),
            onAll: () => openAppRoute(GoRouter.of(context), '/suggestions?tab=interested'),
          ),
          if (matched != null) ...[
            DeckMatchBanner(match: matched, keyPrefix: 'home-deck', onOpen: () => openDeckMatch(context, matched)),
            if (current != null) const SizedBox(height: AppSpace.md),
          ],
          if (current != null) ...[
            if (left.length > 1)
              Padding(
                padding: const EdgeInsets.only(bottom: AppSpace.xs),
                child: Text(
                  '1 من ${left.length}',
                  key: const Key('home-deck-count'),
                  style: AppText.caption.copyWith(color: AppColors.muted, fontFeatures: AppText.tabular),
                ),
              ),
            DecisionDeck(
              key: ValueKey('home-deck-${current.id}'),
              item: current,
              counts: widget.counts,
              balance: balance,
              keyPrefix: 'home-deck',
              onCredits: (n) => setState(() => _credits = n),
              onDone: (item) => setState(() => _done.add(item.id)),
              onAnswered: (interested, match) {
                if (match != null) setState(() => _matched = match);
              },
              builder: (context, card, answers) => Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [card, const SizedBox(height: AppSpace.md), answers],
              ),
            ),
          ],
        ],
      ),
    );
  }
}
