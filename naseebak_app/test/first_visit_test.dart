// «ابدأ نصيبك» (switch first_visit_flow) and the refund wording (switch interest_refund, `noInterestRefund`).
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:naseebak_app/core/auth/auth_controller.dart';
import 'package:naseebak_app/core/network/api_exception.dart';
import 'package:naseebak_app/core/push/push_permission.dart';
import 'package:naseebak_app/core/routing/router.dart';
import 'package:naseebak_app/core/storage/token_store.dart';
import 'package:naseebak_app/features/auth/me.dart';
import 'package:naseebak_app/features/credits/credits_screen.dart' show creditRefundNote;
import 'package:naseebak_app/features/discovery/interest_sheet.dart';
import 'package:naseebak_app/features/discovery/suggestion_models.dart';
import 'package:naseebak_app/features/home/counts.dart';
import 'package:naseebak_app/features/onboarding/first_visit.dart';
import 'package:naseebak_app/features/onboarding/first_visit_screen.dart';

import 'helpers/fake_api.dart';

Future<void> pumpFor(WidgetTester tester, [int steps = 20]) async {
  for (var i = 0; i < steps; i++) {
    await tester.pump(const Duration(milliseconds: 50));
  }
}

Map<String, dynamic> cardJson(String id, {bool likedYou = false, String? activity, String kind = 'mutual'}) => {
      'kind': kind,
      'id': id,
      'compatibilityScore': 70,
      'reason': 'يوافق ما تبحث عنه',
      'likedYou': likedYou,
      'activity': ?activity,
      'candidate': {'id': 'c-$id', 'firstName': 'اسم-$id', 'age': 30, 'city': 'عمّان'},
    };

FeedItem item(String id, {bool likedYou = false, String? activity, String kind = 'mutual'}) =>
    FeedItem.fromJson(cardJson(id, likedYou: likedYou, activity: activity, kind: kind));

