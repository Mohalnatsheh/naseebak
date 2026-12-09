import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../app/providers.dart';
import '../../core/auth/auth_controller.dart';
import '../../core/push/push_permission.dart';
import '../../core/theme/app_theme.dart';
import '../../shared/widgets/common.dart';
import '../discovery/decision_deck.dart';
import '../discovery/suggestion_models.dart';
import '../discovery/suggestions_repository.dart';
import '../home/counts.dart';
import '../home/gendered_copy.dart';
import 'first_visit.dart';

/// «ابدأ نصيبك» (switch first_visit_flow): once, right after the setup. Three short slides, then the member's cards
/// one at a time («مهتم» / «لا», the existing «مهتم» sheet), then the notifications step. «لاحقاً» (and back) always
/// lead home: a strong nudge, never a lock. Every rule (credits, guardian, consent, paywall) is the server's.
class FirstVisitScreen extends ConsumerStatefulWidget {
  const FirstVisitScreen({super.key});

  @override
  ConsumerState<FirstVisitScreen> createState() => _FirstVisitScreenState();
}

class _FirstVisitScreenState extends ConsumerState<FirstVisitScreen> {
  FirstVisitStep _step = FirstVisitStep.intro;
  int _slide = 0;
  List<FeedItem>? _cards;
  bool _loadFailed = false;

  /// The balance after the last answer here (the server's `creditsLeft`); null = the session's
  int? _credits;
  int _sent = 0;
  DeckMatch? _matched;
  bool _left = false;

  @override
  void initState() {
    super.initState();
    // Shown once: a later return to the setup's exit goes home
    Future.microtask(() {
      if (mounted) ref.read(firstVisitPendingProvider.notifier).set(false);
    });
    // The cards load while the member reads the slides
    _loadCards();
  }

  bool get _female => ref.read(authControllerProvider).me?.isFemale ?? false;
  String _g(String m, String f) => forViewer(_female, m, f);

  Future<void> _loadCards() async {
    setState(() {
      _loadFailed = false;
      _cards = null;
    });
    final repo = ref.read(suggestionsRepositoryProvider);
    try {
      final pages = await Future.wait([
        repo.feed(FeedTab.interested),
        repo.feed(FeedTab.newTab, topUp: true),
      ]);
      if (!mounted) return;
      setState(() => _cards = firstVisitCards(pages[0].items, pages[1].items));
    } catch (_) {
      if (mounted) setState(() => _loadFailed = true);
    }
  }

  int _balance(Counts? counts) =>
      _credits ?? ref.read(authControllerProvider).me?.credits ?? counts?.credits ?? 0;

  void _next(FeedItem item) {
    if (!mounted) return;
    setState(() => _cards = _cards?.where((e) => e.id != item.id).toList());
  }

  /// «لاحقاً», back, «تم» or «إلى الصفحة الرئيسية»: home ([to] the suggestions when the switch went off)
  void _finish({String to = '/home'}) {
    if (_left) return;
    _left = true;
    ref.invalidate(countsProvider);
    context.go(to);
  }

