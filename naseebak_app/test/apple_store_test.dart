import 'package:flutter/services.dart' show PlatformException;
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:in_app_purchase_platform_interface/in_app_purchase_platform_interface.dart';
import 'package:in_app_purchase_storekit/in_app_purchase_storekit.dart' show SK2PurchaseDetails;
import 'package:naseebak_app/core/network/api_exception.dart';
import 'package:naseebak_app/core/storage/token_store.dart';
import 'package:naseebak_app/features/auth/me.dart';
import 'package:naseebak_app/features/credits/credits_repository.dart';
import 'package:naseebak_app/features/pro/pro_repository.dart';
import 'package:naseebak_app/features/store/apple_store.dart';

import 'helpers/fake_api.dart';
import 'helpers/fake_store_kit.dart';

const accountToken = '3f2c1a9e-8b7d-4c6e-9f1a-2b3c4d5e6f70';

PurchaseDetails purchase(PurchaseStatus status, {String id = '2000000001', String productId = 'com.naseebak.credits.10'}) =>
    PurchaseDetails(
      purchaseID: status == PurchaseStatus.pending ? null : id,
      productID: productId,
      verificationData: PurchaseVerificationData(
        localVerificationData: '{}',
        serverVerificationData: 'jws-$id',
        source: 'app_store',
      ),
      transactionDate: '1764806400000',
      status: status,
    )..pendingCompletePurchase = status == PurchaseStatus.purchased || status == PurchaseStatus.restored;

class Harness {
  Harness(this.container, this.adapter, this.storeKit);
  final ProviderContainer container;
  final FakeAdapter adapter;
  final FakeStoreKit storeKit;

  AppleStore get store => container.read(appleStoreProvider);
}

Future<Harness> signedIn({FakeResponse? answer, bool appleIap = true, bool iOS = true}) async {
  final adapter = FakeAdapter()
    ..on(
      'GET',
      '/api/mobile/me',
      FakeResponse(200, {
        'user': {...meJson(), 'appleIap': appleIap, if (appleIap) 'appleAccountToken': accountToken},
      }),
    );
  if (answer != null) adapter.on('POST', '/api/payments/apple/transactions', answer);
  final storeKit = FakeStoreKit();
  final container = ProviderContainer(
    overrides: [
      ...await testOverrides(adapter, store: MemoryTokenStore('t1')),
      storeKitClientProvider.overrideWithValue(storeKit),
      isIOSProvider.overrideWithValue(iOS),
    ],
  );
  addTearDown(container.dispose);
  await settled(container);
  return Harness(container, adapter, storeKit);
}

/// A store on [h]'s StoreKit with a 20 ms restore window, restoring
Future<int?> restoreQuickly(Harness h) {
  final store = AppleStore(
    client: h.storeKit,
    postTransaction: (jws) async => const AppleTransactionResult(status: 'already'),
    accountToken: () => accountToken,
    onApplied: () {},
    restoreWindow: const Duration(milliseconds: 20),
  )..start();
  addTearDown(store.dispose);
  return store.restore();
}

/// Lets the post and the follow-up reads finish
Future<void> drain() => Future<void>.delayed(const Duration(milliseconds: 30));

