import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:in_app_purchase_platform_interface/in_app_purchase_platform_interface.dart' show ProductDetails;
import 'package:url_launcher/url_launcher.dart';

import '../../core/analytics/analytics.dart';
import '../../core/config/env.dart';
import '../../core/auth/auth_controller.dart';
import '../../core/network/api_exception.dart';
import '../../shared/widgets/common.dart';
import '../home/counts.dart';
import '../store/apple_legal_links.dart';
import '../store/apple_store.dart';
import 'pro_repository.dart';
import 'pro_section.dart';

/// «عضوية Pro» (`/pro`, the website's `/dashboard/pro`): the plans card, or «اشتراكي» for a Pro member, with its
/// checkout. Shown only where [showPlans] is true; a test or review account (app payments off), or a member who can't
/// buy, sees «غير متاحة» and nothing to buy.
///
/// A checkout opens in the phone's browser (https only). Back in the app, `/api/pro` and the counts are re-read every
/// [pollInterval] for up to [pollWindow]: Pro on → a success snack, otherwise a neutral line (the webhook may land a
/// bit later).
///
/// With Apple purchases on ([appleIapProvider], the gated iPhone) the plans are the App Store's: Apple's price (a plan
/// Apple doesn't sell is not offered), «اشترك الآن» opens Apple's sheet and its outcome comes from
/// [AppleStore.events]; «استعادة المشتريات» asks StoreKit again. No Stripe page or polling then.
class ProScreen extends ConsumerStatefulWidget {
  const ProScreen({
    super.key,
    this.openCheckout,
    this.pollInterval = const Duration(seconds: 2),
    this.pollWindow = const Duration(seconds: 10),
    this.allowMock,
  });

  /// Local mock payments (debug build + local backend; tests set it)
  final bool? allowMock;

  /// Opens the Stripe page; defaults to the external browser (tests pass a fake)
  final Future<bool> Function(Uri url)? openCheckout;

  final Duration pollInterval;
  final Duration pollWindow;

  @override
  ConsumerState<ProScreen> createState() => _ProScreenState();
}

/// What a member who may not see Pro gets on `/pro` (an old link, a notice): no plan, no price, no button
const proUnavailableText = 'عضوية Pro غير متاحة حالياً.';

/// Back from a paid checkout whose confirmation hasn't landed yet, and from one the member cancelled
const proActivatingText = 'سيتم تفعيل العضوية خلال لحظات';
const proCheckoutCancelledText = 'لم يكتمل الاشتراك، ولم يُخصم شيء.';

class _ProScreenState extends ConsumerState<ProScreen> with WidgetsBindingObserver {
  /// A checkout is being started, and a checkout page was opened from this screen (polled on return)
  bool _subscribing = false;
  bool _checkoutOpened = false;
  int _pollRun = 0;

  /// Opening: the Pro state another screen kept alive may be stale (Pro bought on the website, a late webhook), so it
  /// is re-read and a spinner shows until it answers
  bool _opening = true;

  /// How the checkout opened from this screen sent the member back (Stripe's return link), when the app got it
  ProReturn? _return;
  ProviderSubscription<ProReturn?>? _returns;

