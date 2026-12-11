import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:in_app_purchase_platform_interface/in_app_purchase_platform_interface.dart';
import 'package:naseebak_app/core/auth/auth_controller.dart';
import 'package:naseebak_app/core/storage/token_store.dart';
import 'package:naseebak_app/features/credits/credits_screen.dart';
import 'package:naseebak_app/features/pro/pro_screen.dart';
import 'package:naseebak_app/features/store/apple_store.dart';

import 'helpers/fake_api.dart';
import 'helpers/fake_store_kit.dart';

const _token = '3f2c1a9e-8b7d-4c6e-9f1a-2b3c4d5e6f70';

/// An iPhone member: the server says whether Apple purchases are on ([appleIap]); StoreKit, the server's Pro state
/// and the pages opened outside the app are all fakes the test reads.
class FakeIphone {
  FakeIphone({this.appleIap = true});

  bool appleIap;
  int credits = 3;
  bool isPro = false;
  String? store;
  bool cancelAtPeriodEnd = false;
  bool pastDue = false;

  /// What `POST /api/payments/apple/transactions` answers
  Map<String, dynamic> transactionAnswer = {'status': 'applied'};

  final storeKit = FakeStoreKit()
    ..catalog = {
      'com.naseebak.credits.10': product('com.naseebak.credits.10', price: '4.99 US\$', rawPrice: 4.99),
      'com.naseebak.credits.25': product('com.naseebak.credits.25', price: '9.99 US\$', rawPrice: 9.99),
      'com.naseebak.pro.monthly': product('com.naseebak.pro.monthly', price: '6.99 US\$', rawPrice: 6.99),
      'com.naseebak.pro.yearly': product('com.naseebak.pro.yearly', price: '59.99 US\$', rawPrice: 59.99),
    };
  final opened = <Uri>[];

  Map<String, dynamic> get plans => {
        'country': 'JO',
        'purchasesEnabled': true,
        'offer': {'percent': 20, 'title': 'عرض', 'endsAt': '2026-12-31T00:00:00.000Z'},
        'packages': [
          {
            'id': 'p10',
            'name': 'باقة 10 (+2 هدية)',
            'credits': 10,
            'bonusCredits': 2,
            'price': 3,
            'wasPrice': 4,
            'currency': 'JOD',
            'currencySymbol': 'د.أ',
            'chargeLabel': '4.23\$',
            if (appleIap) 'appleProductId': 'com.naseebak.credits.10',
          },
          {
            'id': 'p25',
            'name': 'باقة 25',
            'credits': 25,
            'price': 6,
            'currency': 'JOD',
            'currencySymbol': 'د.أ',
            if (appleIap) 'appleProductId': 'com.naseebak.credits.25',
          },
          // Apple sells no pack of this size: no product id
          {'id': 'p5', 'name': 'باقة 5', 'credits': 5, 'price': 2, 'currency': 'JOD', 'currencySymbol': 'د.أ'},
        ],
      };

  Map<String, dynamic> get pro => {
        'enabled': true,
        'isPro': isPro,
        'plan': isPro ? 'monthly' : null,
        'renewsAt': isPro ? '2026-12-01T10:00:00.000Z' : null,
        'cancelAtPeriodEnd': cancelAtPeriodEnd,
        'pastDue': pastDue,
        'canBuy': true,
        'store': ?store,
        'offer': {'percent': 20, 'title': 'عرض', 'endsAt': '2026-12-31T00:00:00.000Z'},
        'offers': [
          for (final (id, price, credits) in [('weekly', 1.5, 1), ('monthly', 4, 5), ('yearly', 36, 8)])
            {
              'id': id,
              'price': price,
              'currency': 'JOD',
              'chargeCurrency': 'usd',
              'chargeAmount': (price * 141).round(),
              'credits': credits,
              'bonusCredits': 1,
              // The App Store has no weekly product (not in the fake catalog)
              if (appleIap) 'appleProductId': 'com.naseebak.pro.$id',
            },
        ],
      };