  @override
  Widget build(BuildContext context) {
    final counts = ref.watch(countsProvider).valueOrNull;
    final countsFailed = counts == null && ref.watch(countsProvider).hasError;
    // Watched so the balance and gender follow the session
    ref.watch(authControllerProvider.select((s) => (s.me?.credits, s.me?.isFemale)));
    // Switch off meanwhile (or no credit on interest): the usual suggestions, like the website
    if (counts != null && !(counts.flags.firstVisitFlow && counts.flags.creditOnInterest)) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) _finish(to: '/suggestions');
      });
    }
    final balance = _balance(counts);
    final view = firstVisitView(
      step: _step,
      cards: _cards,
      balance: balance,
      freeReplyOn: counts?.flags.freeInterestReply ?? false,
    );
    return PopScope(
      canPop: false,
      onPopInvokedWithResult: (didPop, _) {
        if (!didPop) _finish();
      },
      child: Scaffold(
        appBar: AppBar(
          automaticallyImplyLeading: false,
          titleSpacing: AppSpace.lg,
          title: Text('ابدأ نصيبك', style: AppText.headline.copyWith(color: AppColors.navy, fontWeight: FontWeight.w800)),
          actions: [
            if (view == FirstVisitStep.cards && counts != null) _CreditsChip(balance: balance),
            TextButton.icon(
              key: const Key('first-visit-later'),
              onPressed: _finish,
              style: TextButton.styleFrom(foregroundColor: AppColors.muted, minimumSize: const Size(48, 48)),
              icon: const Icon(Icons.close_rounded, size: 18),
              label: const Text('لاحقاً'),
            ),
            const SizedBox(width: AppSpace.xs),
          ],
        ),
        body: SafeArea(
          top: false,
          child: counts == null
              ? (countsFailed
                  ? ErrorView(error: ref.read(countsProvider).error!, onRetry: () => ref.invalidate(countsProvider))
                  : const Center(child: CircularProgressIndicator()))
              : switch (view) {
                  FirstVisitStep.intro => _intro(counts, balance),
                  FirstVisitStep.cards => _cardsStep(counts),
                  FirstVisitStep.notify => _notify(counts, balance),
                },
        ),
      ),
    );
  }

  Widget _intro(Counts counts, int balance) {
    final female = _female;
    final slides = [
      (
        icon: Icons.auto_awesome_rounded,
        title: _g('اقتراحات تناسبك', 'اقتراحات تناسبكِ'),
        text: _g(
          'نختار لك أشخاصاً يناسبون شروطك. تقرّر في كل اقتراح: «مهتم» أو «لا». نُعلمك عندما يبدي أحدهم اهتمامه بك، أما قرار «لا» فلا يعرفه إلا من أبدى اهتمامه.',
          'نختار لكِ أشخاصاً يناسبون شروطكِ. تقرّرين في كل اقتراح: «مهتم» أو «لا». نُعلمكِ عندما يبدي أحدهم اهتمامه بكِ، أما قرار «لا» فلا يعرفه إلا من أبدى اهتمامه.',
        ),
      ),
      (
        icon: Icons.handshake_outlined,
        title: 'توافق متبادل',
        text: 'إذا قال الطرفان «مهتم» تظهر الصور ويبدأ التعارف كما اخترتما: محادثة محترمة داخل نصيبك تبدأ فوراً، '
            'أو تعارف عائلي مباشر.',
      ),
      (
        icon: Icons.account_balance_wallet_outlined,
        title: freeCreditsTitle(balance, viewerFemale: female),
        text: creditsSlideText(noRefund: counts.flags.noInterestRefund, viewerFemale: female),
      ),
    ];
    final s = slides[_slide];
    final last = _slide == slides.length - 1;
    void start() => setState(() => _step = FirstVisitStep.cards);
    return Padding(
      padding: const EdgeInsets.fromLTRB(AppSpace.xl, 0, AppSpace.xl, AppSpace.lg),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Expanded(
            child: Center(
              child: SingleChildScrollView(
                key: Key('first-visit-slide-$_slide'),
                padding: const EdgeInsets.symmetric(vertical: AppSpace.xl),
                child: Column(
                  children: [
                    Container(
                      width: 80,
                      height: 80,
                      decoration: BoxDecoration(
                        color: AppColors.navy.withValues(alpha: 0.08),
                        shape: BoxShape.circle,
                        border: Border.all(color: AppColors.gold.withValues(alpha: 0.5), width: 2),
                      ),
                      child: Icon(s.icon, size: 36, color: AppColors.navy),
                    ),
                    const SizedBox(height: AppSpace.xl),
                    Text(s.title,
                        textAlign: TextAlign.center, style: AppText.title.copyWith(color: AppColors.navy)),
                    const SizedBox(height: AppSpace.md),
                    Text(s.text,
                        textAlign: TextAlign.center, style: AppText.body.copyWith(color: AppColors.muted, height: 1.7)),
                  ],
                ),
              ),
            ),
          ),
          Row(
            mainAxisAlignment: MainAxisAlignment.center,
            children: [
              for (var i = 0; i < slides.length; i++)
                AnimatedContainer(
                  duration: AppMotion.appear,
                  margin: const EdgeInsets.symmetric(horizontal: 3),
                  width: i == _slide ? 24 : 8,
                  height: 8,
                  decoration: BoxDecoration(
                    color: i == _slide ? AppColors.navy : AppColors.navy.withValues(alpha: 0.25),
                    borderRadius: BorderRadius.circular(AppRadius.full),
                  ),
                ),
            ],
          ),
          const SizedBox(height: AppSpace.lg),
          FilledButton(
            key: const Key('first-visit-next'),
            style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(52)),
            onPressed: last ? start : () => setState(() => _slide++),
            child: Text(last ? _g('ابدأ باقتراحاتك', 'ابدئي باقتراحاتكِ') : 'التالي'),
          ),
          if (!last) ...[
            const SizedBox(height: AppSpace.xs),
            TextButton(
              key: const Key('first-visit-skip'),
              style: TextButton.styleFrom(foregroundColor: AppColors.muted, minimumSize: const Size.fromHeight(48)),
              onPressed: start,
              child: const Text('تخطّي الشرح'),
            ),
          ],
        ],
      ),
    );
  }

  Widget _cardsStep(Counts counts) {
    final cards = _cards;
    final Widget body;
    if (_loadFailed) {
      body = Center(
        child: Padding(
          padding: const EdgeInsets.all(AppSpace.xl),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Text('تعذّر تحميل اقتراحاتك.',
                  textAlign: TextAlign.center, style: AppText.body.copyWith(color: AppColors.muted)),
              const SizedBox(height: AppSpace.md),
              FilledButton(
                key: const Key('first-visit-retry'),
                style: FilledButton.styleFrom(minimumSize: const Size(0, 48)),
                onPressed: _loadCards,
                child: const Text('إعادة المحاولة'),
              ),
            ],
          ),
        ),
      );
    } else if (cards == null || cards.isEmpty) {
      body = const Center(child: CircularProgressIndicator());
    } else {
      final item = cards.first;
      return DecisionDeck(
        key: ValueKey('first-visit-deck-${item.id}'),
        item: item,
        counts: counts,
        balance: _balance(counts),
        keyPrefix: 'first-visit',
        onCredits: (n) => setState(() => _credits = n),
        onDone: _next,
        onAnswered: (interested, match) => setState(() {
          if (interested) _sent++;
          if (match != null) _matched = match;
        }),
        builder: (context, card, answers) => Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Expanded(
              child: ListView(
                key: Key('first-visit-card-${item.id}'),
                padding: const EdgeInsets.fromLTRB(AppSpace.lg, AppSpace.md, AppSpace.lg, AppSpace.lg),
                children: [
                  if (_matched case final m?) ...[
                    DeckMatchBanner(match: m, keyPrefix: 'first-visit', onOpen: () => openDeckMatch(context, m)),
                    const SizedBox(height: AppSpace.md),
                  ],
                  card,
                ],
              ),
            ),
            DecoratedBox(
              decoration: const BoxDecoration(
                color: AppColors.surface,
                border: Border(top: BorderSide(color: AppColors.line)),
              ),
              child: Padding(
                padding: const EdgeInsets.fromLTRB(AppSpace.lg, AppSpace.md, AppSpace.lg, AppSpace.md),
                child: answers,
              ),
            ),
          ],
        ),
      );
    }
    return body;
  }

  Widget _notify(Counts counts, int balance) {
    final female = _female;
    final pushAllowed = ref.watch(pushAllowedProvider).valueOrNull;
    return ListView(
      key: const Key('first-visit-notify'),
      padding: const EdgeInsets.fromLTRB(AppSpace.xl, AppSpace.lg, AppSpace.xl, AppSpace.xl),
      children: [
        if (_matched case final m?) ...[
          DeckMatchBanner(match: m, keyPrefix: 'first-visit', onOpen: () => openDeckMatch(context, m)),
          const SizedBox(height: AppSpace.xl),
        ],
        Center(
          child: Container(
            width: 64,
            height: 64,
            decoration: BoxDecoration(color: AppColors.navy.withValues(alpha: 0.08), shape: BoxShape.circle),
            child: const Icon(Icons.notifications_active_outlined, size: 32, color: AppColors.navy),
          ),
        ),
        const SizedBox(height: AppSpace.lg),
        Text(notifyTitle(_sent, viewerFemale: female),
            key: const Key('first-visit-notify-title'),
            textAlign: TextAlign.center,
            style: AppText.title.copyWith(color: AppColors.navy)),
        const SizedBox(height: AppSpace.sm),
        Text(notifyText(_sent, viewerFemale: female),
            textAlign: TextAlign.center, style: AppText.body.copyWith(color: AppColors.muted, height: 1.7)),
        const SizedBox(height: AppSpace.xl),
        // The website's push box (PushSetupFlow, compact): the last step and its button, or «مفعّلة» with «تم»
        if (pushAllowed == true)
          Column(
            key: const Key('first-visit-push-on'),
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              const Icon(Icons.check_circle_rounded, size: 40, color: AppColors.success),
              const SizedBox(height: AppSpace.sm),
              Text('الإشعارات مفعّلة', textAlign: TextAlign.center, style: AppText.headline.copyWith(color: AppColors.ink)),
              Text(_g('ستصلك الاقتراحات والتوافق والرسائل فور حدوثها.', 'ستصلكِ الاقتراحات والتوافق والرسائل فور حدوثها.'),
                  textAlign: TextAlign.center, style: AppText.labelRegular.copyWith(color: AppColors.muted)),
              const SizedBox(height: AppSpace.md),
              FilledButton(
                key: const Key('first-visit-done'),
                style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(52)),
                onPressed: _finish,
                child: const Text('تم'),
              ),
            ],
          )
        else
          Container(
            padding: const EdgeInsets.all(AppSpace.lg),
            decoration: BoxDecoration(
              color: AppColors.surface,
              borderRadius: BorderRadius.circular(AppRadius.card),
              border: Border.all(color: AppColors.line),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Text(_g('خطوة أخيرة: فعّل الإشعارات', 'خطوة أخيرة: فعّلي الإشعارات'),
                    style: AppText.headline.copyWith(color: AppColors.ink)),
                const SizedBox(height: AppSpace.xs),
                Text('${_g('اضغط الزر، ثم اختر', 'اضغطي الزر، ثم اختاري')} «السماح» في النافذة التي ستظهر.',
                    style: AppText.labelRegular.copyWith(color: AppColors.muted)),
                const SizedBox(height: AppSpace.md),
                FilledButton.icon(
                  key: const Key('first-visit-push'),
                  style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(52)),
                  onPressed: () => _enablePush(),
                  icon: const Icon(Icons.notifications_active_outlined, size: 20),
                  label: const Text('تفعيل الإشعارات'),
                ),
              ],
            ),
          ),
        if (balance <= 0 && counts.interestPaywall && ref.watch(rechargeShownProvider)) ...[
          const SizedBox(height: AppSpace.md),
          OutlinedButton(
            key: const Key('first-visit-recharge'),
            style: OutlinedButton.styleFrom(
              foregroundColor: AppColors.goldText,
              side: const BorderSide(color: AppColors.gold, width: 1.4),
              minimumSize: const Size.fromHeight(52),
            ),
            onPressed: () => context.push('/credits'),
            child: Text(_g('اشحن رصيدك لتتابع', 'اشحني رصيدكِ لتتابعي')),
          ),
        ],
        const SizedBox(height: AppSpace.sm),
        TextButton(
          key: const Key('first-visit-home'),
          style: TextButton.styleFrom(minimumSize: const Size.fromHeight(48)),
          onPressed: _finish,
          child: const Text('إلى الصفحة الرئيسية'),
        ),
      ],
    );
  }

  /// The app's push flow: the system prompt where it can still ask, otherwise how to turn them on in the phone's
  /// settings. Stamped like home's popup, so home does not ask again at once.
  Future<void> _enablePush() async {
    final prefs = ref.read(sharedPreferencesProvider);
    final explained = prefs.getBool(pushExplainedKey) ?? false;
    await prefs.setBool(pushExplainedKey, true);
    await prefs.setInt(pushReminderAtKey, DateTime.now().millisecondsSinceEpoch);
    if (!mounted) return;
    await enablePushNotifications(context, ref, explainIfRefused: explained);
  }
}

class _CreditsChip extends StatelessWidget {
  const _CreditsChip({required this.balance});
  final int balance;

  @override
  Widget build(BuildContext context) {
    return Container(
      key: const Key('first-visit-credits'),
      margin: const EdgeInsetsDirectional.only(end: AppSpace.xs),
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
      decoration: BoxDecoration(
        color: AppColors.goldSoft,
        borderRadius: BorderRadius.circular(AppRadius.full),
        border: Border.all(color: AppColors.gold.withValues(alpha: 0.5)),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          const Icon(Icons.account_balance_wallet_outlined, size: 16, color: AppColors.goldText),
          const SizedBox(width: 4),
          Text(
            creditsLeftChip(balance),
            // Label size: at caption size Cairo's 0 read like a dot (simulator, 2026-12-09)
            style: AppText.label.copyWith(color: AppColors.goldText, fontWeight: FontWeight.w700, fontFeatures: AppText.tabular),
          ),
        ],
      ),
    );
  }
}
