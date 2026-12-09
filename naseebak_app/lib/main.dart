import 'dart:async';
import 'dart:io' show Platform;

import 'package:firebase_analytics/firebase_analytics.dart';
import 'package:firebase_core/firebase_core.dart';
import 'package:firebase_crashlytics/firebase_crashlytics.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/date_symbol_data_local.dart';
import 'package:intl/intl.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'core/theme/app_theme.dart';
import 'app/app.dart';
import 'app/providers.dart';
import 'core/analytics/analytics.dart';
import 'core/analytics/crash_filter.dart';
import 'core/push/push_service.dart';
import 'core/routing/website_links.dart';
import 'core/storage/picker_files.dart';
import 'core/storage/token_store.dart';
import 'firebase_options.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  // A link delivered before the router exists is kept for it (core/routing/website_links.dart)
  EarlyLinks.instance.start();
  // Voice notes a killed run left in the temporary folder (nothing records or sends yet)
  unawaited(sweepVoiceFilesAtStart());
  // Designed for phones held upright (also set in AndroidManifest / Info.plist)
  await SystemChrome.setPreferredOrientations([DeviceOrientation.portraitUp]);
  // Edge-to-edge on every Android version, as Android 15+ already forces for apps targeting SDK 35+ (Play Console,
  // 2026-12-09: «Edge-to-edge may not display for all users»): one layout to handle and test everywhere. Screens keep
  // clear of the system bars through Scaffold / SafeArea insets.
  await SystemChrome.setEnabledSystemUIMode(SystemUiMode.edgeToEdge);
  SystemChrome.setSystemUIOverlayStyle(AppSystemBars.onLight);
  await initializeDateFormatting('ar');
  // Western digits everywhere (the date picker and every DateFormat in Arabic)
  DateFormat.useNativeDigitsByDefaultFor('ar', false);
  final prefs = await SharedPreferences.getInstance();
  // A fresh install (iOS keeps the keychain after the app is deleted) never opens the previous member's account
  final tokens = SecureTokenStore();
  await forgetTokenAfterReinstall(prefs, tokens);
  // Push (FCM): Android reads android/app/google-services.json, iOS lib/firebase_options.dart; on failure push is off
  var firebaseReady = false;
  try {
    await Firebase.initializeApp(options: Platform.isIOS ? iosFirebaseOptions : null);
    firebaseReady = true;
    // Crash reports from release builds only (debug errors stay in the console)
    final crashlytics = FirebaseCrashlytics.instance;
    await crashlytics.setCrashlyticsCollectionEnabled(!kDebugMode);
    // Funnel analytics from release builds only (core/analytics/analytics.dart)
    await FirebaseAnalytics.instance.setAnalyticsCollectionEnabled(AppAnalytics.collect);
    // A lost connection is not a crash (core/analytics/crash_filter.dart); everything else is reported as before
    FlutterError.onError = (details) {
      if (isExpectedError(details.exception)) return;
      crashlytics.recordFlutterFatalError(details);
    };
    PlatformDispatcher.instance.onError = (error, stack) {
      if (!isExpectedError(error)) crashlytics.recordError(error, stack, fatal: true);
      return true;
    };
  } catch (e) {
    debugPrint('[push] Firebase not configured: $e');
  }
  runApp(
    ProviderScope(
      overrides: [
        sharedPreferencesProvider.overrideWithValue(prefs),
        tokenStoreProvider.overrideWithValue(tokens),
        firebaseReadyProvider.overrideWithValue(firebaseReady),
      ],
      child: const NaseebakApp(),
    ),
  );
}