  late final FakeAdapter adapter = FakeAdapter()
    ..handlers['GET /api/mobile/me'] = ((_) => FakeResponse(200, {
          'user': {
            ...meJson(credits: credits),
            'appPayments': true,
            'appleIap': appleIap,
            if (appleIap) 'appleAccountToken': _token,
          },
        }))
    ..handlers['GET /api/payments/plans'] = ((_) => FakeResponse(200, plans))
    ..handlers['GET /api/pro'] = ((_) => FakeResponse(200, pro))
    ..handlers['POST /api/payments/apple/transactions'] = ((_) => FakeResponse(200, transactionAnswer))
    ..on('POST', '/api/payments/checkout',
        const FakeResponse(200, {'checkoutUrl': 'https://checkout.stripe.com/c/pay_cs1', 'paymentId': 'pay1'}))
    ..on('POST', '/api/pro/checkout', const FakeResponse(200, {'url': 'https://checkout.stripe.com/c/pro_cs1'}))
    ..on('POST', '/api/pro/cancel', const FakeResponse(200, {'success': true}))
    ..on('GET', '/api/payments/history', const FakeResponse(200, {'payments': []}))
    ..on('GET', '/api/me/counts', const FakeResponse(200, {'flags': {}}));

  /// A StoreKit transaction for [productId]
  void deliver(String productId, {PurchaseStatus status = PurchaseStatus.purchased}) {
    storeKit.updates.add([
      PurchaseDetails(
        purchaseID: status == PurchaseStatus.pending ? null : '2000000001',
        productID: productId,
        verificationData: PurchaseVerificationData(
          localVerificationData: '{}',
          serverVerificationData: 'jws-1',
          source: 'app_store',
        ),
        transactionDate: '1764806400000',
        status: status,
      )..pendingCompletePurchase = status == PurchaseStatus.purchased,
    ]);
  }
}

Future<ProviderContainer> _signIn(WidgetTester tester, FakeIphone phone) async {
  tester.view.physicalSize = const Size(420, 2400);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.reset);
  final container = ProviderContainer(overrides: [
    ...await testOverrides(phone.adapter, store: MemoryTokenStore('t1')),
    isIOSProvider.overrideWithValue(true),
    storeKitClientProvider.overrideWithValue(phone.storeKit),
    openExternalUrlProvider.overrideWithValue((url) async {
      phone.opened.add(url);
      return true;
    }),
  ]);
  addTearDown(container.dispose);
  container.read(authControllerProvider);
  await tester.pumpWidget(const SizedBox());
  for (var i = 0; i < 50 && !container.read(authControllerProvider).isSignedIn; i++) {
    await tester.pump(const Duration(milliseconds: 10));
  }
  // The app starts the store once Apple purchases are on (app.dart)
  if (container.read(appleIapProvider)) container.read(appleStoreProvider).start();
  return container;
}

Future<void> _pumpCredits(WidgetTester tester, FakeIphone phone) async {
  final container = await _signIn(tester, phone);
  await tester.pumpWidget(UncontrolledProviderScope(
    container: container,
    child: rtlApp(CreditsScreen(openCheckout: (url) async {
      phone.opened.add(url);
      return true;
    })),
  ));
  await tester.pumpAndSettle();
}

Future<void> _pumpPro(WidgetTester tester, FakeIphone phone) async {
  final container = await _signIn(tester, phone);
  await tester.pumpWidget(UncontrolledProviderScope(
    container: container,
    child: rtlApp(ProScreen(openCheckout: (url) async {
      phone.opened.add(url);
      return true;
    })),
  ));
  await tester.pumpAndSettle();
}

/// Lets a delivered transaction be posted and the screen react
Future<void> _settle(WidgetTester tester) async {
  for (var i = 0; i < 10; i++) {
    await tester.pump(const Duration(milliseconds: 50));
  }
}

