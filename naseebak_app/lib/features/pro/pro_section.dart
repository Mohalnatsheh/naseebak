import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/auth/auth_controller.dart';
import '../../core/localization/digits.dart';
import '../../core/network/api_exception.dart';
import '../../core/theme/app_theme.dart';
import '../../shared/widgets/brand_kit.dart';
import '../../shared/widgets/common.dart';
import '../home/counts.dart';
import '../home/gendered_copy.dart';
import '../credits/sale_offer_banner.dart';
import '../store/apple_store.dart';
import 'pro_repository.dart';

/// Plan order on the selector (weekly first = on the right in RTL), like the website's `PRO_PLAN_IDS`
const proPlanIds = ['weekly', 'monthly', 'yearly'];
const proPlanLabels = {'weekly': 'أسبوعي', 'monthly': 'شهري', 'yearly': 'سنوي'};
const _perPeriod = {'weekly': 'في الأسبوع', 'monthly': 'في الشهر', 'yearly': 'في السنة'};

/// Weekly and monthly grant on each renewal; yearly grants a monthly amount every month
const _creditsEvery = {'weekly': 'كل أسبوع', 'monthly': 'كل شهر', 'yearly': 'كل شهر'};

/// Pro chat delete, listed only while the server's `chat_delete_enabled` is on (copy never names a switched-off feature)
const proChatDeleteLabel = 'حذف الرسائل ومسح المحادثة';

/// What every Pro plan gives (plans card and «اشتراكي»)
List<String> proFeatureLabels({bool chatDelete = false}) => [
      'إرسال الصور في المحادثة',
      'الرسائل الصوتية في المحادثة',
      if (chatDelete) proChatDeleteLabel,
      'شارة Pro على بطاقتك',
      'أولوية في الاقتراحات',
    ];

String _currencySymbol(String code) => switch (code.toUpperCase()) {
  'JOD' => 'د.أ',
  'SAR' => 'ر.س',
  _ => code,
};

/// Keeps a Latin amount like "5.64$" in its own order inside Arabic text.
String _ltr(String v) => '${String.fromCharCode(0x2066)}$v${String.fromCharCode(0x2069)}';

/// «رصيد واحد» / «رصيدان» / «8 أرصدة» / «12 رصيداً» (the website's `arabicCount`)
String creditsCount(int n) {
  if (n == 1) return 'رصيد واحد';
  if (n == 2) return 'رصيدان';
  final mod100 = n % 100;
  if (mod100 >= 3 && mod100 <= 10) return '$n أرصدة';
  return '$n رصيداً';
}

/// «8 أرصدة مجاناً كل شهر»
String proCreditsLine(ProOffer o) => '${creditsCount(o.credits)} مجاناً ${_creditsEvery[o.id] ?? 'كل شهر'}';

/// «اشتراكي»: the credits of the member's own subscription (`creditsPerGrant`, as bought), with the next grant's date
/// when one is due, like the website («8 أرصدة كل شهر · الدفعة القادمة في 10 ديسمبر»). A server before the field: the
/// plan's offer of today. Null when the subscription gives no credits.
String? myProCreditsLine(MyProState s) {
  final own = s.creditsPerGrant;
  if (own == null) {
    final offer = s.offers.where((o) => o.id == s.plan).firstOrNull;
    return offer != null && offer.credits > 0 ? proCreditsLine(offer) : null;
  }
  if (own <= 0) return null;
  final next = s.nextGrantAt;
  return '${creditsCount(own)} ${_creditsEvery[s.plan] ?? 'كل شهر'}'
      '${next == null ? '' : ' · الدفعة القادمة في ${formatDate(next, withYear: false)}'}';
}

/// «اشتراكي» once the renewal is off: why (the member cancelled, or pausing the account stopped it) and, while still
/// paused, that resuming waits for reactivation (QA A-M01)
String myProEndingText({required bool stoppedByPause, required bool paused, bool female = false}) {
  final can = female ? 'يمكنكِ' : 'يمكنك';
  final why = stoppedByPause
      ? 'توقّف التجديد عند إيقاف ${female ? 'حسابكِ' : 'حسابك'}'
      : (female ? 'ألغيتِ التجديد' : 'ألغيتَ التجديد');
  final next = paused
      ? '$can متابعة الاشتراك بعد إعادة تفعيل ${female ? 'حسابكِ' : 'حسابك'}.'
      : '$can متابعة الاشتراك قبل ذلك.';
  return '$why، وتبقى مزايا Pro حتى هذا التاريخ. $next';
}

