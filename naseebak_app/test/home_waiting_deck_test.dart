// Home «مهتمون بك» as a deck (switch home_waiting_deck, the website's HomeWaitingDeck): one card at a time with
// «لا» / «مهتم», people seen recently first, the match banner staying after the last card.
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:naseebak_app/core/auth/auth_controller.dart';
import 'package:naseebak_app/core/push/push_permission.dart';
import 'package:naseebak_app/core/storage/token_store.dart';
import 'package:naseebak_app/features/home/counts.dart';
import 'package:naseebak_app/features/home/home_screen.dart';
import 'package:naseebak_app/features/home/widgets/home_waiting_deck.dart';

import 'helpers/fake_api.dart';

Future<void> pumpFor(WidgetTester tester, [int steps = 20]) async {
  for (var i = 0; i < steps; i++) {
    await tester.pump(const Duration(milliseconds: 50));
  }
}

Map<String, dynamic> person(String id, {String? activity}) => {
      'kind': 'mutual',
      'id': id,
      'compatibilityScore': 80,
      'reason': 'يوافق ما تبحثين عنه',
      'likedYou': true,
      'activity': ?activity,
      'candidate': {'id': 'u$id', 'firstName': 'اسم-$id', 'age': 30, 'city': 'عمّان'},
    };

void main() {
  late FakeAdapter adapter;

  Future<ProviderContainer> pump(
    WidgetTester tester, {
    required List<Map<String, dynamic>> interested,
    int credits = 3,
    bool freeReply = true,
    FakeResponse? interestedResponse,
  }) async {
    tester.view.physicalSize = const Size(360, 640);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    adapter = FakeAdapter()
      ..on('GET', '/api/mobile/me', FakeResponse(200, {'user': {...meJson(credits: credits), 'gender': 'FEMALE'}}))
      ..on('GET', '/api/me/counts', FakeResponse(200, {
        'flags': {
          'introRequests': true,
          'chat': true,
          'mutualSuggestions': true,
          'creditOnInterest': true,
          'freeInterestReply': freeReply,
          'homeWaitingDeck': true,
        },
        'credits': credits,
        'guardian': {'exists': true, 'consented': true},
      }));
    adapter.handlers['GET /api/suggestions/feed'] = (r) => r.queryParameters['tab'] == 'interested'
        ? (interestedResponse ?? FakeResponse(200, {'items': interested, 'page': 1, 'totalPages': 1, 'total': interested.length}))
        : const FakeResponse(200, {'items': [], 'page': 1, 'totalPages': 1, 'total': 0});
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
    final router = GoRouter(initialLocation: '/home', routes: [
      GoRoute(
        path: '/home',
        builder: (_, _) => Scaffold(
          body: Consumer(builder: (context, ref, _) {
            final counts = ref.watch(countsProvider).valueOrNull;
            if (counts == null) return const SizedBox();
            return ListView(
              padding: const EdgeInsets.all(16),
              children: [
                HomeWaitingDeck(
                  items: ref.watch(homeInterestedProvider),
                  counts: counts,
                  female: true,
                  onRetry: () => ref.invalidate(homeInterestedProvider),
                ),
              ],
            );
          }),
        ),
      ),
      GoRoute(path: '/chats/:id', builder: (_, s) => Scaffold(body: Text('chat-${s.pathParameters['id']}'))),
      GoRoute(path: '/suggestions', builder: (_, _) => const Scaffold(body: Text('suggestions-page'))),
    ]);
    addTearDown(router.dispose);
    await tester.pumpWidget(UncontrolledProviderScope(container: container, child: rtlRouterApp(router)));
    await pumpFor(tester);
    return container;
  }

  test('older servers: homeWaitingDeck missing is false', () {
    expect(CycleFlags.fromJson(const {'creditOnInterest': true}).homeWaitingDeck, isFalse);
    expect(CycleFlags.fromJson(const {'homeWaitingDeck': true}).homeWaitingDeck, isTrue);
  });

  testWidgets('one card at a time in the server\'s order (all liked: same as the website), «1 من N»; «لا» shows the next', (tester) async {
    await pump(tester, interested: [person('a'), person('b', activity: 'نشط اليوم'), person('c')]);
    expect(find.byKey(const Key('home-waiting-deck')), findsOneWidget);
    expect(find.text('1 من 3'), findsOneWidget);
    expect(find.text('اسم-a، 30'), findsOneWidget);
    expect(find.text('اسم-b، 30'), findsNothing);
    // The other person's gender: «أبدى اهتمامه» to a woman
    expect(find.text('أبدى اهتمامه بكِ: «مهتم» منكِ يعني توافقاً فورياً'), findsOneWidget);
    adapter.on('POST', '/api/suggestions/a/decide', const FakeResponse(200, {'match': false}));
    await tester.ensureVisible(find.byKey(const Key('home-deck-no')));
    await tester.tap(find.byKey(const Key('home-deck-no')));
    await pumpFor(tester);
    expect((adapter.to('POST', '/api/suggestions/a/decide').single.data as Map)['interested'], isFalse);
    expect(find.text('1 من 2'), findsOneWidget);
    expect(find.text('اسم-b، 30'), findsOneWidget);
  });

  testWidgets('«مهتم» (free reply) → match: the banner opens the chat and stays after the last card', (tester) async {
    await pump(tester, interested: [person('a')], credits: 0);
    adapter.on('POST', '/api/suggestions/a/decide',
        const FakeResponse(200, {'match': true, 'matchId': 'm1', 'intro': 'CHAT', 'conversationId': 'c7', 'creditsLeft': 0}));
    expect(find.byKey(const Key('home-deck-count')), findsNothing);
    await tester.ensureVisible(find.byKey(const Key('home-deck-yes')));
    await tester.tap(find.byKey(const Key('home-deck-yes')));
    await pumpFor(tester);
    expect(find.byKey(const Key('free-reply-note')), findsOneWidget);
    await tester.tap(find.byKey(const Key('pref-chat')));
    await pumpFor(tester, 5);
    await tester.tap(find.byKey(const Key('send-interest')));
    await pumpFor(tester);
    expect(find.text('توافق متبادل مع اسم-a!'), findsOneWidget);
    expect(find.byKey(const Key('home-deck-yes')), findsNothing);
    await tester.tap(find.byKey(const Key('home-deck-match-open')));
    await pumpFor(tester);
    expect(find.text('chat-c7'), findsOneWidget);
  });

  testWidgets('0 credits, no free reply, no paywall: «مهتم» waits, «لا» stays free', (tester) async {
    await pump(tester, interested: [person('a')], credits: 0, freeReply: false);
    final yes = tester.widget<ButtonStyleButton>(find.byKey(const Key('home-deck-yes')));
    final no = tester.widget<ButtonStyleButton>(find.byKey(const Key('home-deck-no')));
    expect(yes.onPressed, isNull);
    expect(no.onPressed, isNotNull);
  });

  testWidgets('nobody waiting: nothing on home; a failed load: the retry row', (tester) async {
    await pump(tester, interested: const []);
    expect(find.byKey(const Key('home-waiting-deck')), findsNothing);
  });

  testWidgets('a failed load says so with a retry', (tester) async {
    await pump(tester, interested: const [], interestedResponse: const FakeResponse(500, {'error': 'خطأ'}));
    expect(find.byKey(const Key('home-interested-error')), findsOneWidget);
  });
}