void main() {
  group('cards: order and de-duplication', () {
    test('liked first, then active, then the rest; server order kept inside each group', () {
      final interested = [item('l1', likedYou: true), item('l2', likedYou: true, activity: 'نشط اليوم')];
      final fresh = [
        item('n1'),
        item('n2', activity: 'نشط اليوم'),
        item('l1', likedYou: true), // on both tabs: kept once, the first
        item('n3', activity: ''),
        item('legacy', kind: 'legacy_suggestion'),
        item('n4', activity: 'نشطة هذا الأسبوع'),
      ];
      final ids = firstVisitCards(interested, fresh).map((e) => e.id).toList();
      expect(ids, ['l1', 'l2', 'n2', 'n4', 'n1', 'n3']);
    });

    test('nothing at all: an empty list', () {
      expect(firstVisitCards(const [], const []), isEmpty);
    });
  });

  group('step transitions', () {
    final cards = [item('a'), item('b', likedYou: true)];
    test('the intro stays the intro', () {
      expect(firstVisitView(step: FirstVisitStep.intro, cards: const [], balance: 0, freeReplyOn: false),
          FirstVisitStep.intro);
    });
    test('still loading: the cards step (spinner)', () {
      expect(firstVisitView(step: FirstVisitStep.cards, cards: null, balance: 0, freeReplyOn: false),
          FirstVisitStep.cards);
    });
    test('out of cards → notifications', () {
      expect(firstVisitView(step: FirstVisitStep.cards, cards: const [], balance: 5, freeReplyOn: false),
          FirstVisitStep.notify);
    });
    test('0 credits on a paid card → notifications', () {
      expect(firstVisitView(step: FirstVisitStep.cards, cards: cards, balance: 0, freeReplyOn: true),
          FirstVisitStep.notify);
    });
    test('0 credits but the current card is a free reply → stays on the cards', () {
      final liked = [item('b', likedYou: true), item('a')];
      expect(firstVisitView(step: FirstVisitStep.cards, cards: liked, balance: 0, freeReplyOn: true),
          FirstVisitStep.cards);
      // The free reply switch off: no free reply
      expect(firstVisitView(step: FirstVisitStep.cards, cards: liked, balance: 0, freeReplyOn: false),
          FirstVisitStep.notify);
    });
  });

  group('copy', () {
    test('refund line follows noInterestRefund', () {
      expect(interestRefundLine(noRefund: true), 'لا يُسترجع الرصيد إن لم يكتمل التوافق. التوافق والطلبات والمحادثة بعده مجانية.');
      expect(interestRefundLine(noRefund: false),
          'يعود الرصيد إذا انتهت مدة الاقتراح دون ردّ من الطرف الآخر. التوافق والطلبات والمحادثة بعده مجانية.');
      expect(creditRefundNote(noRefund: true), contains('لا يُسترجع'));
      expect(creditRefundNote(noRefund: false), contains('يُعاد الرصيد'));
      expect(creditsSlideText(noRefund: true, viewerFemale: false), isNot(contains('يعود الرصيد')));
      expect(creditsSlideText(noRefund: false, viewerFemale: false), contains('ويعود الرصيد إذا انتهت مدة الاقتراح (7 أيام)'));
      expect(creditsSlideText(noRefund: false, viewerFemale: true), contains('ليصلكِ الرد أسرع'));
    });

    test('Arabic counts', () {
      expect(freeCreditsTitle(1, viewerFemale: false), 'معك رصيد واحد مجاني');
      expect(freeCreditsTitle(2, viewerFemale: true), 'معكِ رصيدان مجانيان');
      expect(freeCreditsTitle(3, viewerFemale: false), 'معك 3 أرصدة مجانية');
      expect(freeCreditsTitle(12, viewerFemale: false), 'معك 12 رصيداً مجانياً');
      expect(freeCreditsTitle(0, viewerFemale: false), 'كيف يعمل الرصيد');
      expect(creditsLeftChip(1), 'باقي رصيد واحد');
      expect(creditsLeftChip(2), 'باقي رصيدان');
      expect(creditsLeftChip(5), 'باقي 5 أرصدة');
      expect(creditsLeftChip(11), 'باقي 11 رصيداً');
      expect(notifyText(1, viewerFemale: false), startsWith('أبديت اهتمامك بـشخص واحد.'));
      expect(notifyText(2, viewerFemale: true), startsWith('أبديتِ اهتمامكِ بـشخصين.'));
      expect(notifyText(4, viewerFemale: false), startsWith('أبديت اهتمامك بـ4 أشخاص.'));
      expect(notifyTitle(0, viewerFemale: false), 'لا يفوتك أي توافق');
      expect(creditsLeftChip(0), 'باقي 0 رصيداً');
      expect(notifyTitle(1, viewerFemale: true), 'أحسنتِ، بدأت رحلتكِ');
    });

    test('the line above the card', () {
      expect(deckLine(item('a', likedYou: true), viewerFemale: true), 'أبدى اهتمامه بكِ: «مهتم» منكِ يعني توافقاً فورياً');
      expect(deckLine(item('a', likedYou: true), viewerFemale: false), 'أبدت اهتمامها بك: «مهتم» منك يعني توافقاً فورياً');
      expect(deckLine(item('a'), viewerFemale: false), 'اقرأ الملف وقرّر: «مهتم» أو «لا»');
      expect(deckLine(item('a'), viewerFemale: true), 'اقرئي الملف وقرّري: «مهتم» أو «لا»');
    });
  });

  group('older servers: missing flags are false', () {
    test('counts and suggestions meta', () {
      final flags = CycleFlags.fromJson(const {'creditOnInterest': true});
      expect(flags.noInterestRefund, isFalse);
      expect(flags.firstVisitFlow, isFalse);
      expect(CycleFlags.fromJson(const {'noInterestRefund': true, 'firstVisitFlow': true}).firstVisitFlow, isTrue);
      expect(SuggestionsMeta.fromJson(const {'mutualView': true}).noInterestRefund, isFalse);
      expect(SuggestionsMeta.fromJson(const {'noInterestRefund': true}).noInterestRefund, isTrue);
    });
  });

  group('router after the setup', () {
    AuthState signedIn() => AuthState(AuthStatus.signedIn, me: Me.fromJson(meJson()));
    test('with the flow pending: /start; otherwise home exactly as before', () {
      expect(guardRedirect(location: '/onboarding', countryCode: 'JO', auth: signedIn(), firstVisit: true), firstVisitPath);
      expect(guardRedirect(location: '/onboarding', countryCode: 'JO', auth: signedIn()), '/home');
      // Only the setup's exit: a launch (splash) goes home
      expect(guardRedirect(location: '/splash', countryCode: 'JO', auth: signedIn(), firstVisit: true), '/home');
      expect(guardRedirect(location: firstVisitPath, countryCode: 'JO', auth: signedIn()), isNull);
    });
  });

  test('a 4xx the sheet cannot fix means the card closed', () {
    ApiException e(int status, ApiErrorKind kind, [String? code]) =>
        ApiException(kind: kind, message: 'x', statusCode: status, code: code);
    expect(interestCardClosed(e(409, ApiErrorKind.conflict)), isTrue);
    expect(interestCardClosed(e(404, ApiErrorKind.notFound)), isTrue);
    expect(interestCardClosed(e(400, ApiErrorKind.invalid, 'PREFERENCE_REQUIRED')), isFalse);
    expect(interestCardClosed(e(409, ApiErrorKind.conflict, 'GUARDIAN_REQUIRED')), isFalse);
    expect(interestCardClosed(e(402, ApiErrorKind.noCredits, 'NO_CREDITS')), isFalse);
    expect(interestCardClosed(e(500, ApiErrorKind.server)), isFalse);
    expect(interestCardClosed(e(429, ApiErrorKind.rateLimited)), isFalse);
  });

  group('the «مهتم» sheet credit line', () {
    Future<void> open(WidgetTester tester, {required bool noRefund}) async {
      await tester.pumpWidget(rtlApp(Builder(
        builder: (context) => TextButton(
          onPressed: () => InterestSheet.show(
            context,
            InterestSheet(
              firstName: 'هدى',
              chatAvailable: true,
              creditOnInterest: true,
              credits: 3,
              guardianConsented: true,
              noRefund: noRefund,
              onSubmit: (_, _) async => const DecisionResult(match: false),
            ),
          ),
          child: const Text('open'),
        ),
      )));
      await tester.tap(find.text('open'));
      await tester.pumpAndSettle();
    }

    testWidgets('refund on (flag false or missing): today\'s line', (tester) async {
      await open(tester, noRefund: false);
      expect(find.textContaining('يعود الرصيد إذا انتهت مدة الاقتراح'), findsOneWidget);
      expect(find.textContaining('لا يُسترجع'), findsNothing);
    });

    testWidgets('noInterestRefund: never refunded', (tester) async {
      await open(tester, noRefund: true);
      expect(find.textContaining('لا يُسترجع الرصيد إن لم يكتمل التوافق'), findsOneWidget);
      expect(find.textContaining('يعود الرصيد'), findsNothing);
    });
  });

  group('«ابدأ نصيبك» screen', () {
    late FakeAdapter adapter;

    Future<ProviderContainer> pump(
      WidgetTester tester, {
      int credits = 3,
      bool freeReply = false,
      bool noRefund = false,
      bool interestPaywall = false,
      List<Map<String, dynamic>> interested = const [],
      List<Map<String, dynamic>> fresh = const [],
    }) async {
      // A small phone: nothing may overflow
      tester.view.physicalSize = const Size(360, 640);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      adapter = FakeAdapter()
        ..on('GET', '/api/mobile/me', FakeResponse(200, {'user': {...meJson(credits: credits), 'gender': 'MALE'}}))
        ..on('GET', '/api/me/counts', FakeResponse(200, {
          'flags': {
            'introRequests': true,
            'chat': true,
            'mutualSuggestions': true,
            'creditOnInterest': true,
            'freeInterestReply': freeReply,
            'noInterestRefund': noRefund,
            'firstVisitFlow': true,
          },
          'credits': credits,
          'guardian': {'exists': true, 'consented': true},
          'interestPaywall': interestPaywall,
        }));
      adapter.handlers['GET /api/suggestions/feed'] = (r) {
        final list = r.queryParameters['tab'] == 'interested' ? interested : fresh;
        return FakeResponse(200, {'items': list, 'page': 1, 'total': list.length, 'totalPages': 1});
      };
      final container = ProviderContainer(overrides: [
        ...await testOverrides(adapter, store: MemoryTokenStore('t1')),
        pushAllowedProvider.overrideWith((ref) async => null),
      ]);
      addTearDown(container.dispose);
      container.read(authControllerProvider);
      await tester.pumpWidget(const SizedBox());
      for (var i = 0; i < 50 && !container.read(authControllerProvider).isSignedIn; i++) {
        await tester.pump(const Duration(milliseconds: 10));
      }
      final router = GoRouter(initialLocation: firstVisitPath, routes: [
        GoRoute(path: firstVisitPath, builder: (_, _) => const FirstVisitScreen()),
        GoRoute(path: '/home', builder: (_, _) => const Scaffold(body: Text('home-page'))),
        GoRoute(path: '/credits', builder: (_, _) => const Scaffold(body: Text('credits-page'))),
        GoRoute(path: '/chats/:id', builder: (_, s) => Scaffold(body: Text('chat-${s.pathParameters['id']}'))),
        GoRoute(path: '/matches/:id', builder: (_, s) => Scaffold(body: Text('match-${s.pathParameters['id']}'))),
      ]);
      addTearDown(router.dispose);
      await tester.pumpWidget(UncontrolledProviderScope(container: container, child: rtlRouterApp(router)));
      await pumpFor(tester);
      return container;
    }

    Future<void> skipIntro(WidgetTester tester) async {
      await tester.tap(find.byKey(const Key('first-visit-skip')));
      await pumpFor(tester);
    }

    testWidgets('slides: next, the credits slide, then the cards; loads both tabs with the top-up', (tester) async {
      await pump(tester, credits: 3, fresh: [cardJson('n1')]);
      expect(find.text('اقتراحات تناسبك'), findsOneWidget);
      await tester.tap(find.byKey(const Key('first-visit-next')));
      await pumpFor(tester);
      expect(find.text('توافق متبادل'), findsOneWidget);
      await tester.tap(find.byKey(const Key('first-visit-next')));
      await pumpFor(tester);
      expect(find.text('معك 3 أرصدة مجانية'), findsOneWidget);
      expect(find.textContaining('ويعود الرصيد'), findsOneWidget);
      expect(find.text('ابدأ باقتراحاتك'), findsOneWidget);
      expect(find.byKey(const Key('first-visit-skip')), findsNothing);
      await tester.tap(find.byKey(const Key('first-visit-next')));
      await pumpFor(tester);
      expect(find.byKey(const Key('first-visit-yes')), findsOneWidget);
      expect(find.text('باقي 3 أرصدة'), findsOneWidget);
      final feeds = adapter.to('GET', '/api/suggestions/feed');
      expect(feeds.map((r) => r.queryParameters['tab']).toSet(), {'interested', 'new'});
      expect(feeds.firstWhere((r) => r.queryParameters['tab'] == 'new').queryParameters['topup'], 1);
    });

    testWidgets('no refund: the credits slide has no refund sentence', (tester) async {
      await pump(tester, noRefund: true);
      await tester.tap(find.byKey(const Key('first-visit-next')));
      await pumpFor(tester);
      await tester.tap(find.byKey(const Key('first-visit-next')));
      await pumpFor(tester);
      expect(find.textContaining('يعود الرصيد'), findsNothing);
    });

    for (final where in ['intro', 'cards', 'notify']) {
      testWidgets('«لاحقاً» reaches home from the $where step', (tester) async {
        await pump(tester, fresh: where == 'cards' ? [cardJson('n1')] : const []);
        if (where != 'intro') await skipIntro(tester);
        if (where == 'notify') expect(find.byKey(const Key('first-visit-notify')), findsOneWidget);
        await tester.tap(find.byKey(const Key('first-visit-later')));
        await pumpFor(tester);
        expect(find.text('home-page'), findsOneWidget);
      });
    }

    testWidgets('«لا» posts the answer and shows the next card; out of cards → notifications', (tester) async {
      await pump(tester, interested: [cardJson('l1', likedYou: true)], fresh: [cardJson('n1'), cardJson('l1', likedYou: true)]);
      adapter.on('POST', '/api/suggestions/l1/decide', const FakeResponse(200, {'match': false}));
      // A failed «لا»: said, and still the next card
      adapter.on('POST', '/api/suggestions/n1/decide', const FakeResponse(500, {'error': 'خطأ'}));
      await skipIntro(tester);
      expect(find.text('اسم-l1، 30'), findsOneWidget);
      // Said once, in the line above the card (no pill on the card, like the website)
      expect(find.textContaining('أبدت اهتمامها بك'), findsOneWidget);
      await tester.tap(find.byKey(const Key('first-visit-no')));
      await pumpFor(tester);
      final body = adapter.to('POST', '/api/suggestions/l1/decide').single.data as Map;
      expect(body['interested'], isFalse);
      expect(find.text('اسم-n1، 30'), findsOneWidget);
      expect(find.text('اقرأ الملف وقرّر: «مهتم» أو «لا»'), findsOneWidget);
      await tester.tap(find.byKey(const Key('first-visit-no')));
      await pumpFor(tester);
      expect(find.text('تعذّر حفظ قرارك، يمكنك المحاولة مرة أخرى'), findsOneWidget);
      expect(find.byKey(const Key('first-visit-notify')), findsOneWidget);
      expect(find.text('لا يفوتك أي توافق'), findsOneWidget);
      expect(find.text('خطوة أخيرة: فعّل الإشعارات'), findsOneWidget);
    });

    testWidgets('0 credits: straight to notifications, with the recharge button when the paywall is on', (tester) async {
      await pump(tester, credits: 0, interestPaywall: true, fresh: [cardJson('n1')]);
      await skipIntro(tester);
      expect(find.byKey(const Key('first-visit-notify')), findsOneWidget);
      expect(find.byKey(const Key('first-visit-recharge')), findsOneWidget);
      await tester.tap(find.byKey(const Key('first-visit-recharge')));
      await pumpFor(tester);
      expect(find.text('credits-page'), findsOneWidget);
    });

    testWidgets('0 credits with a free reply: the liked card stays answerable, the next paid one ends it', (tester) async {
      await pump(tester, credits: 0, freeReply: true, interested: [cardJson('l1', likedYou: true)], fresh: [cardJson('n1')]);
      adapter.on('POST', '/api/suggestions/l1/decide', const FakeResponse(200, {'match': false}));
      await skipIntro(tester);
      expect(find.byKey(const Key('first-visit-yes')), findsOneWidget);
      await tester.tap(find.byKey(const Key('first-visit-yes')));
      await pumpFor(tester);
      expect(find.byKey(const Key('free-reply-note')), findsOneWidget);
      await tester.tap(find.byKey(const Key('pref-chat')));
      await pumpFor(tester, 5);
      await tester.tap(find.byKey(const Key('send-interest')));
      await pumpFor(tester);
      // n1 costs a credit and the balance is 0: notifications, one «مهتم» sent
      expect(find.byKey(const Key('first-visit-notify')), findsOneWidget);
      expect(find.text('أحسنت، بدأت رحلتك'), findsOneWidget);
    });

    testWidgets('«مهتم» → match with a chat: the banner opens that chat; the balance follows creditsLeft', (tester) async {
      final container = await pump(tester, credits: 3, fresh: [cardJson('n1'), cardJson('n2')]);
      adapter.on('POST', '/api/suggestions/n1/decide',
          const FakeResponse(200, {'match': true, 'matchId': 'm1', 'intro': 'CHAT', 'conversationId': 'c9', 'creditsLeft': 2}));
      await skipIntro(tester);
      await tester.tap(find.byKey(const Key('first-visit-yes')));
      await pumpFor(tester);
      expect(find.textContaining('يعود الرصيد إذا انتهت مدة الاقتراح'), findsOneWidget);
      await tester.tap(find.byKey(const Key('pref-chat')));
      await pumpFor(tester, 5);
      await tester.tap(find.byKey(const Key('send-interest')));
      await pumpFor(tester);
      final body = adapter.to('POST', '/api/suggestions/n1/decide').single.data as Map;
      expect(body['interested'], isTrue);
      expect(body['introPreference'], 'CHAT');
      expect(find.text('توافق متبادل مع اسم-n1!'), findsOneWidget);
      expect(find.text('المحادثة مفتوحة الآن.'), findsOneWidget);
      expect(find.text('باقي رصيدان'), findsOneWidget);
      expect(container.read(authControllerProvider).me?.credits, 2);
      expect(tester.getSize(find.byKey(const Key('first-visit-match'))).height, lessThan(160));
      expect(find.text('اسم-n2، 30'), findsOneWidget);
      await tester.tap(find.byKey(const Key('first-visit-match-open')));
      await pumpFor(tester);
      expect(find.text('chat-c9'), findsOneWidget);
    });

    testWidgets('a card closed meanwhile (409): the sheet closes and the next card shows', (tester) async {
      await pump(tester, credits: 3, fresh: [cardJson('n1'), cardJson('n2')]);
      adapter.on('POST', '/api/suggestions/n1/decide', const FakeResponse(409, {'error': 'انتهى الاقتراح'}));
      await skipIntro(tester);
      await tester.tap(find.byKey(const Key('first-visit-yes')));
      await pumpFor(tester);
      await tester.tap(find.byKey(const Key('pref-chat')));
      await pumpFor(tester, 5);
      await tester.tap(find.byKey(const Key('send-interest')));
      await pumpFor(tester);
      expect(find.byKey(const Key('send-interest')), findsNothing);
      expect(find.text('اسم-n2، 30'), findsOneWidget);
    });

    testWidgets('GUARDIAN_REQUIRED stays inside the sheet', (tester) async {
      await pump(tester, credits: 3, fresh: [cardJson('n1')]);
      adapter.on('POST', '/api/suggestions/n1/decide',
          const FakeResponse(409, {'error': 'أضف بيانات وليّ الأمر أولاً', 'code': 'GUARDIAN_REQUIRED'}));
      await skipIntro(tester);
      await tester.tap(find.byKey(const Key('first-visit-yes')));
      await pumpFor(tester);
      await tester.tap(find.byKey(const Key('pref-family')));
      await pumpFor(tester, 5);
      await tester.tap(find.byKey(const Key('send-interest')));
      await pumpFor(tester);
      expect(find.byKey(const Key('interest-error')), findsOneWidget);
      expect(find.byKey(const Key('send-interest')), findsOneWidget);
    });
  });
}
