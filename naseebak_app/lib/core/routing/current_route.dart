import 'package:go_router/go_router.dart';

/// The top screen's state, or null while the router has no route yet (cold start, a push or link handled before the
/// first route). `GoRouter.state` reads the last match and throws `Bad state: No element` then (Crashlytics,
/// `RouteMatchList.last`). Same answer as `router.state` otherwise (a pushed screen's own address, not the base one).
GoRouterState? currentRouteState(GoRouter router) =>
    router.routerDelegate.currentConfiguration.isEmpty ? null : router.state;

/// The address on screen ('/chats/abc?x=1'), or null with no route yet
Uri? currentRouteUri(GoRouter router) => currentRouteState(router)?.uri;

/// The path on screen ('/chats/abc'), or null with no route yet
String? currentRoutePath(GoRouter router) => currentRouteUri(router)?.path;

/// The matched route pattern ('/chats/:id'), or null with no route yet
String? currentRoutePattern(GoRouter router) => currentRouteState(router)?.fullPath;