  StreamSubscription<AppleStoreEvent>? _appleEvents;
  bool _restoring = false;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _appleEvents = ref.read(appleStoreProvider).events.listen(_onAppleEvent);
    // The app payments switch may have changed since `me` was read
    ref.read(authControllerProvider.notifier).refreshMe();
    // Only a state read before this screen can be stale (otherwise this screen's own first read is fresh). After the
    // first frame: invalidating while the tree builds would rebuild the screens that watch it mid-build.
    final kept = ref.exists(proStateProvider);
    _returns = ref.listenManual(proReturnProvider, (_, next) => _onReturn(next));
    WidgetsBinding.instance.addPostFrameCallback((_) => _refreshOnOpen(stale: kept));
  }

  Future<void> _refreshOnOpen({required bool stale}) async {
    if (!mounted) return;
    if (ref.read(appPaymentsProvider)) {
      if (stale) ref.invalidate(proStateProvider);
      try {
        await ref.read(proStateProvider.future);
      } catch (_) {
        // The error view (or the last good state) shows
      }
    }
    if (mounted) setState(() => _opening = false);
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _appleEvents?.cancel();
    _returns?.close();
    _pollRun++;
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state != AppLifecycleState.resumed) return;
    if (_checkoutOpened) {
      _poll();
    } else if (ref.read(appPaymentsProvider)) {
      // Pro may have changed elsewhere meanwhile (website, admin): one re-read
      ref.invalidate(proStateProvider);
    }
  }

  /// The return link of the checkout this screen opened. Cancelled: nothing to wait for, so the polling stops and a
  /// plain line says nothing was charged (one last re-read, in case it was paid after all). Paid: remembered, so a
  /// webhook that is late gets «سيتم تفعيل العضوية خلال لحظات».
  void _onReturn(ProReturn? result) {
    if (result == null || !mounted || !_checkoutOpened) return;
    _return = result;
    if (result != ProReturn.cancel) return;
    _checkoutOpened = false;
    _pollRun++;
    ref.invalidate(proStateProvider);
    showSnack(context, proCheckoutCancelledText);
  }

  /// The App Store products of [s]'s plans, as [build] watches them
  AsyncValue<Map<String, ProductDetails>> _appleProducts(MyProState s) =>
      ref.watch(appleProductsProvider(appleProductsKey(s.offers.map((o) => o.appleProductId))));

  /// «اشترك الآن» with Apple purchases on: Apple's sheet for the plan's product; the outcome comes on the store's events
  Future<void> _subscribeApple(ProOffer offer) async {
    final s = ref.read(proStateProvider).valueOrNull;
    final key = appleProductsKey(s?.offers.map((o) => o.appleProductId) ?? const []);
    final product = ref.read(appleProductsProvider(key)).valueOrNull?[offer.appleProductId];
    if (product == null || _subscribing) return;
    setState(() => _subscribing = true);
    ref.read(analyticsProvider).checkoutStarted('pro_${offer.id}');
    try {
      await ref.read(appleStoreProvider).buy(product, consumable: false);
    } finally {
      if (mounted) setState(() => _subscribing = false);
    }
  }

  /// A Pro subscription's outcome from Apple, while this screen is the one on top. Credit packs are left to the credits
  /// screen; a closed sheet or a subscription the account already has needs no line.
  void _onAppleEvent(AppleStoreEvent e) {
    if (!mounted || !(ModalRoute.of(context)?.isCurrent ?? true)) return;
    switch (e) {
      case Applied(:final productId) when isAppleProProduct(productId):
        showSnack(context, 'تم تفعيل عضوية Pro في حسابك.');
      case Pending():
        showSnack(context, applePendingMessage);
      case NotApplied(:final message) || Failed(:final message):
        showSnack(context, message);
      case Applied() || Already() || Cancelled():
        break;
    }
  }

  /// «استعادة المشتريات»: StoreKit sends the member's subscriptions again (each comes as an event); none → a line
  Future<void> _restore() async {
    if (_restoring) return;
    setState(() => _restoring = true);
    try {
      final restored = await ref.read(appleStoreProvider).restore();
      if (mounted && restored == 0) showSnack(context, appleNothingToRestoreMessage);
    } finally {
      if (mounted) setState(() => _restoring = false);
    }
  }

  /// «اشترك الآن»: a Pro checkout opened in the browser (https only); the return to the app is polled ([_poll])
  Future<void> _subscribe(ProOffer offer) async {
    if (ref.read(appleIapProvider)) return _subscribeApple(offer);
    if (_subscribing) return;
    setState(() => _subscribing = true);
    try {
      final repo = ref.read(proRepositoryProvider);
      final start = await repo.startCheckout(offer.id, allowMock: widget.allowMock ?? Env.showMockPayments);
      if (!mounted) return;
      ref.read(analyticsProvider).checkoutStarted('pro_${offer.id}');
      final mockId = start.mockPaymentId;
      if (mockId != null) {
        // Local development only: no browser, the result is chosen here, then the same return check as Stripe's
        final paid = await showDialog<bool>(
          context: context,
          builder: (ctx) => AlertDialog(
            title: const Text('دفع تجريبي'),
            content: const Text('نسخة تطوير: لا يوجد دفع حقيقي. يمكنك اختيار نتيجة الدفع.'),
            actions: [
              TextButton(onPressed: () => Navigator.of(ctx).pop(false), child: const Text('إلغاء الدفع')),
              FilledButton(
                key: const Key('mock-pro-pay'),
                onPressed: () => Navigator.of(ctx).pop(true),
                child: const Text('دفع تجريبي ناجح'),
              ),
            ],
          ),
        );
        if (paid == null || !mounted) return;
        await repo.completeMock(mockId, paid: paid);
        if (paid && mounted) unawaited(_poll());
        return;
      }
      final url = start.url!;
      // Set before the browser opens: the return to the app (resumed) may come before launch answers
      _return = null;
      ref.read(proReturnProvider.notifier).state = null;
      _checkoutOpened = true;
      final open = widget.openCheckout ?? (u) => launchUrl(u, mode: LaunchMode.externalApplication);
      final ok = await open(url).catchError((_) => false);
      if (!ok) {
        _checkoutOpened = false;
        if (mounted) showSnack(context, 'تعذّر فتح صفحة الدفع');
      }
    } on ApiException catch (e) {
      if (!mounted) return;
      if (e.code == 'APP_PURCHASES_DISABLED') ref.read(authControllerProvider.notifier).refreshMe();
      if (e.code == 'ALREADY_PRO' || e.code == 'APP_PURCHASES_DISABLED') ref.invalidate(proStateProvider);
      showSnack(context, e.message);
    } catch (_) {
      // A non-https or missing url (FormatException) or anything unexpected
      if (mounted) showSnack(context, ApiException.genericMessage);
    } finally {
      if (mounted) setState(() => _subscribing = false);
    }
  }

  /// Back from the checkout: one check now and one per interval until the window is used up (ticks, not wall time)
  Future<void> _poll() async {
    final run = ++_pollRun;
    final checks = 1 + widget.pollWindow.inMilliseconds ~/ widget.pollInterval.inMilliseconds.clamp(1, 1 << 30);
    for (var i = 0; i < checks; i++) {
      if (i > 0) await Future<void>.delayed(widget.pollInterval);
      if (run != _pollRun || !mounted) return;
      ref.invalidate(countsProvider);
      ref.invalidate(proStateProvider);
      var isPro = false;
      try {
        isPro = (await ref.read(proStateProvider.future)).isPro;
      } catch (_) {
        // A failed check is not an answer: try again on the next tick
      }
      if (run != _pollRun || !mounted) return;
      if (isPro) {
        _checkoutOpened = false;
        _pollRun++;
        ref.read(authControllerProvider.notifier).refreshMe();
        showSnack(context, 'تم تفعيل عضوية Pro في حسابك.');
        return;
      }
    }
    if (run != _pollRun || !mounted) return;
    _checkoutOpened = false;
    // Only when Stripe said it was paid: a checkout the member left (no return link) promises nothing
    if (_return == ProReturn.success) showSnack(context, proActivatingText);
  }

  Widget _unavailable() => const MessageView(
        key: Key('pro-unavailable'),
        icon: Icons.info_outline_rounded,
        title: proUnavailableText,
      );

  @override
  Widget build(BuildContext context) {
    final payments = ref.watch(appPaymentsProvider);
    final apple = ref.watch(appleIapProvider);
    final me = ref.watch(authControllerProvider).me;
    // No request at all where payments are hidden (test and review accounts)
    final pro = payments ? ref.watch(proStateProvider) : null;
    return Scaffold(
      appBar: AppBar(title: const Text('عضوية Pro')),
      body: pro == null
          ? _unavailable()
          : _opening
          ? const Center(child: CircularProgressIndicator())
          : pro.when(
              // A failed re-check (e.g. while polling after a checkout) keeps the last good state on screen
              skipError: true,
              loading: () => const Center(child: CircularProgressIndicator()),
              // A 404 is a server without Pro
              error: (e, _) => e is ApiException && e.statusCode == 404
                  ? _unavailable()
                  : ErrorView(error: e, onRetry: () => ref.invalidate(proStateProvider)),
              data: (s) => !showPlans(s, payments)
                  ? _unavailable()
                  : RefreshIndicator(
                      onRefresh: () async {
                        ref.invalidate(proStateProvider);
                        if (apple) ref.invalidate(appleProductsProvider);
                        await ref.read(authControllerProvider.notifier).refreshMe();
                      },
                      child: apple && !s.isPro
                          ? _appleProducts(s).when(
                              loading: () => const Center(child: CircularProgressIndicator()),
                              error: (e, _) =>
                                  ErrorView(error: e, onRetry: () => ref.invalidate(appleProductsProvider)),
                              data: (byId) => _content(s, female: me?.isFemale ?? false, apple: true, applePrices: {
                                for (final o in s.offers)
                                  if (byId[o.appleProductId] case final product?) o.id: product.price,
                              }),
                            )
                          : _content(s, female: me?.isFemale ?? false, apple: apple),
                    ),
            ),
    );
  }

  Widget _content(MyProState s, {required bool female, required bool apple, Map<String, String>? applePrices}) =>
      ListView(
        padding: const EdgeInsets.all(16),
        children: [
          ProSection(
            state: s,
            female: female,
            subscribing: _subscribing,
            onSubscribe: _subscribe,
            applePrices: applePrices,
          ),
          if (apple) ...[
            const SizedBox(height: 8),
            Center(
              child: TextButton(
                key: const Key('apple-restore'),
                onPressed: _restoring ? null : _restore,
                child: _restoring
                    ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2))
                    : const Text(appleRestoreLabel),
              ),
            ),
            // Terms of Use and Privacy Policy under the plans, by «استعادة المشتريات» (App Store Guideline 3.1.2)
            const AppleLegalLinks(),
          ],
        ],
      );
}