/// A Pro member's one line («حسابي», the Pro screen and the credits card)
const proActiveText = 'مزايا Pro فعّالة في حسابك.';

/// Under the plans: renewal, and the free credits only when a plan has some
String proFootnote(List<ProOffer> offers) {
  const renew = 'يتجدد الاشتراك تلقائياً، ويمكنك إلغاء التجديد في أي وقت.';
  return offers.any((o) => o.credits > 0) ? '$renew الرصيد المجاني يُضاف إلى رصيدك ولا تنتهي صلاحيته.' : renew;
}

/// One line on what Pro gives; the free credits only when a plan has some
String proPitch(List<ProOffer> offers) {
  final credits = offers.any((o) => o.credits > 0) ? '، ويصلك رصيد مجاني مع الاشتراك' : '';
  return 'مع Pro يمكنك إرسال الصور والرسائل الصوتية في المحادثة، ولك أولوية في الاقتراحات$credits.';
}

/// The Pro screen's content: «اشتراكي» for a Pro member, otherwise the plans card.
/// The caller shows it only when [showPlans] is true.
class ProSection extends StatelessWidget {
  const ProSection({
    super.key,
    required this.state,
    required this.female,
    required this.subscribing,
    required this.onSubscribe,
    this.applePrices,
  });

  final MyProState state;
  final bool female;
  final bool subscribing;
  final void Function(ProOffer offer) onSubscribe;

  /// Plans sold by the App Store (Apple purchases on): Apple's price by plan id. Only these plans are offered, with no
  /// sale offer (Apple purchases never get its gift). Null: Stripe's plans as the server sends them.
  final Map<String, String>? applePrices;

  @override
  Widget build(BuildContext context) {
    final apple = applePrices;
    final offers = apple == null ? state.offers : state.offers.where((o) => apple.containsKey(o.id)).toList();
    final showChooser = !state.isPro && offers.isNotEmpty;
    return Column(
      key: const Key('pro-section'),
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Row(
          children: [
            Container(
              width: 40,
              height: 40,
              decoration: BoxDecoration(
                gradient: LinearGradient(colors: [AppColors.gold, AppColors.gold.withValues(alpha: 0.7)]),
                borderRadius: BorderRadius.circular(12),
              ),
              child: const Icon(Icons.workspace_premium_rounded, color: Colors.white, size: 22),
            ),
            const SizedBox(width: 12),
            Expanded(
              // The title is the screen's own (AppBar «عضوية Pro»)
              child: Text(
                state.isPro ? proActiveText : proPitch(offers),
                style: AppText.label.copyWith(color: AppColors.ink, fontWeight: FontWeight.w600),
              ),
            ),
          ],
        ),
        const SizedBox(height: 12),
        if (state.isPro)
          MyProCard(state: state, female: female)
        else if (showChooser) ...[
          // Sale offer: only to someone who can start a plan (the gift comes with the first payment), like the website
          if (apple == null && state.canBuy && state.offer != null) ...[
            SaleOfferBanner(offer: state.offer!, pro: true),
            const SizedBox(height: 12),
          ],
          ProPlansCard(
            offers: offers,
            canBuy: state.canBuy,
            chatDelete: state.chatDelete,
            female: female,
            busy: subscribing,
            onSubscribe: onSubscribe,
            applePrices: apple,
          ),
          const SizedBox(height: 8),
          Text(
            proFootnote(offers),
            key: const Key('pro-footnote'),
            textAlign: TextAlign.center,
            style: AppText.caption.copyWith(color: AppColors.muted),
          ),
        ],
      ],
    );
  }
}

