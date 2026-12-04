import 'dart:async';
import 'dart:io' show Platform;

import 'package:flutter/services.dart' show PlatformException;
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:in_app_purchase/in_app_purchase.dart';

import '../../core/auth/auth_controller.dart';
import '../../core/network/api_exception.dart';
import '../credits/credits_repository.dart';
import '../home/counts.dart';
import '../pro/pro_repository.dart';

/// Shown when the server keeps a paid transaction off the account and sends no line of its own
const appleNotAppliedMessage = 'لم نتمكن من إضافة هذا الشراء إلى حسابك. يمكنك طلب استرداد المبلغ من Apple.';

/// What became of a purchase, for the screen that started it (and any screen showing the balance or Pro)
sealed class AppleStoreEvent {
  const AppleStoreEvent();
}

/// The server credited the purchase or granted Pro
class Applied extends AppleStoreEvent {
  const Applied(this.productId);
  final String productId;
}

/// The server had it already (a re-delivered or restored transaction)
class Already extends AppleStoreEvent {
  const Already(this.productId);
  final String productId;
}

/// Paid, but the server will not apply it (e.g. Pro tied to another member); [message] is the Arabic line to show
class NotApplied extends AppleStoreEvent {
  const NotApplied(this.message);
  final String message;
}

/// Waiting for approval (Ask to Buy, a payment check): StoreKit delivers it later
class Pending extends AppleStoreEvent {
  const Pending();
}

class Cancelled extends AppleStoreEvent {
  const Cancelled();
}

/// The purchase could not be completed now; a paid transaction stays unfinished and comes back from StoreKit
class Failed extends AppleStoreEvent {
  const Failed(this.message);
  final String message;
}

/// The part of `InAppPurchase` the app uses, so tests can stand in for StoreKit
abstract class StoreKitClient {
  Stream<List<PurchaseDetails>> get purchaseStream;
  Future<ProductDetailsResponse> queryProductDetails(Set<String> ids);
  Future<bool> buyConsumable({required PurchaseParam purchaseParam});
  Future<bool> buyNonConsumable({required PurchaseParam purchaseParam});
  Future<void> completePurchase(PurchaseDetails purchase);
  Future<void> restorePurchases();
}

/// The real StoreKit, through `in_app_purchase` (StoreKit 2 is the plugin's default since in_app_purchase_storekit
/// 0.4: `serverVerificationData` is the transaction's signed JWS). `InAppPurchase.instance` is only touched on use,
/// so Android never reaches it.
class InAppPurchaseClient implements StoreKitClient {
  InAppPurchase get _iap => InAppPurchase.instance;

  @override
  Stream<List<PurchaseDetails>> get purchaseStream => _iap.purchaseStream;

  @override
  Future<ProductDetailsResponse> queryProductDetails(Set<String> ids) => _iap.queryProductDetails(ids);

  @override
  Future<bool> buyConsumable({required PurchaseParam purchaseParam}) =>
      _iap.buyConsumable(purchaseParam: purchaseParam);

  @override
  Future<bool> buyNonConsumable({required PurchaseParam purchaseParam}) =>
      _iap.buyNonConsumable(purchaseParam: purchaseParam);

  @override
  Future<void> completePurchase(PurchaseDetails purchase) => _iap.completePurchase(purchase);

  @override
  Future<void> restorePurchases() => _iap.restorePurchases();
}

/// Credits and Pro bought from the App Store. Each paid transaction goes to the server first; StoreKit is told it
/// is finished only once the server answered 200 (applied, already, or not applied). On any other answer or a
/// network failure it stays unfinished, and StoreKit hands it back on the next launch.
class AppleStore {
  AppleStore({
    required StoreKitClient client,
    required Future<AppleTransactionResult> Function(String jws) postTransaction,
    required String? Function() accountToken,
    required void Function() onApplied,
  })  : _client = client,
        _post = postTransaction,
        _accountToken = accountToken,
        _onApplied = onApplied;

  final StoreKitClient _client;
  final Future<AppleTransactionResult> Function(String jws) _post;
  final String? Function() _accountToken;
  final void Function() _onApplied;

  final _events = StreamController<AppleStoreEvent>.broadcast();
  StreamSubscription<List<PurchaseDetails>>? _purchases;

  /// Transactions being posted now (one delivered twice is posted once)
  final _posting = <String>{};

  Stream<AppleStoreEvent> get events => _events.stream;