void main() {
  group('me', () {
    test('appleIap defaults to false and carries no token', () {
      final me = Me.fromJson(meJson());
      expect(me.appleIap, isFalse);
      expect(me.appleAccountToken, isNull);
    });

    test('appleIap and the account token are read, and kept by copyWith', () {
      final me = Me.fromJson({...meJson(), 'appleIap': true, 'appleAccountToken': accountToken});
      expect(me.appleIap, isTrue);
      expect(me.appleAccountToken, accountToken);
      final next = me.copyWith(credits: 3);
      expect(next.appleIap, isTrue);
      expect(next.appleAccountToken, accountToken);
    });
  });

  group('models', () {
    test('a credit package reads its Apple product id (absent elsewhere)', () {
      expect(CreditPackage.fromJson({'id': 'p1', 'appleProductId': 'com.naseebak.credits.10'}).appleProductId,
          'com.naseebak.credits.10');
      expect(CreditPackage.fromJson({'id': 'p1'}).appleProductId, isNull);
    });

    test('a Pro offer reads its Apple product id, the state its store', () {
      final s = MyProState.fromJson({
        'store': 'apple',
        'offers': [
          {'id': 'monthly', 'appleProductId': 'com.naseebak.pro.monthly'},
        ],
      });
      expect(s.store, 'apple');
      expect(s.offers.single.appleProductId, 'com.naseebak.pro.monthly');
      final old = MyProState.fromJson({
        'offers': [
          {'id': 'monthly'},
        ],
      });
      expect(old.store, isNull);
      expect(old.offers.single.appleProductId, isNull);
    });
  });

  group('appleIapProvider', () {
    test('on for an iPhone with appleIap', () async {
      final h = await signedIn();
      expect(h.container.read(appleIapProvider), isTrue);
    });

    test('off when the server says no', () async {
      final h = await signedIn(appleIap: false);
      expect(h.container.read(appleIapProvider), isFalse);
    });

    test('off on any other platform, whatever the server says', () async {
      final h = await signedIn(iOS: false);
      expect(h.container.read(appleIapProvider), isFalse);
    });
  });

  group('transactions', () {
    test('200 applied: posts the JWS, finishes once, says Applied and re-reads me', () async {
      final h = await signedIn(answer: const FakeResponse(200, {'status': 'applied'}));
      final events = <AppleStoreEvent>[];
      h.store.events.listen(events.add);
      h.store.start();
      final meReads = h.adapter.to('GET', '/api/mobile/me').length;

      h.storeKit.updates.add([purchase(PurchaseStatus.purchased)]);
      await drain();

      final posts = h.adapter.to('POST', '/api/payments/apple/transactions');
      expect(posts, hasLength(1));
      expect(posts.single.data, {'jws': 'jws-2000000001'});
      expect(h.storeKit.completed, hasLength(1));
      expect(events.single, isA<Applied>().having((e) => e.productId, 'productId', 'com.naseebak.credits.10'));
      expect(h.adapter.to('GET', '/api/mobile/me').length, greaterThan(meReads));
    });

    test('200 already: finished, Already', () async {
      final h = await signedIn(answer: const FakeResponse(200, {'status': 'already'}));
      final events = <AppleStoreEvent>[];
      h.store.events.listen(events.add);
      h.store.start();

      h.storeKit.updates.add([purchase(PurchaseStatus.restored, productId: 'com.naseebak.pro.monthly')]);
      await drain();

      expect(h.storeKit.completed, hasLength(1));
      expect(events.single, isA<Already>().having((e) => e.productId, 'productId', 'com.naseebak.pro.monthly'));
    });

    test('200 not_applied: finished, NotApplied with the server message', () async {
      const message = 'هذا الاشتراك مرتبط بحساب آخر في نصيبك.';
      final h = await signedIn(
        answer: const FakeResponse(200, {'status': 'not_applied', 'reason': 'OTHER_ACCOUNT', 'message': message}),
      );
      final events = <AppleStoreEvent>[];
      h.store.events.listen(events.add);
      h.store.start();

      h.storeKit.updates.add([purchase(PurchaseStatus.purchased)]);
      await drain();

      expect(h.storeKit.completed, hasLength(1));
      expect(events.single, isA<NotApplied>().having((e) => e.message, 'message', message));
    });

    for (final (status, code) in [(400, 'INVALID_TRANSACTION'), (403, 'APPLE_IAP_DISABLED'), (503, 'TRY_AGAIN')]) {
      test('$status $code: kept unfinished, Failed', () async {
        final h = await signedIn(answer: FakeResponse(status, {'error': 'تعذّر', 'code': code}));
        final events = <AppleStoreEvent>[];
        h.store.events.listen(events.add);
        h.store.start();

        h.storeKit.updates.add([purchase(PurchaseStatus.purchased)]);
        await drain();

        expect(h.adapter.to('POST', '/api/payments/apple/transactions'), hasLength(1));
        expect(h.storeKit.completed, isEmpty);
        expect(events.single, isA<Failed>());
      });
    }

    for (final body in [
      <String, dynamic>{'status': 'granted'},
      <String, dynamic>{},
    ]) {
      test('200 with an unknown status ($body): kept unfinished, Failed', () async {
        final h = await signedIn(answer: FakeResponse(200, body));
        final events = <AppleStoreEvent>[];
        h.store.events.listen(events.add);
        h.store.start();

        h.storeKit.updates.add([purchase(PurchaseStatus.purchased)]);
        await drain();

        expect(h.storeKit.completed, isEmpty);
        expect(events.single, isA<Failed>());
      });
    }

    SK2PurchaseDetails sk2(String? token) => SK2PurchaseDetails(
          productID: 'com.naseebak.pro.monthly',
          purchaseID: '2000000009',
          verificationData: PurchaseVerificationData(
            localVerificationData: '{}',
            serverVerificationData: 'jws-2000000009',
            source: 'app_store',
          ),
          transactionDate: '1764806400000',
          status: PurchaseStatus.purchased,
          appAccountToken: token,
        );

    test('a transaction bought for another account is not posted, left unfinished, and says so', () async {
      final h = await signedIn(answer: const FakeResponse(200, {'status': 'applied'}));
      final events = <AppleStoreEvent>[];
      h.store.events.listen(events.add);
      h.store.start();

      h.storeKit.updates.add([sk2('11111111-2222-4333-8444-555555555555')]);
      await drain();

      expect(h.adapter.to('POST', '/api/payments/apple/transactions'), isEmpty);
      expect(h.storeKit.completed, isEmpty);
      expect(events.single, isA<NotApplied>().having((e) => e.message, 'message', appleOtherAccountMessage));
    });

    test('the member\'s own token (StoreKit upper case) or no token: posted as usual', () async {
      final h = await signedIn(answer: const FakeResponse(200, {'status': 'applied'}));
      h.store.start();

      h.storeKit.updates.add([sk2(accountToken.toUpperCase())]);
      await drain();
      h.storeKit.updates.add([sk2(null)]);
      await drain();

      expect(h.adapter.to('POST', '/api/payments/apple/transactions'), hasLength(2));
      expect(h.storeKit.completed, hasLength(2));
    });

    test('network failure: kept unfinished', () async {
      final h = await signedIn(answer: const FakeResponse.network());
      h.store.start();

      h.storeKit.updates.add([purchase(PurchaseStatus.purchased)]);
      await drain();

      expect(h.storeKit.completed, isEmpty);
    });

    test('pending: Pending, nothing posted or finished', () async {
      final h = await signedIn(answer: const FakeResponse(200, {'status': 'applied'}));
      final events = <AppleStoreEvent>[];
      h.store.events.listen(events.add);
      h.store.start();

      h.storeKit.updates.add([purchase(PurchaseStatus.pending)]);
      await drain();

      expect(h.adapter.to('POST', '/api/payments/apple/transactions'), isEmpty);
      expect(h.storeKit.completed, isEmpty);
      expect(events.single, isA<Pending>());
    });

    test('cancelled: Cancelled, nothing posted', () async {
      final h = await signedIn(answer: const FakeResponse(200, {'status': 'applied'}));
      final events = <AppleStoreEvent>[];
      h.store.events.listen(events.add);
      h.store.start();

      h.storeKit.updates.add([purchase(PurchaseStatus.canceled)..pendingCompletePurchase = false]);
      await drain();

      expect(h.adapter.to('POST', '/api/payments/apple/transactions'), isEmpty);
      expect(events.single, isA<Cancelled>());
    });

    test('stopped: purchases are no longer handled', () async {
      final h = await signedIn(answer: const FakeResponse(200, {'status': 'applied'}));
      h.store.start();
      h.store.stop();

      h.storeKit.updates.add([purchase(PurchaseStatus.purchased)]);
      await drain();

      expect(h.adapter.to('POST', '/api/payments/apple/transactions'), isEmpty);
    });
  });

  group('buying', () {
    test('passes the account token as the application user name', () async {
      final h = await signedIn();
      await h.store.buy(product('com.naseebak.credits.10'), consumable: true);
      await h.store.buy(product('com.naseebak.pro.monthly'), consumable: false);

      expect(h.storeKit.bought.map((b) => b.consumable), [true, false]);
      expect(h.storeKit.bought.map((b) => b.param.applicationUserName), [accountToken, accountToken]);
    });

    test('products: only the ones the App Store knows', () async {
      final h = await signedIn();
      h.storeKit.catalog = {'com.naseebak.credits.10': product('com.naseebak.credits.10')};
      final found = await h.store.products({'com.naseebak.credits.10', 'com.naseebak.credits.25'});
      expect(found.keys, ['com.naseebak.credits.10']);
    });

    test('restore asks StoreKit and answers 0 when nothing came back', () async {
      final h = await signedIn();
      final restored = await restoreQuickly(h);
      expect(h.storeKit.restores, 1);
      expect(restored, 0);
    });

    test('an unfinished transaction of the same product: Failed with the wait line, and StoreKit is asked to deliver again', () async {
      final h = await signedIn(answer: const FakeResponse(200, {'status': 'already'}));
      final events = <AppleStoreEvent>[];
      h.store.events.listen(events.add);
      h.store.start();
      // The restore re-sends the unfinished subscription, which is posted and finished as usual
      h.storeKit.onRestore = () => h.storeKit.updates.add([
            purchase(PurchaseStatus.restored, productId: 'com.naseebak.pro.monthly'),
          ]);
      h.storeKit.buyError = PlatformException(code: storeKitDuplicateProductCode, message: 'pending transaction');
      await h.store.buy(product('com.naseebak.pro.monthly'), consumable: false);
      await drain();

      expect(h.storeKit.bought, isEmpty);
      expect(h.storeKit.restores, 1);
      expect(events.first, isA<Failed>());
      expect((events.first as Failed).message, 'لديك عملية شراء سابقة قيد الإتمام. يُرجى المحاولة مرة أخرى بعد قليل.');
      expect(events.whereType<Already>().map((e) => e.productId), ['com.naseebak.pro.monthly']);
      expect(h.storeKit.completed, hasLength(1));
    });

    test('any other StoreKit refusal: the generic Failed line, no restore', () async {
      final h = await signedIn();
      final events = <AppleStoreEvent>[];
      h.store.events.listen(events.add);
      h.storeKit.buyError = PlatformException(code: 'storekit2_failed_to_fetch_product');
      await h.store.buy(product('com.naseebak.credits.10'), consumable: true);
      await pumpEventQueue();

      expect(h.storeKit.restores, 0);
      expect(events, [isA<Failed>().having((e) => e.message, 'message', ApiException.genericMessage)]);
    });

    test('restore counts the transactions StoreKit gave back', () async {
      final h = await signedIn();
      h.storeKit.onRestore = () => h.storeKit.updates.add([
            purchase(PurchaseStatus.restored, productId: 'com.naseebak.pro.monthly'),
          ]);
      expect(await restoreQuickly(h), 1);
    });
  });
}