/// Pro as one compact card: a weekly / monthly / yearly selector (monthly first), the chosen plan's price, its free
/// credits, what Pro gives and one subscribe button (the website's `ProPlanChooser`).
class ProPlansCard extends StatefulWidget {
  const ProPlansCard({
    super.key,
    required this.offers,
    required this.canBuy,
    required this.female,
    required this.busy,
    required this.onSubscribe,
    this.chatDelete = false,
    this.applePrices,
  });

  final List<ProOffer> offers;
  final bool canBuy;

  /// The App Store's price by plan id (Apple purchases on): shown instead of Stripe's, with no dollar line or gift
  final Map<String, String>? applePrices;

  /// List «حذف الرسائل ومسح المحادثة» (server `chatDelete`)
  final bool chatDelete;
  final bool female;
  final bool busy;
  final void Function(ProOffer offer) onSubscribe;

  @override
  State<ProPlansCard> createState() => _ProPlansCardState();
}

class _ProPlansCardState extends State<ProPlansCard> {
  String? _picked;

  List<ProOffer> get _sorted {
    int rank(ProOffer o) {
      final i = proPlanIds.indexOf(o.id);
      return i < 0 ? proPlanIds.length : i;
    }

    return [...widget.offers]..sort((a, b) => rank(a).compareTo(rank(b)));
  }

  @override
  void didUpdateWidget(ProPlansCard old) {
    super.didUpdateWidget(old);
    // A reload without the plan picked (withdrawn): back to the default pick, not a silent stale choice
    if (_picked != null && !widget.offers.any((o) => o.id == _picked)) _picked = null;
  }