  /// Listens to StoreKit (signed in with Apple purchases on). Listening also lets StoreKit deliver the transactions
  /// left unfinished.
  void start() {
    _purchases ??= _client.purchaseStream.listen(
      (list) {
        for (final p in list) {
          unawaited(_handle(p));
        }
      },
      onError: (Object _) => _emit(const Failed(ApiException.genericMessage)),
    );
  }

  /// Stops listening (signed out, or Apple purchases turned off)
  void stop() {
    _purchases?.cancel();
    _purchases = null;
  }

  void dispose() {
    stop();
    _events.close();
  }

  /// The App Store's details of the products it knows among [ids], by product id
  Future<Map<String, ProductDetails>> products(Set<String> ids) async {
    final res = await _client.queryProductDetails(ids);
    return {for (final p in res.productDetails) p.id: p};
  }

  /// Opens Apple's purchase sheet; the outcome comes on [events]. The member's account token goes along as
  /// StoreKit's appAccountToken, so the server can tell whose purchase it is.
  Future<void> buy(ProductDetails product, {required bool consumable}) async {
    final param = PurchaseParam(productDetails: product, applicationUserName: _accountToken());
    try {
      if (consumable) {
        await _client.buyConsumable(purchaseParam: param);
      } else {
        await _client.buyNonConsumable(purchaseParam: param);
      }
    } on PlatformException {
      _emit(const Failed(ApiException.genericMessage));
    }
  }

  /// Asks StoreKit for the member's current subscriptions again; they come on the purchase stream as restored.
  /// Consumables are never restored by Apple.
  Future<void> restore() async {
    try {
      await _client.restorePurchases();
    } on PlatformException {
      _emit(const Failed(ApiException.genericMessage));
    }
  }

  Future<void> _handle(PurchaseDetails p) async {
    switch (p.status) {
      case PurchaseStatus.pending:
        _emit(const Pending());
      case PurchaseStatus.canceled:
        _emit(const Cancelled());
        await _finishQuietly(p);
      case PurchaseStatus.error:
        _emit(Failed(p.error?.message ?? ApiException.genericMessage));
        await _finishQuietly(p);
      case PurchaseStatus.purchased:
      case PurchaseStatus.restored:
        await _deliver(p);
    }
  }

  Future<void> _deliver(PurchaseDetails p) async {
    final jws = p.verificationData.serverVerificationData;
    final key = p.purchaseID ?? jws;
    if (!_posting.add(key)) return;
    final AppleTransactionResult result;
    try {
      result = await _post(jws);
    } catch (e) {
      // 400 / 403 / 503 / offline: never finished here, StoreKit delivers it again
      _emit(Failed(ApiException.messageOf(e)));
      return;
    } finally {
      _posting.remove(key);
    }
    await _finishQuietly(p);
    switch (result.status) {
      case 'applied':
        _emit(Applied(p.productID));
        _onApplied();
      case 'already':
        _emit(Already(p.productID));
        _onApplied();
      default:
        _emit(NotApplied(result.message ?? appleNotAppliedMessage));
    }
  }

  /// Finishes a transaction StoreKit still holds open; a failure leaves it to come back, which the server answers
  /// with `already`
  Future<void> _finishQuietly(PurchaseDetails p) async {
    if (!p.pendingCompletePurchase) return;
    try {
      await _client.completePurchase(p);
    } catch (_) {}
  }

  void _emit(AppleStoreEvent e) {
    if (!_events.isClosed) _events.add(e);
  }
}

/// Overridden in tests
final isIOSProvider = Provider<bool>((ref) => Platform.isIOS);

/// Buying goes through Apple in-app purchase (never Stripe): the iPhone app, for a member the server lets in
final appleIapProvider = Provider<bool>(
  (ref) => ref.watch(isIOSProvider) && ref.watch(authControllerProvider.select((s) => s.me?.appleIap ?? false)),
);

/// Overridden in tests with a fake StoreKit
final storeKitClientProvider = Provider<StoreKitClient>((ref) => InAppPurchaseClient());

final appleStoreProvider = Provider<AppleStore>((ref) {
  final store = AppleStore(
    client: ref.watch(storeKitClientProvider),
    // Read on use: the store keeps listening across rebuilds of the session's other providers
    postTransaction: (jws) => ref.read(creditsRepositoryProvider).postAppleTransaction(jws),
    accountToken: () => ref.read(authControllerProvider).me?.appleAccountToken,
    onApplied: () {
      ref.invalidate(countsProvider);
      ref.invalidate(proStateProvider);
      ref.read(authControllerProvider.notifier).refreshMe();
    },
  );
  ref.onDispose(store.dispose);
  return store;
});
