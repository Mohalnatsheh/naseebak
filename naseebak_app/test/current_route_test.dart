// Crashlytics: `Bad state: No element` in go_router's RouteMatchList.last. `GoRouter.state` throws while the router
// has no route yet (cold start, a push or link handled first); the app reads the current route through
// current_route.dart instead.
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:naseebak_app/core/routing/current_route.dart';

void main() {
  GoRouter router() => GoRouter(initialLocation: '/a', routes: [
        GoRoute(path: '/a', builder: (_, _) => const Text('a')),
        GoRoute(path: '/chats/:id', builder: (_, s) => Text('chat ${s.pathParameters['id']}')),
      ]);

  test('no route yet: GoRouter.state throws, the helpers say null', () {
    final r = router();
    addTearDown(r.dispose);
    expect(() => r.state, throwsStateError);
    expect(currentRouteUri(r), isNull);
    expect(currentRoutePath(r), isNull);
    expect(currentRoutePattern(r), isNull);
  });

  testWidgets('once a screen shows: the address and the route pattern', (tester) async {
    final r = router();
    addTearDown(r.dispose);
    await tester.pumpWidget(MaterialApp.router(routerConfig: r));
    await tester.pumpAndSettle();
    expect(currentRoutePath(r), '/a');
    r.push('/chats/c1');
    await tester.pumpAndSettle();
    expect(currentRouteUri(r).toString(), '/chats/c1');
    expect(currentRoutePattern(r), '/chats/:id');
  });
}