  @override
  Widget build(BuildContext context) {
    final sorted = _sorted;
    if (sorted.isEmpty) return const SizedBox.shrink();
    final offer = sorted.firstWhere(
      (o) => o.id == _picked,
      orElse: () => sorted.firstWhere((o) => o.id == 'monthly', orElse: () => sorted.first),
    );
    final apple = widget.applePrices;
    final price = apple?[offer.id] ?? '${formatAmount(offer.price)} ${_currencySymbol(offer.currency)}';

    return Card(
      clipBehavior: Clip.antiAlias,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(18),
        side: BorderSide(color: AppColors.gold.withValues(alpha: 0.5)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Container(
            height: 6,
            decoration: BoxDecoration(
              gradient: LinearGradient(colors: [AppColors.gold, AppColors.gold.withValues(alpha: 0.6)]),
            ),
          ),
          Padding(
            padding: const EdgeInsets.all(16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                if (sorted.length > 1) ...[
                  Container(
                    padding: const EdgeInsets.all(4),
                    decoration: BoxDecoration(color: AppColors.offWhite, borderRadius: BorderRadius.circular(12)),
                    child: Row(
                      children: [
                        for (final o in sorted)
                          Expanded(
                            child: _Segment(
                              key: Key('pro-plan-${o.id}'),
                              label: proPlanLabels[o.id] ?? o.id,
                              selected: o.id == offer.id,
                              onTap: () => setState(() => _picked = o.id),
                            ),
                          ),
                      ],
                    ),
                  ),
                  const SizedBox(height: 14),
                ],
                Row(
                  crossAxisAlignment: CrossAxisAlignment.end,
                  children: [
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Wrap(
                            spacing: 6,
                            crossAxisAlignment: WrapCrossAlignment.end,
                            children: [
                              Text(
                                price,
                                key: const Key('pro-price'),
                                style: AppText.title.copyWith(
                                  fontWeight: FontWeight.w900,
                                  color: AppColors.navy),
                              ),
                              Padding(
                                padding: const EdgeInsets.only(bottom: 4),
                                child: Text(
                                  _perPeriod[offer.id] ?? '',
                                  style: AppText.label.copyWith(
                                    color: AppColors.muted,
                                    fontWeight: FontWeight.w600),
                                ),
                              ),
                            ],
                          ),
                          // Already in dollars (Lebanon): no second «… بالدولار» line
                          if (apple == null &&
                              offer.chargeCurrency.toLowerCase() == 'usd' &&
                              offer.currency.toUpperCase() != 'USD')
                            Text(
                              '${forViewer(widget.female, 'تدفع', 'تدفعين')} ${_ltr('${(offer.chargeAmount / 100).toStringAsFixed(2)}\$')} بالدولار',
                              style: AppText.caption.copyWith(
                                color: AppColors.navy,
                                fontWeight: FontWeight.w600),
                            ),
                        ],
                      ),
                    ),
                    // Only next to other plans: on its own, "most chosen" says nothing
                    if (offer.id == 'monthly' && sorted.length > 1)
                      const Pill(text: 'الأكثر طلباً', color: AppColors.gold),
                  ],
                ),
                const SizedBox(height: 12),
                if (offer.credits > 0)
                  _FeatureLine(
                    icon: Icons.auto_awesome_rounded,
                    color: AppColors.goldText,
                    text: proCreditsLine(offer),
                    strong: true,
                    gift: apple == null && offer.bonusCredits > 0 ? '+${offer.bonusCredits} هدية مع أول دفعة' : null,
                  ),
                for (final f in proFeatureLabels(chatDelete: widget.chatDelete))
                  _FeatureLine(icon: Icons.check_circle_outline_rounded, color: AppColors.navy, text: f),
                const SizedBox(height: 12),
                SizedBox(
                  height: 48,
                  child: FilledButton(
                    key: const Key('pro-subscribe'),
                    // Navy on a light card: gold fills sit only on navy (design P2-4, DS-18)
                    style: FilledButton.styleFrom(
                      backgroundColor: AppColors.navy,
                      foregroundColor: Colors.white,
                      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppRadius.md)),
                    ),
                    onPressed: !widget.canBuy || widget.busy ? null : () => widget.onSubscribe(offer),
                    child: widget.busy
                        ? const SizedBox(
                            width: 20,
                            height: 20,
                            child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white),
                          )
                        : Text(
                            forViewer(widget.female, 'اشترك الآن', 'اشتركي الآن'),
                            style: AppText.body.copyWith(fontWeight: FontWeight.w800),
                          ),
                  ),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class _Segment extends StatelessWidget {
  const _Segment({super.key, required this.label, required this.selected, required this.onTap});
  final String label;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return Semantics(
      selected: selected,
      inMutuallyExclusiveGroup: true,
      button: true,
      child: Material(
        color: selected ? Colors.white : Colors.transparent,
        borderRadius: BorderRadius.circular(9),
        elevation: selected ? 1 : 0,
        child: InkWell(
          borderRadius: BorderRadius.circular(9),
          onTap: onTap,
          child: Container(
            height: 44,
            alignment: Alignment.center,
            decoration: selected
                ? BoxDecoration(
                    borderRadius: BorderRadius.circular(9),
                    border: Border.all(color: AppColors.gold.withValues(alpha: 0.4)),
                  )
                : null,
            child: Text(
              label,
              style: AppText.label.copyWith(
                fontWeight: FontWeight.w700,
                color: selected ? AppColors.navy : AppColors.muted),
            ),
          ),
        ),
      ),
    );
  }
}

class _FeatureLine extends StatelessWidget {
  const _FeatureLine({
    super.key,
    required this.icon,
    required this.color,
    required this.text,
    this.strong = false,
    this.gift,
  });
  final IconData icon;
  final Color color;
  final String text;
  final bool strong;