void main() {
  group('credits on Apple', () {
    testWidgets('packages show the App Store price; a pack Apple does not sell is hidden; no Stripe or sale lines',
        (tester) async {
      final phone = FakeIphone();
      await _pumpCredits(tester, phone);

      expect(find.text('4.99 US\$'), findsOneWidget);
      expect(find.text('9.99 US\$'), findsOneWidget);
      expect(find.byKey(const Key('package-p5')), findsNothing);
      // Stripe's price, struck price, dollar charge, gift and sale banner are not Apple's
      expect(find.textContaining('د.أ'), findsNothing);
      expect(find.textContaining('يُحصَّل'), findsNothing);
      expect(find.textContaining('هدية'), findsNothing);
      expect(find.textContaining('Stripe'), findsNothing);
    });

    testWidgets('«شراء» opens Apple\'s sheet for the pack\'s product, never a Stripe page', (tester) async {
      final phone = FakeIphone();
      await _pumpCredits(tester, phone);

      await tester.tap(find.byKey(const Key('buy-p10')));
      await _settle(tester);

      expect(phone.storeKit.bought.single.param.productDetails.id, 'com.naseebak.credits.10');
      expect(phone.storeKit.bought.single.consumable, isTrue);
      expect(phone.storeKit.bought.single.param.applicationUserName, _token);
      expect(phone.opened, isEmpty);
      expect(phone.adapter.to('POST', '/api/payments/checkout'), isEmpty);
      expect(find.text('بانتظار تأكيد الدفع…'), findsNothing);
    });

    testWidgets('applied: the Stripe path\'s success line with the new balance', (tester) async {
      final phone = FakeIphone();
      await _pumpCredits(tester, phone);

      phone.credits = 13;
      phone.deliver('com.naseebak.credits.10');
      await _settle(tester);

      expect(phone.storeKit.completed, hasLength(1));
      expect(find.text('تم الدفع بنجاح. رصيدك الآن 13.'), findsOneWidget);
    });

    testWidgets('pending: «الشراء بانتظار الموافقة.»', (tester) async {
      final phone = FakeIphone();
      await _pumpCredits(tester, phone);

      phone.deliver('com.naseebak.credits.10', status: PurchaseStatus.pending);
      await _settle(tester);

      expect(find.text('الشراء بانتظار الموافقة.'), findsOneWidget);
    });

    testWidgets('not applied: the server\'s line, or the refund line when it sends none', (tester) async {
      final phone = FakeIphone()..transactionAnswer = {'status': 'not_applied', 'reason': 'NO_PACKAGE'};
      await _pumpCredits(tester, phone);

      phone.deliver('com.naseebak.credits.10');
      await _settle(tester);

      expect(find.text('لم نتمكن من إضافة هذا الشراء إلى حسابك. يمكنك طلب استرداد المبلغ من Apple.'), findsOneWidget);
    });

    testWidgets('Terms of Use and Privacy Policy under the packs open the website pages', (tester) async {
      final phone = FakeIphone();
      await _pumpCredits(tester, phone);

      await tester.tap(find.text('شروط الاستخدام'));
      await tester.pump();
      await tester.tap(find.text('سياسة الخصوصية'));
      await tester.pump();

      expect(phone.opened.map((u) => u.toString()), ['https://naseebak.com/terms', 'https://naseebak.com/privacy']);
    });

    testWidgets('Apple purchases off (server says no): the Stripe packages and checkout as before', (tester) async {
      final phone = FakeIphone(appleIap: false);
      await _pumpCredits(tester, phone);

      expect(find.byKey(const Key('package-p5')), findsOneWidget);
      expect(find.textContaining('4.99 US\$'), findsNothing);
      await tester.tap(find.byKey(const Key('buy-p25')));
      await _settle(tester);

      expect(phone.adapter.to('POST', '/api/payments/checkout'), hasLength(1));
      expect(phone.opened.single.host, 'checkout.stripe.com');
      expect(phone.storeKit.bought, isEmpty);
    });
  });

  group('Pro on Apple', () {
    testWidgets('plans show the App Store price; a plan Apple does not sell is not offered; no sale or dollar line',
        (tester) async {
      final phone = FakeIphone();
      await _pumpPro(tester, phone);

      expect(find.text('6.99 US\$'), findsOneWidget);
      expect(find.byKey(const Key('pro-plan-weekly')), findsNothing);
      expect(find.byKey(const Key('pro-plan-yearly')), findsOneWidget);
      expect(find.textContaining('بالدولار'), findsNothing);
      expect(find.byKey(const Key('pro-gift')), findsNothing);
      expect(find.textContaining('د.أ'), findsNothing);

      await tester.tap(find.byKey(const Key('pro-plan-yearly')));
      await tester.pump();
      expect(find.text('59.99 US\$'), findsOneWidget);
    });

    testWidgets('«اشترك الآن» opens Apple\'s sheet for the plan, never a Stripe page; applied says Pro is on',
        (tester) async {
      final phone = FakeIphone();
      await _pumpPro(tester, phone);

      await tester.tap(find.byKey(const Key('pro-subscribe')));
      await _settle(tester);

      expect(phone.storeKit.bought.single.param.productDetails.id, 'com.naseebak.pro.monthly');
      expect(phone.storeKit.bought.single.consumable, isFalse);
      expect(phone.opened, isEmpty);
      expect(phone.adapter.to('POST', '/api/pro/checkout'), isEmpty);

      phone
        ..isPro = true
        ..store = 'apple';
      phone.deliver('com.naseebak.pro.monthly');
      await _settle(tester);
      await tester.pumpAndSettle();

      expect(find.text('تم تفعيل عضوية Pro في حسابك.'), findsOneWidget);
      expect(find.byKey(const Key('my-pro')), findsOneWidget);
    });

    testWidgets('«استعادة المشتريات»: nothing back from StoreKit says so', (tester) async {
      final phone = FakeIphone();
      await _pumpPro(tester, phone);

      await tester.tap(find.text('استعادة المشتريات'));
      await tester.pump(const Duration(seconds: 4));

      expect(phone.storeKit.restores, 1);
      expect(find.text('لا توجد مشتريات لاستعادتها.'), findsOneWidget);
    });

    testWidgets('Terms of Use and Privacy Policy under the plans, by «استعادة المشتريات», open the website pages',
        (tester) async {
      final phone = FakeIphone();
      await _pumpPro(tester, phone);

      expect(find.byKey(const Key('apple-restore')), findsOneWidget);
      final links = find.byKey(const Key('apple-legal-links'));
      expect(links, findsOneWidget);
      // Below the plans and the restore button
      expect(tester.getTopLeft(links).dy, greaterThan(tester.getTopLeft(find.byKey(const Key('pro-subscribe'))).dy));
      expect(tester.getTopLeft(links).dy, greaterThan(tester.getTopLeft(find.byKey(const Key('apple-restore'))).dy));

      await tester.tap(find.text('شروط الاستخدام'));
      await tester.pump();
      await tester.tap(find.text('سياسة الخصوصية'));
      await tester.pump();

      expect(phone.opened.map((u) => u.toString()), ['https://naseebak.com/terms', 'https://naseebak.com/privacy']);
    });

    testWidgets('an Apple Pro manages it in Apple\'s settings: no cancel or resume button', (tester) async {
      final phone = FakeIphone()
        ..isPro = true
        ..store = 'apple';
      await _pumpPro(tester, phone);

      expect(find.byKey(const Key('pro-cancel')), findsNothing);
      expect(find.byKey(const Key('pro-resume')), findsNothing);
      await tester.tap(find.text('إدارة الاشتراك من إعدادات Apple'));
      await tester.pump();

      expect(phone.opened.single.toString(), 'https://apps.apple.com/account/subscriptions');
    });

    testWidgets('an Apple Pro whose renewal is off: still the Apple link, no resume', (tester) async {
      final phone = FakeIphone()
        ..isPro = true
        ..store = 'apple'
        ..cancelAtPeriodEnd = true;
      await _pumpPro(tester, phone);

      expect(find.byKey(const Key('pro-resume')), findsNothing);
      expect(find.text('إدارة الاشتراك من إعدادات Apple'), findsOneWidget);
    });

    testWidgets('an Apple Pro whose renewal failed: the Apple payment line, no card wording', (tester) async {
      final phone = FakeIphone()
        ..isPro = true
        ..store = 'apple'
        ..pastDue = true;
      await _pumpPro(tester, phone);

      expect(find.text('تعذّر تجديد اشتراك Pro عبر Apple. حدّث طريقة الدفع في إعدادات Apple.'), findsOneWidget);
      expect(find.descendant(of: find.byKey(const Key('pro-past-due')), matching: find.textContaining('بطاقتك')), findsNothing);
    });

    testWidgets('a Stripe Pro whose renewal failed keeps the card line', (tester) async {
      final phone = FakeIphone()
        ..isPro = true
        ..store = 'stripe'
        ..pastDue = true;
      await _pumpPro(tester, phone);

      expect(find.descendant(of: find.byKey(const Key('pro-past-due')), matching: find.textContaining('بطاقتك')), findsOneWidget);
    });

    testWidgets('a Stripe Pro on the same iPhone keeps cancel', (tester) async {
      final phone = FakeIphone()
        ..isPro = true
        ..store = 'stripe';
      await _pumpPro(tester, phone);

      expect(find.byKey(const Key('pro-cancel')), findsOneWidget);
      expect(find.text('إدارة الاشتراك من إعدادات Apple'), findsNothing);
    });

    testWidgets('Apple purchases off: the Stripe plans and checkout as before, no restore', (tester) async {
      final phone = FakeIphone(appleIap: false);
      await _pumpPro(tester, phone);

      expect(find.byKey(const Key('pro-plan-weekly')), findsOneWidget);
      expect(find.text('استعادة المشتريات'), findsNothing);
      expect(find.byKey(const Key('apple-legal-links')), findsNothing);
      await tester.tap(find.byKey(const Key('pro-subscribe')));
      await _settle(tester);

      expect(phone.adapter.to('POST', '/api/pro/checkout'), hasLength(1));
      expect(phone.storeKit.bought, isEmpty);
    });
  });
}