  /// The sale offer's tag after the text («+N هدية مع أول دفعة»)
  final String? gift;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 3),
      child: Row(
        children: [
          Icon(icon, size: 18, color: color),
          const SizedBox(width: 8),
          Expanded(
            child: Wrap(
              spacing: 6,
              runSpacing: 4,
              crossAxisAlignment: WrapCrossAlignment.center,
              children: [
                Text(
                  text,
                  style: AppText.label.copyWith(
                    color: strong ? AppColors.ink : AppColors.muted,
                    fontWeight: strong ? FontWeight.w700 : FontWeight.w500),
                ),
                if (gift != null)
                  Container(
                    key: const Key('pro-gift'),
                    padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
                    decoration: BoxDecoration(color: AppColors.goldSoft, borderRadius: BorderRadius.circular(999)),
                    child: Text(
                      gift!,
                      style: AppText.caption.copyWith(color: AppColors.goldText, fontWeight: FontWeight.w700),
                    ),
                  ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

/// «اشتراكي»: the member's Pro subscription, its renewal or end date, and cancel / resume. Cancelling stops the
/// renewal only and never refunds (refunds are made by an admin). A subscription bought from Apple (`store` "apple")
/// is cancelled or resumed only in Apple's settings: a link there instead of the buttons (the server refuses them
/// with `APPLE_MANAGED`).
class MyProCard extends ConsumerStatefulWidget {
  const MyProCard({super.key, required this.state, required this.female});
  final MyProState state;
  final bool female;

  @override
  ConsumerState<MyProCard> createState() => _MyProCardState();
}

class _MyProCardState extends ConsumerState<MyProCard> {
  bool _busy = false;

  String? get _date => widget.state.renewsAt == null ? null : formatDate(widget.state.renewsAt!);

  Future<void> _confirmCancel() async {
    final date = _date;
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('إلغاء تجديد Pro'),
        content: Text(
          'سيتوقف التجديد وتبقى العضوية حتى ${date ?? 'نهاية المدة الحالية'}. لا يُسترد مبلغ المدة الحالية.',
          key: const Key('pro-cancel-text'),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(ctx).pop(false),
            child: Text(forViewer(widget.female, 'تراجع', 'تراجعي')),
          ),
          FilledButton(
            key: const Key('pro-cancel-confirm'),
            style: FilledButton.styleFrom(backgroundColor: AppColors.danger),
            onPressed: () => Navigator.of(ctx).pop(true),
            child: const Text('إلغاء التجديد'),
          ),
        ],
      ),
    );
    if (ok != true || !mounted) return;
    await _manage(cancel: true);
  }

  Future<void> _manage({required bool cancel}) async {
    if (_busy) return;
    // Taken before the request: the state still reloads if the screen closes meanwhile
    final container = ProviderScope.containerOf(context, listen: false);
    final repo = ref.read(proRepositoryProvider);
    setState(() => _busy = true);
    try {
      cancel ? await repo.cancel() : await repo.resume();
      final memberId = container.read(authControllerProvider).me?.id;
      // Either way the member decided it now: the note about the pause no longer explains anything
      if (memberId != null) await container.read(proPauseNoteProvider).clear(memberId);
      container.invalidate(proStateProvider);
      container.invalidate(countsProvider);
      if (mounted) showSnack(context, cancel ? 'تم إلغاء التجديد.' : 'تمت متابعة الاشتراك.');
    } catch (e) {
      // e.g. a 404: the subscription is already gone or changed elsewhere, so «اشتراكي» reloads
      container.invalidate(proStateProvider);
      if (mounted) showSnack(context, ApiException.messageOf(e));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = widget.state;
    final date = _date;
    final me = ref.watch(authControllerProvider).me;
    final paused = me?.deactivated ?? false;
    final stoppedByPause = ref.watch(proPauseNoteProvider).stopped(me?.id, pro: s);
    final creditsLine = myProCreditsLine(s);
    return Card(
      key: const Key('my-pro'),
      clipBehavior: Clip.antiAlias,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(18),
        side: BorderSide(color: AppColors.gold.withValues(alpha: 0.5)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Container(
            height: 6,
            decoration: BoxDecoration(
              gradient: LinearGradient(colors: [AppColors.gold, AppColors.gold.withValues(alpha: 0.6)]),
            ),
          ),
          Padding(
            padding: const EdgeInsets.all(16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    // A gold seal (design P2) on «اشتراكي»
                    const SealMark(size: 34, icon: Icons.workspace_premium_rounded, label: 'عضوية Pro'),
                    const SizedBox(width: 10),
                    Expanded(
                      child: Text(
                        'اشتراكي',
                        style: Theme.of(context).textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w800),
                      ),
                    ),
                    if (s.plan != null) Pill(text: 'الباقة: ${proPlanLabels[s.plan] ?? s.plan}'),
                  ],
                ),
                // The renewal state is clear at a glance: renewing, or ending on a date
                if (!s.pastDue) ...[
                  const SizedBox(height: 8),
                  Align(
                    alignment: AlignmentDirectional.centerStart,
                    child: Pill(
                      key: const Key('pro-renewal-state'),
                      text: s.cancelAtPeriodEnd ? 'لا يتجدد' : 'يتجدد تلقائياً',
                      color: s.cancelAtPeriodEnd ? AppColors.warning : AppColors.success,
                      icon: s.cancelAtPeriodEnd ? Icons.event_busy_rounded : Icons.autorenew_rounded,
                    ),
                  ),
                ],
                const SizedBox(height: 10),
                // Worded like the website (my-pro-card.tsx): it has no card update, so never send the member there
                if (s.pastDue)
                  InfoBanner(
                    key: const Key('pro-past-due'),
                    // Apple bills the member, not us: no card to check, the payment method lives in Apple's settings
                    text: s.store == 'apple'
                        ? 'تعذّر تجديد اشتراك Pro عبر Apple. حدّث طريقة الدفع في إعدادات Apple.'
                        : 'لم ينجح تجديد الدفع. ${date != null ? 'مزايا Pro مستمرة حتى $date. ' : ''}'
                            'سنعيد محاولة الدفع تلقائياً خلال الأيام القادمة، وإن لم ينجح ينتهي الاشتراك. يمكنك التأكد من '
                            'بطاقتك أو رصيدها، وإن انتهى الاشتراك يمكنك الاشتراك من جديد ببطاقة أخرى.',
                    tone: BannerTone.warning,
                    icon: Icons.warning_amber_rounded,
                  )
                else if (date != null)
                  Row(
                    children: [
                      const Icon(Icons.event_rounded, size: 18, color: AppColors.navy),
                      const SizedBox(width: 8),
                      Expanded(
                        child: Text(
                          s.cancelAtPeriodEnd ? 'ينتهي في $date' : 'يتجدد في $date',
                          style: const TextStyle(fontWeight: FontWeight.w700),
                        ),
                      ),
                    ],
                  ),
                if (s.cancelAtPeriodEnd && !s.pastDue) ...[
                  const SizedBox(height: 6),
                  Text(
                    myProEndingText(stoppedByPause: stoppedByPause, paused: paused, female: widget.female),
                    key: const Key('pro-ending-text'),
                    style: AppText.labelRegular.copyWith(color: AppColors.muted),
                  ),
                ],
                const SizedBox(height: 10),
                // The subscription's own free credits (QA A-L11), not today's offer
                if (creditsLine != null)
                  _FeatureLine(
                    key: const Key('my-pro-credits'),
                    icon: Icons.auto_awesome_rounded,
                    color: AppColors.goldText,
                    text: creditsLine,
                    strong: true,
                  ),
                for (final f in proFeatureLabels(chatDelete: widget.state.chatDelete))
                  _FeatureLine(icon: Icons.check_circle_outline_rounded, color: AppColors.navy, text: f),
                const SizedBox(height: 12),
                if (s.store == 'apple')
                  SizedBox(
                    height: 48,
                    child: OutlinedButton.icon(
                      key: const Key('pro-manage-apple'),
                      onPressed: () => ref.read(openExternalUrlProvider)(appleSubscriptionsUrl),
                      icon: const Icon(Icons.open_in_new_rounded, size: 18),
                      label: const Text(appleManageLabel),
                    ),
                  )
                // Paused: resume is refused until reactivation, so no button (the line above says when)
                else if (!(paused && s.cancelAtPeriodEnd))
                SizedBox(
                  height: 48,
                  child: s.cancelAtPeriodEnd
                      ? FilledButton(
                          key: const Key('pro-resume'),
                          onPressed: _busy ? null : () => _manage(cancel: false),
                          child: _busy ? const _Spinner() : const Text('متابعة الاشتراك'),
                        )
                      : OutlinedButton(
                          key: const Key('pro-cancel'),
                          onPressed: _busy ? null : _confirmCancel,
                          child: _busy ? const _Spinner(color: AppColors.navy) : const Text('إلغاء التجديد'),
                        ),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class _Spinner extends StatelessWidget {
  const _Spinner({this.color = Colors.white});
  final Color color;

  @override
  Widget build(BuildContext context) =>
      SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2, color: color));
}

