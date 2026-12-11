# CLAUDE.md — Naseebak mobile app (نصيبك)

Flutter app (Android + iPhone) for **naseebak.com**. It talks to the **same Next.js API as the website** and shows
what the server returns: matches, credits, privacy and limits are decided on the server. Setup, run commands, test
accounts and troubleshooting are in `README.md`; the website/server rules are in `../CLAUDE.md` (read
`../docs/reference/countries-and-app.md` before changing anything that touches the API).

## Where the code lives (two repos — keep them identical)

- **Main copy:** `~/Documents/EvoKey-Projects/naseebak/naseebak_app/` inside the website repo
  (`github.com/Mohalnatsheh/naseebak` + GitLab `main`, which production deploys from). Work here.
- **Mirror:** `~/Documents/EvoKey-Projects/naseebak_app/` = `github.com/Mohalnatsheh/naseebak_app`
  (`main` and `feature/fcm-push`). After an app change, copy the changed files over and push
  (`git push git@github.com:Mohalnatsheh/naseebak_app.git HEAD:main HEAD:feature/fcm-push`; the https remote has no
  saved login). In step with this copy since 2026-11-11 (mirror `e84b6e6` = main `f39e9a3`); find what to copy with
  `git diff --name-only <last synced main commit>..HEAD -- naseebak_app`.
- `~/Desktop/Evokey-APPS/Naseebak/naseebak` is an old website checkout — never work there.

## Before you change anything: does it need a store release?

Most product changes are **server-only** and reach the app at once (no new version): what a list contains and in which
order, limits, prices, texts that come from the API, notices and pushes, popups (Admin → Popup Alerts), the force-update
and maintenance switches, «Payments in the app». A change needs a **new app version** only when the app itself decides
something. Known cases:

- **Locks decided in the app:** «مهتم» is disabled at 0 credits on the phone (`_outOfCredits` in
  `features/discovery/suggestions_screen.dart`, `interestDisabled`). Since 1.0.1 a card that liked you stays usable at 0
  while `flags.freeInterestReply` is on (`_freeReply`). After 1.2.1 (built 2026-11-11, not released): with `interestPaywall` of
  `/api/me/counts` true (switch `interest_paywall`, on in production since 2026-11-11; a member who can buy) and `appPaymentsProvider` on, «مهتم» stays
  enabled at 0 and opens `RechargeSheet` («انتهى رصيدك» → `/credits`).
- New screens, new fields the app must send, analytics events, push channel or deep-link changes.

Tell the owner which kind a change is before building it; on 2026-11-04 they parked a feature because its app part
needed a release.

## Rules

- **Design tokens** live in `core/theme/app_theme.dart` (same names as the website's `@theme`): `AppColors` (gold text
  is `goldText`, never `gold` on a light background), the Cairo scale `AppText` (display, title, headline, body, label,
  caption; nothing under 12), `AppRadius`, `AppSpace`, `AppMotion` (every animation off with
  `MediaQuery.disableAnimations`). Feature code never writes a raw `fontSize:` (`test/design_kit_test.dart`).
  Shared pieces (one avatar with the veil and the chat's time arc, the match seal, line-art empty states, press shrink,
  card skeletons) are in `shared/widgets/brand_kit.dart`. No faces, ever. The website uses the same names and rules:
  `../docs/reference/design-system.md`.
- **No opacity layers in animations (QA A-L10):** an `Opacity` / `FadeTransition` / `AnimatedOpacity` between 0 and 1
  makes Impeller log «SetInheritedOpacity should never be called…» every frame. Fade with `AlphaFade`
  (`shared/widgets/alpha_fade.dart`, a colour filter that scales alpha and drops itself at 1 while keeping the subtree)
  or put the alpha in the colours (text, shadows, fills).
- **Badges by meaning** (`BadgeTone`): red act now (requests), gold good news, navy counts. The «الاقتراحات» tab shows who
  said «مهتم» in gold when any, else the new cards in navy (`suggestionsBadgeOf`, same rule as the website).
- **Never test against production by accident.** Every build defaults to `https://naseebak.com`; local runs need
  `--dart-define=API_BASE_URL=http://10.0.2.2:3020` (emulator) and a local backend (see README).
- **Parity with the website:** the app covers every member page. Form lists and options come from
  `GET /api/countries/{code}` (`lists` + `options`) — add an option on the server, never only in the app.
- **Arabic, RTL, gendered copy:** member-facing text follows the member's gender (`home/gendered_copy.dart`).
- **Notices are push + bell.** The app never sends SMS. The server's narrowed notice SMS (match or «مهتم», only to
  members with no push for 14 days, `sms_notices_enabled`) is decided on the server: see `../CLAUDE.md`.
- **Links from the server** open only as https / mailto / tel (`isSafeExternalLink` in `shared/widgets/common.dart`);
  store links also `itms-apps` / `market`; checkout only https.
- **Privacy:** chats and a match's photos are `SecureArea`s (`core/privacy/screen_privacy.dart`): Android
  `FLAG_SECURE`, iOS blur while recording. Analytics never sends ids in screen names (route patterns only).
- `flutter analyze` must stay at 0 issues and `flutter test` green (fake Dio adapter, no network).
- **After any `await` in a State**, check `mounted` before `setState`/`ref`/`context`, or take
  `ProviderScope.containerOf(context, listen: false)` before the request when a refresh must still happen. Leaving a
  screen mid-request crashed 1.0.0 («Cannot use "ref" after the widget was disposed», «Null check operator» in release).
  Test it with `FakeAdapter.hold` (`test/leave_mid_request_test.dart`).
- **No Hero animations:** a `FloatingActionButton` needs `heroTag: null` (its default Hero crashed between two support
  screens, `RenderBox was not laid out`).
- **Sign-in code wording** («عبر واتساب» / «برسالة نصية») follows the country's `otpChannel` from `GET /api/countries`
  (`Country.otpByWhatsapp`, since 1.2.0; Saudi Arabia and Lebanon "whatsapp"). An older server sends none: Saudi =
  WhatsApp, the others SMS. Builds before 1.2.0 decide it from the country code (Saudi only).
- **«المذهب» (1.2.0, Lebanon only):** asked only when the country detail's `options` carries `sect` (setup step 2 after
  religiosity, required; profile edit; partner `prefSect` + «شرط أساسي» `sect` when `options.prefSect` is there). Cards
  show `sect` when the payload has one (the server sends null for «أفضّل عدم الذكر»); female labels «سنية» / «شيعية».
- **«الديانة» (next app version, not released):** no switch in the app; it follows the server's lists. Asked only when the
  country detail's `options` carries `religion` (setup step 2, required; profile edit, a change goes to review) and
  `prefReligion` (setup step 3 and preferences, with the two hints). A Christian (shown or stored religion) never sees
  hijab/niqab, beard, «المذهب» or their preferences and «شروط أساسية» (`shared/religion.dart`). Cards show `religion`
  only when it differs from mine (`viewerReligionProvider`, read from `/api/profile` only when a card carries a
  religion, since `/api/mobile/me` and `/api/profile/dealbreakers` don't carry it); the full profile always. «ملفي»
  shows «الديانة» and «الديانة لدى الشريك» when `counts.religionEnabled`. Old servers: nothing shown, nothing sent.
- **Pro priority line (1.2.0):** the plans screen lists «أولوية في الاقتراحات» like the website (text only; Pro never touches suggestions yet).

## Integrations

- **Push:** Firebase project `naseebak-app`, FCM direct send to Firebase Installation IDs registered with
  `POST /api/mobile/push` (`core/push/push_service.dart`), Android channel `naseebak_default`. iOS needs the APNs `.p8`
  from Apple team `4S958MQTCR` in Firebase. Logout removes the device first.
- **Analytics (Firebase / GA4):** `core/analytics/analytics.dart`, release builds only (`--dart-define=ANALYTICS_DEBUG=true`
  + `adb shell setprop debug.firebase.analytics.app com.naseebak.naseebakApp` for DebugView). Member id + gender +
  country, screen views by route pattern, funnel events: `otp_requested`, `otp_verified`, `sign_up`, `login`,
  `invite_code_applied|failed`, `setup_step_completed`, `setup_completed`, `interest_sent`, `suggestion_declined`,
  `match_created`, `chat_request_sent`, `family_request_sent`, `intro_request_answered`, `chat_started`,
  `begin_checkout`. **No `purchase` event yet** (owner: not now). The website and both apps send to one GA property
  (558342209), so Realtime counts web + app together.
- **Every request** sends `X-App-Platform: android|ios` (`core/network/api_client.dart`, added 2026-11-04, not yet in a
  store build) for the admin «Active by device» card; older builds are told apart by their push device.
- **Website links (App Links / Universal Links):** naseebak.com `/dashboard`, `/dashboard/*` and `/register` open the
  app (`core/routing/website_links.dart`). A link while the app is ready opens like a notice tap over the current
  screen (`WebsiteLinkObserver` in `router.dart`; the screen already on top, e.g. `/pro` on a Stripe return, is never
  opened twice); a link that opens the app (splash, sign-in) waits in one slot (newest wins) and is pushed over home.
  Android (`MainActivity`, `singleTask`): a handled link is dropped from the activity's intent, so a recreation after
  process death or a relaunch from recents never replays it (QA H1, 2026-11-10). Android: verified since 2026-11-04 (Play signing + upload key in
  `/.well-known/assetlinks.json`, from Admin → Settings → «Mobile app»). iPhone: works once the App Store build is live.
- **Payments:** credits are bought with **Stripe** in the phone's browser (`launchUrl` external), not Google/Apple
  billing — the owner's choice, known store-review risk. The app polls `GET /api/payments/{id}/status` when it comes
  back; Stripe returns to `naseebak.com/payments/return` («العودة إلى التطبيق» on Android opens `/dashboard/payments`).
  «Payments in the app» (`mobile_payments_enabled`) is ON since 2026-11-04; review/test accounts (`EXTRA_TEST_PHONES`)
  never see Stripe payments. Exception since 1.6.0: an iPhone account listed in the server's `APPLE_IAP_PHONES` (still
  only the review account on 2026-12-12, although 1.6 is live on the App Store since 2026-12-11) buys credits and Pro with Apple In-App Purchase instead (next paragraph);
  App Review rejected 1.5 under Guideline 3.1.1 for the missing In-App Purchase.
- **Apple in-app purchase (1.6.0+11, 2026-12-04):** on iPhone, credits and Pro are bought with StoreKit, never Stripe. Gate: the server's `APPLE_IAP_PHONES` (comma list, `*` = everyone) AND the app's `X-App-Platform: ios` header; `/api/mobile/me` sends `appleIap` (and `appleAccountToken`, the UUID the purchase is tied to). With `appleIap` on the app never shows a Stripe buy button; without it (Android, website, a number not listed) every Stripe path is unchanged. Product ids: consumables `com.naseebak.credits.10|25|50`, subscriptions `com.naseebak.pro.weekly|monthly|yearly` (one group); `/api/payments/plans` and `/api/pro` add `appleProductId` per offer, and an offer Apple doesn't sell is hidden. All StoreKit code is `lib/features/store/apple_store.dart` (`in_app_purchase_storekit` + `in_app_purchase_platform_interface` since 1.7.1, `InAppPurchaseStoreKitPlatform.registerPlatform()` on first use; purchase stream started when `appleIap` turns on): a purchase is posted to `POST /api/payments/apple/transactions` and `completePurchase` is called **only after a server 200** (applied, already, or the server's own refusal); a network failure leaves it unfinished and StoreKit redelivers it. Pending shows «الشراء بانتظار الموافقة.», a purchase the server can't apply shows its line or the refund line. «استعادة المشتريات» (credits and Pro screens) restores and posts what comes back (`already` is fine; nothing back says «لا توجد مشتريات لاستعادتها.»). An Apple Pro has no cancel or resume button: «إدارة الاشتراك من إعدادات Apple» opens `appleSubscriptionsUrl`; its past-due banner talks about Apple's payment settings, not the card (`state.store == 'apple'`). **Test locally:** `ios/Products.storekit` (six products, USD $3.99 / 7.99 / 13.99 and $1.99 / 5.99 / 49.99) is the Runner scheme's StoreKit configuration, so run the app **from Xcode** (open `ios/Runner.xcworkspace`, Run on a simulator): `flutter run` and `flutter build` launch without the scheme setting and StoreKit then finds no products. The file is in the project but not in Copy Bundle Resources (it must never ship). Server side: `APPLE_IAP_PHONES=<your number> APPLE_IAP_XCODE=true ALLOW_BUILTIN_TEST_PHONES=true` (Xcode-signed transactions are accepted only when `NODE_ENV !== "production"`), then `pnpm db:push`. Debug > StoreKit > Manage Transactions in Xcode shows, refunds or expires test purchases. The Apple paths of the Pro and credits screens show «شروط الاستخدام · سياسة الخصوصية» (`AppleLegalLinks`, `Env.productionUrl` + `/terms`, `/privacy`; App Store Guideline 3.1.2). StoreKit's `storekit_duplicate_product_object` (an unfinished transaction of the same product) shows «لديك عملية شراء سابقة قيد الإتمام. يُرجى المحاولة مرة أخرى بعد قليل.» and asks StoreKit to restore. Android: **never depend on `in_app_purchase` (the umbrella) or `in_app_purchase_android`**: they bring Google Play Billing, whose `ProxyBillingActivity` crashed Android (NPE in `onCreate`, Crashlytics 2026-12) although Android never buys through Google. Since 1.7.1 the Android release classpath and merged manifest have no billing; the `tools:node="remove"` for `com.android.vending.BILLING` in `AndroidManifest.xml` stays as a guard. Check both after plugin changes (`./gradlew :app:dependencies --configuration releaseRuntimeClasspath | grep billingclient`).
- **Pro membership (1.1.0):** `lib/features/pro/` (repository, `ProScreen`, plans card, «اشتراكي», badge). Pro has
  its own screen «عضوية Pro» at route `/pro` (`pro_screen.dart`, the website's `/dashboard/pro`; owner, 2026-11-10);
  the credits screen keeps packages + history and one small «عضوية Pro» link card (`ProLinkCard`), and «حسابي» has an
  «عضوية Pro» entry under «الرصيد والباقات». Links: `/dashboard/pro` → `/pro` (`appRouteForLink`, website links; matched
  exactly, `/dashboard/profile` starts with it too), old `/credits?section=pro` redirects to `/pro`
  (`creditsRedirect`). Plans are
  bought with Stripe in the phone's browser like credits (https only, `LaunchMode.externalApplication`); on the return
  the app re-reads `/api/pro` + counts for up to 10 s. Since 1.2.1 the return link's `pro=success|cancel` decides the line (`proReturnOf`, `proReturnProvider`): paid and still not live shows «سيتم تفعيل العضوية خلال لحظات», cancelled shows «لم يكتمل الاشتراك، ولم يُخصم شيء.», no link (iPhone until Universal Links) shows nothing. Cancel stops the
  renewal only (no refund button: refunds are admin-only); «متابعة الاشتراك» resumes. **Test-account rule (owner,
  2026-11-10):** every Pro purchase surface (the screen's content, the menu entry, the link card, «اشتراكي», the greyed
  media buttons and the «عضوية Pro» link under a `PRO_REQUIRED` failure) needs `appPaymentsProvider` true:
  `showPlans` = `appPayments && (canBuy || isPro)`. A test or review account (app payments off) sees none of it, even
  if it is Pro, and `/pro` opened directly shows «عضوية Pro غير متاحة حالياً.»; it doesn't even read `/api/pro` there.
  A Pro test account can still send media (sending is not a purchase). Never trust a server flag alone for this (e.g.
  `/api/me/counts` `pro.showPage` can be true for a Pro test account): always AND it with `appPaymentsProvider`.
  Pro members send photos (`image_picker`, ≤ 2048 px, JPEG q85, ≤ 10 MB) and
  voice notes (`record`, AAC-LC 64 kbps mono `.m4a`, `voiceRecordConfig`, stops at 180 s and waits, never auto-sent) in an ACTIVE chat; non-Pro
  members who can buy see the buttons greyed with a «Pro» tag that opens `/pro`; everyone else doesn't see them. A
  `PRO_REQUIRED` upload failure shows the server's message with no «إعادة الإرسال» (plus the `/pro` link where
  purchasable). A voice bubble shows the server's `durationSec`; the player's real length only drives the progress bar.
  Everyone sees and hears media sent to them. Media (`media.url`, relative) loads with the Bearer token, sent only to
  the API's own origin; voice plays through `just_audio` with `useProxyForRequestHeaders: false` (headers go straight
  to AVPlayer / ExoPlayer). **The server media route `GET /api/chats/{id}/media/{mid}` must never redirect** (players
  may re-send the Bearer header to the redirect target). The server's `canBuy: false` for test accounts
  (`EXTRA_TEST_PHONES`, and the built-in test numbers wherever `ALLOW_BUILTIN_TEST_PHONES` is on) is only a second
  layer: the rule above (`appPaymentsProvider`) is what hides Pro in the app.
  **Voice playback** (`features/chat/voice_playback.dart`): each chat room makes its own `VoicePlayback` and gives it to its bubbles through a `ProviderScope` override of `voicePlaybackProvider` (a chat pushed on top from a notice never touches the one below). It owns the players, one note at a time, so a
  note keeps playing when its bubble scrolls away; the chat room pauses it when the app leaves the foreground, pauses
  and blocks it while recording, and closes every player when the chat is left. On iPhone each play first sets the
  audio session to playback / spoken audio (`audio_session`), so notes play with the silent switch on and after a
  recording (which leaves `playAndRecord`). My note played while still sending moves to the server id on confirm (`handOver`) and its file is kept until the chat is left. **Pro state freshness:** `/pro` re-reads a state another screen kept alive
  (spinner, never stale plans) and on resume; the chat re-reads it on resume and when the counts poll's `pro.isPro`
  disagrees with it.
- **Push permission (2026-11-10):** signing in no longer shows the system prompt (it came bare over setup step 1);
  home asks once after setup (`PushAskGate`, prefs `push_explained`) with what the notices are for, then the system
  prompt; «لاحقاً» hides the «الإشعارات غير مفعّلة» card for one day, so it asks daily (owner, 2026-11-11; same on the
  website, and ✕ on the chat's push chip also hides it for one day).
- **Push reminder and rating (2026-11-14, owner; next app version, not released):** while notifications stay off, the
  home popup comes back at most once a day (`pushReminderAtKey`, «فعّل/فعّلي الإشعارات» → system prompt or the
  settings steps), only while home is what the member sees and no other popup is up (`popup_tracker.dart`); a day not
  shown is not used up. «تقييم التطبيق» in «حسابي»: Play listing on Android; iPhone opens the App Store review page from
  `/api/mobile/config` ios.storeUrl (Admin → Settings), else Apple's rating sheet (capped by Apple); the iPhone store
  link is set since 2026-12-12. The automatic ask (`StoreReview`) is once per install: after the first match (a family
  introduction, 2 s after the match dialog) or on leaving a chat where both have written; the store decides whether it shows. A required update with no store link says to update from the store and
  offers «إعادة التحقق». Under maintenance or a required update the app's screens are not built at all (no hidden
  polling or read marks).
- **Chat on the phone (2026-11-10):** failed texts are kept in `ChatCache` (`failed`) and sorted by time with «حذف»;
  the composer draft is kept per chat in the cache directory like `ChatCache` (`ChatDrafts`, never backed up), wiped
  on send and sign-out (a chat room disposed after a sign-out writes nothing back); photo-picker copies are deleted
  after upload and on sign-out, and `voice-*.m4a` left by a killed run at start and on sign-out
  (`core/storage/picker_files.dart`); a refused microphone offers
  «الإعدادات» (`openAppSettings` on the `naseebak/system` channel). The splash plays in full on the first launch only
  (0.6 s after). A paused account can open `/pro` (renewal shown on the paused page); `/pro` sends test accounts home.
- **WhatsApp-style chat (built 2026-11-14, merged into `main`, NOT released; my bubbles stay on the left (owner); no switch, so it needs a new app
  version and old apps keep their chat; spec `../docs/superpowers/specs/2026-11-13-whatsapp-style-chat-design.md`).** It
  replaces what the «Modern chat» notes below say about look, menu, composer and the chats tabs; the status bar, family
  steps, report, hold-to-record, reactions data, typing, photos and voice stay as they are:
  - **Sides and tokens:** my bubbles on the END side in pale navy (`AppColors.bubbleMine`, ink text, quote
    `bubbleMineQuote`), theirs white on the start side. Same names as the website: `chatSelect`, `chatChip`,
    `safetyChip` (text stays `goldText`). Ticks: ✓ sent and unread, navy ✓✓ read. The reaction pill shows who reacted.
  - **Header (`wa_chat_header.dart`):** avatar, name, status line, one ⋮ menu in the order match page, extend, clear,
    report, end. Safety chip, unread strip, fading date chip and a round jump button in the room.
  - **Selection (`wa_selection.dart`):** long-press selects one message, with a top action bar and floating reactions
    ❤️ 👍 😊 🤲; a tap on another bubble moves the selection, Android back clears it first. Reply, copy, report and (Pro,
    as before) delete live in the bar. The swipe to reply goes inward, toward the centre.
  - **Composer (`wa_composer.dart`):** a white pill with the emoji button, the field and ONE paperclip whose sheet holds
    «المعرض» and «الكاميرا» (no separate camera button; the simulator has no camera, so it shows a snack); a round navy mic
    that turns into send. The emoji panel (`emoji_data.dart`, the website's hand-picked set, no package) takes the
    keyboard's place and height; back closes it first. A hold released during the microphone prompt says how to record
    once allowed (U3, `micAllowedHint`). Media buttons follow `mediaButtonsMode` and `appPaymentsProvider` as before.
  - **Chats list:** chips «الكل» / «غير مقروءة» (with the count of chats) / «المنتهية» replace the «النشطة» / «المنتهية»
    tabs (`chatsForChip`); a failed background reload keeps the list (B21) and a failed pull shows a snack.
  - **Audit fixes inside it:** B1, a chat marks messages read only while it is the top route and again on return
    (`appRouteObserver`, so the match page over it never gives ✓✓); B2, a text failing after the member left the chat is
    saved as failed (`ChatCache.addFailed`, never overwriting another failed text).
- **Modern chat (1.1.0, `features/chat/`, design `../docs/superpowers/specs/2026-11-10-modern-chat-design.md`):**
  - **Look:** WhatsApp-style bubbles painted by one `BubblePainter` (no per-bubble clip or shadow): mine navy, theirs
    white (`AppColors.chatMine` / `chatTheirs`), a tail only on the first of a run, 2 px inside a run and 8 px between
    runs, time and ticks inside at the end corner, each bubble's direction from its first strong letter. A soft navy
    pattern drawn in code (`chat_background.dart`, no image, no faces). A sticky date chip while scrolling and a
    «رسائل جديدة» divider, scrolled into view when the chat opens on unread messages. Header: avatar initial, name, Pro
    badge, then «يكتب الآن…» / the server's `partner.activityLabel` (null unless the chat is open and the partner
    active) / the time left while not urgent.
  - **Status bar:** one slim bar by priority (`chatStatusBar`, same as the website): (1) ending soon, only when it can
    be extended; (2) the family step to act on (offer or request received), with «تبقّى …» inline in the last days; (3)
    ending soon with no action; (4) a family step with nothing to do; (5) the push chip (✕ hides it for one day). The **offer**
    waits until both have written: the chat GET's `bothWrote` (whole chat; older servers: the loaded messages decide). The family step is re-read on open, on return from
    the match page and about once a minute while the chat is open.
  - **Composer:** a pill field with the photo button inside, one round button: mic when empty, send with text. Starter
    chips (from the server's `starters`) only while I haven't written and no reply is open; a tap fills the field.
  - **Hold to record** (`hold_to_record.dart`, raw pointer events): hold 250 ms, release to send, slide 110 px towards
    the start edge to cancel, slide up 80 px to lock (stop, cancel, send). Under 1 s (or let go before the microphone
    started) is dropped with «الرسالة قصيرة جداً», except while the permission prompt is up. A **tap** on the mic records
    hands-free at once (the locked bar): it also serves screen readers, and it never sends on its own. Any other end of a
    hold (pointer cancel, second finger, wander off, background, the 180 s limit) stops and waits for «إرسال».
  - **Reply:** swipe a bubble towards the end side or menu «رد»; the strip shows author and snippet with ✕; `replyToId`
    goes with text, photo and voice and survives retry and «تعديل الرسالة». A tapped quote scrolls to the original and
    tints it. A swipe the system cancels never replies.
  - **Menu (1.1.0; since the WhatsApp-style chat it is the selection bar above):** reactions ❤️ 👍 😊 🤲 and «رد» while the chat is open, «نسخ» for text,
    «إبلاغ عن الرسالة» for the partner's messages: the sheet quotes the message and `POST /api/chats/{id}/end` sends
    `report.messageId` (the details stay the member's own). Delete (Pro, switch `chat_delete_enabled`, on in production since 2026-11-11; chat `deleteEnabled`): «حذف لديّ» / «حذف لدى الجميع» (own messages, open chat) and «مسح المحادثة» (for me / for everyone) in the chat menu; shown only when the member is Pro or can buy (`appPaymentsProvider`), else none. Opening a chat does a one-time deletions poll for cached messages older than the first page. The report sheet offers «إبلاغ فقط» (`end: false`,
    the chat stays open) or «إبلاغ وإنهاء المحادثة» (says it blocks and closes the match); a closed chat offers
    «إبلاغ وحظر» and never says it ended. An older server ignores `end: false` and ends the chat.
  - **Reactions:** optimistic, then the server's list, reverted on failure; a chip under the bubble (tap mine to
    remove, ≥ 44 px). Live `reaction` events update without a fetch; without Ably every poll sends `reactionsSince` (the
    last answer's `polledAt` less 5 s, server time only) and applies `reactionUpdates` to older messages.
  - **Typing:** `POST /api/chats/{id}/typing` at most every 3 s (`TypingThrottle`); the partner's shows 5 s (live event or
    the poll's `partnerTyping`), never my own echo, never in a closed chat, and a late event just after their message is
    ignored for 1.5 s. The app polls every 4 s without Ably (no backoff), so nothing needs waking while I type.
  - **Photos:** a preview before sending («إرسال» / «إلغاء», the copy deleted on cancel); the time over the photo's corner;
    a black full-screen viewer (pinch and double-tap zoom around the photo area, swipe through the chat's loaded photos
    oldest first, no download or share, ✕ at the end side, SecureArea, no Hero).
  - **Voice:** a waveform from the duration seeded by the message id (my note keeps its sending look after the server
    copy replaces it), tap or drag to seek, screen-reader increase / decrease by 5 s, speed 1× / 1.5× / 2× (one for the app
    run), and an unplayed dot on the partner's notes until one really starts playing (`VoicePlayedStore`, prefs, wiped
    on sign-out).
- **Config gate:** `GET /api/mobile/config` on start and every resume → force update / optional update / store links /
  maintenance (`core/update/app_update.dart`). Popup alerts: `GET /api/alerts/current?platform=app`.
- **Crashlytics:** release builds only.

## API the app uses

`/api/mobile/{auth/token, auth/logout, me, config, push}`, `/api/auth/{send-otp, verify-otp, register}`, `/api/countries`,
`/api/profile/*` (draft, update-request, photos, parent-info, dealbreakers, personality-quiz, deactivate/reactivate,
delete), `/api/suggestions` (top-up) and `/api/suggestions/feed?tab=new|interested|waiting`,
`/api/suggestions/{id}/decide`, `/api/matches/*`, `/api/intro-requests/*`, `/api/chats/*` (+ `ably-token`; since
1.1.0 `POST /api/chats/{id}/media` multipart `file` + `kind` IMAGE|VOICE + `durationSec` + `clientNonce`, and
`GET /api/chats/{id}/media/{mid}` with Bearer + Range), `/api/pro`, `/api/pro/{checkout, cancel, resume}` (1.1.0), `POST /api/chats/{id}/messages/{mid}/delete`, `POST /api/chats/{id}/clear`,
`/api/notifications/*` (incl. `read-for-page`), `/api/me/counts`, `/api/payments/{plans, checkout, {id}/status, cancel,
history}`, `/api/alerts/*`, `/api/polls/*`, `/api/referral/*`, `/api/blocks/*`, `/api/reports`, `/api/support`.
Changing one of these on the server must keep old app versions working (members update slowly).

## Store release

- **Ids:** Android `com.naseebak.naseebakApp` (the Play listing's fixed id since 2026-11-01; the Kotlin namespace and
  Firebase's first Android app `com.naseebak.naseebak_app` are leftovers), iOS bundle `com.naseebak.naseebakApp`,
  team `4S958MQTCR`, iPhone only, portrait, iOS 15+.
- **Status (2026-12-12):** App Store live with 1.6 (released 2026-12-11, `https://apps.apple.com/app/id6829436130`); iPhone minimum and latest 1.6.0, store link set. 1.7.1 (14) on TestFlight and as a Play bundle (owner uploads). Older status below.
- **Status (2026-11-09):** Google Play live with 1.0.1 (required on Android since 2026-11-09); 1.0.2+3 built, not uploaded to Play, and in TestFlight. App Store: 1.0.0 (1) was in review (2026-11-04); no iPhone minimum version is set. Once Apple approves: set the iOS
  store link in Admin → Settings → «Mobile app», check Universal Links on an iPhone, remove the review numbers from
  `EXTRA_TEST_PHONES` on the server.
- **1.0.1+2 (Play, bundle rebuilt 2026-11-09 from `f523654`, not uploaded yet):** free «مهتم» reply (follows
  `free_interest_reply`), the niqab answer («الحجاب»: محجبة / منتقبة / غير محجبة) and the «منتقبة» partner preference, chat
  tabs «النشطة» / «المنتهية» (opens on active), chat keyboard stays open and the chats list refreshes itself, six
  Crashlytics fixes (lost connection reported as a crash, `core/analytics/crash_filter.dart` `isExpectedError`; SMS
  autofill `invalid selection start: 6`, `core/localization/safe_input_formatter.dart`; three screens closed
  mid-request; the support button's Hero), setup refreshes the cached profile, feminine and neutral copy, guardian
  number `+962 79 …`, `X-App-Platform`, the activity label on cards, the WhatsApp wording for Saudi codes. Bundle:
  `~/Documents/EvoKey-Projects/naseebak-release-1.0.1/naseebak-1.0.1-2.aab`. If build 2 was ever uploaded, bump to +3.
  Once live: force update to 1.0.1 (1.0.0 locks «مهتم» at 0 credits and has the crashes).
- **Builds:** bump `version: 1.0.x+N` in `pubspec.yaml` for every upload. Android signing reads
  `android/key.properties` (git-ignored; key `~/.naseebak-keys/naseebak-upload.jks`, alias `upload` — never commit it).
  iOS: `flutter build ipa` signs through Xcode's account («Apple Distribution: Evolution Key for Information
  Technology»). Run `flutter clean` (+ `pod install` with `LANG=en_US.UTF-8`) before a store build if the app ran on
  the simulator, or Apple refuses the upload (simulator `objective_c.framework`). Store texts, review login and privacy
  answers: `~/Documents/EvoKey-Projects/naseebak-release-1.0.0/store-listing.md`.
- **Filter tip on the empty «جديدة» (built 2026-11-14, after 1.4.0+9):** `GET /api/suggestions/filter-tip` `{ text }` above «تعديل تفضيلاتي» on `no_candidates`; nothing on null or error; read again after preferences change.
- **1.0.2+3 (2026-11-09, from `6997f08`):** a registered number on «حساب جديد» signs in right after the code; setup
  errors clear as soon as they are answered. Play bundle: `~/Documents/EvoKey-Projects/naseebak-release-1.0.2/naseebak-1.0.2-3.aab`
  (not uploaded yet). iOS: uploaded to App Store Connect / TestFlight the same day with `xcodebuild -exportArchive`
  (ExportOptions from `flutter build ipa`, `destination` = `upload`, `manageAppVersionAndBuildNumber` = false; uses
  the Xcode account, no API key). The 1.0.1 notes above say Play has 1.0.1 live; the App Store had only 1.0.0 then.
- **Guardian address optional (built 2026-11-14, after 1.4.0+9):** «العنوان (اختياري)», empty sent as `""` (server 78ee948e stores null; the older 92dc3e4 refused it). After 1.4.0+9 the same day also: Pro sale offer banner and «+N هدية» (only with `canBuy` and an active `offer`), «اشحن» hidden where the country doesn't sell, site links from popups/bell open naseebak.com, home retry/poll/chats refresh fixes, grouped-row value capped at 45%.
- **Next version, home and suggestions redesign (2026-11-13, not built for the stores yet):** light home (`home_screen.dart`: «بانتظار ردّك» rows, «مهتمون بك» up to 3 locked avatars, «اليوم», «المزيد» with the poll sheet, profile and Pro rows; navy header, `_SuggestionsStrip` and `ProfileStrengthCard` removed); short suggestion card (`suggestion_card.dart`: 8 facts from `card_facts.dart`, «عنها», «الملف كاملاً», score pill; 4 facts and no «عنها» on phones under 700 high) and the full profile one tap away (`candidate_profile_screen.dart`, pops a `ProfileAnswer` the list runs through its own handlers; answer state from one `_answerState`). Needs only the current server (`pro.showPage` read with a false default). Spec `docs/superpowers/specs/2026-11-13-home-and-suggestions-redesign-design.md`.
- **Next version, richer home (2026-11-14, not built for the stores yet):** home shows the navy «خطوتك التالية» card (one message from «مهتمون بك» down, the family request stays in «بانتظار ردّك», + three numbers), «اقتراحات اليوم» cards (a tap opens that person on the suggestions tab, `feedOpenRequest`), «مهتمون بك» cards with a hidden-photo tile, the latest 2 chats (name, status line and time, never the message text, so home needs no `SecureArea`), «حسابي» tiles (balance, Pro, profile; «اشحن» and Pro only with `appPaymentsProvider`), the poll inline, and «نصائح لك» for a quiet member; «اليوم» and «المزيد» are gone. No API change. Spec `docs/superpowers/specs/2026-11-14-app-rich-home-design.md`.
- **Next version, account, credits and invite (2026-11-13, not built for the stores yet):** new screens «حسابي» hub (profile card, grouped sections), a separate «الإعدادات» (`/settings`), «الرصيد» with the sale lines, «ادعُ صديقاً» with the invited friends list (first names only), and «اتصال» / «واتساب» buttons on the shared guardian phone in the match page (`GuardianCard`, `guardianLinks` in `match_models.dart`, same numbers as the website). No API change. Spec `docs/superpowers/specs/2026-11-13-app-account-credits-invite-design.md`.
- **1.7.1+14 (2026-12-12, Android crash fixes on 1.7.0):** no Google Play Billing in the Android build any more (the app depends on `in_app_purchase_storekit` + `in_app_purchase_platform_interface`, never the `in_app_purchase` umbrella, whose `in_app_purchase_android` brought Play Billing 8.0.0 and its `ProxyBillingActivity` NPE crash; Android pays by Stripe, so never add it back), and a typed chat message is cleaned of half emoji (`wellFormedUtf16` in `_send` and `ChatBubble._text`; Crashlytics «string is not well-formed UTF-16», Samsung). Play bundle `~/Documents/EvoKey-Projects/naseebak-release-1.7.1/naseebak-1.7.1-14.aab` with `release-notes.txt` (not uploaded by Claude). iOS 1.7.1 (14) uploaded to App Store Connect / TestFlight 2026-12-12 (archive and ipa in the same folder); submit it for review instead of 1.7.0 (13).
- **1.7.0+13 (2026-12-09, build 12 was refused by Play as already used, branch `feature/app-first-visit` on server branch `feature/live-2026-12-07`):** «ابدأ نصيبك» (`features/onboarding/first_visit*.dart`, route `/start`, opens after the setup only while `/api/me/counts` `flags.firstVisitFlow` is on), the refund wording follows `flags.noInterestRefund` («مهتم» sheet, credits screen, slide 3), the «مهتم» sheet's credit box in the website's words, home «مهتمون بك» as a one-card deck while `flags.homeWaitingDeck` is on (`home/widgets/home_waiting_deck.dart`, sharing `discovery/decision_deck.dart` with «ابدأ نصيبك»), edge-to-edge on every Android version (`SystemUiMode.edgeToEdge` in `main.dart`, Play's Android 15 warning; bars styled only through `AppSystemBars` in `app_theme.dart`, never the stock `SystemUiOverlayStyle.light/.dark`, which paint the navigation bar black: checked with 3-button and gesture navigation), and two Crashlytics fixes: `router.state` before the first route (`core/routing/current_route.dart`, `RouteMatchList.last: No element`) and text with half an emoji (`wellFormedUtf16` in `asString`, «string is not well-formed UTF-16»). Both flags missing = false, so it is safe on a server without them. Play bundle `~/Documents/EvoKey-Projects/naseebak-release-1.7.0/naseebak-1.7.0-13.aab`. iOS 1.7.0 (13) uploaded to App Store Connect / TestFlight 2026-12-09 18:43 (`flutter build ipa`, then `xcodebuild -exportArchive` with the 1.6.0 `ExportOptions.plist`; archive and ipa in the same folder) while 1.6 (11) waits for App Review: not attached to any submission; submit 1.7 only after 1.6 is approved. Tested on iPhone SE / 15 Pro simulators and an Android emulator against the local server. No new permissions or data types.
- **1.6.0+11 (2026-12-04, from `98718b47` on main, server `98718b47` live):** Apple In-App Purchase for credits and Pro on iPhone (see «Apple in-app purchase» above), Terms/Privacy links on the Apple purchase screens, Android `BILLING` permission removed from the merged manifest. Uploaded to App Store Connect / TestFlight the same day (`xcodebuild -exportArchive`, `ExportOptions.plist` destination upload; the objective_c dSYM warning is harmless) from `~/Documents/EvoKey-Projects/naseebak-release-1.6.0/` (ipa, `Runner.xcarchive`, `release-notes.md` with the App Store Connect checklist, `review-screenshots/`). The 6 products were created in App Store Connect the same day; the rejected 1.5 submission was cancelled and a draft holds version 1.6 + the 6 products + the "Naseebak Pro" group for the owner to submit. Not built for Play (no Android change worth a release). Simulator QA from Xcode with `ios/Products.storekit`: credits 8→18, monthly Pro active with its 8 credits, restore answered `already`.
- **1.5.0+10 (2026-11-14, from `7807e5ee` on main, server `98bb300b` live):** the full 7-step setup, blurred photo previews on locked avatars (`photoPreview`), the clearer credits «شراء» button, the admin popup on the home tab only, setup keypad fixes and the final-check fixes. Play bundle `~/Documents/EvoKey-Projects/naseebak-release-1.5.0/naseebak-1.5.0-10.aab` (same upload key as 1.3.0) with `release-notes.txt`; approved on Google Play 2026-11-14 and the Android force update set to 1.5.0 the same day (owner). iOS uploaded to TestFlight the same day from `Runner.xcarchive` there and resubmitted to App Review with 4.3 / 4.2.6 notes and a walkthrough video (`naseebak-release-1.5.0/app-review/`, recorded with the review test number, so no payment screens). No new permissions or data types. Simulator builds: `flutter build ios --simulator` fails on the Flutter.framework architecture-order check after a release build; `flutter run -d <udid>` works.
- **1.4.0+9 (2026-11-14, from `eb3f0145` on local main, not pushed then):** home and suggestions redesign, rich home, «حسابي» / settings / credits / invite, guardian call and WhatsApp, the WhatsApp-style chat, «الديانة» (shows only once the server sends the religion lists; off in production), the full app audit fixes, the daily notifications reminder and «تقييم التطبيق». Works with production `92dc3e4` (no route production lacks). Play bundle `~/Documents/EvoKey-Projects/naseebak-release-1.4.0/naseebak-1.4.0-9.aab` (same upload key as 1.3.0) with `release-notes.txt`, not uploaded. iOS: uploaded to App Store Connect / TestFlight the same day from `naseebak-1.4.0-9.xcarchive` (`xcodebuild -exportArchive`, `ExportOptions.plist` beside it, destination upload) after the owner re-signed Xcode into the Evolution Key account ("Failed to Use Accounts" until then). No new permissions or data types.
- **1.3.0+8 (2026-11-11, from `644ab4e`):** Pro chat delete (message «حذف لديّ» / «حذف لدى الجميع», «مسح المحادثة»; shown only while the server's `chat_delete_enabled` is on), the «مهتم» paywall at 0 credits (`counts.interestPaywall`, switch `interest_paywall`), the Pro plans list the delete line (`/api/pro` `chatDelete`), and fixes: two Crashlytics null-check crashes (`_fillScreen`, `_revealUnread` → `_scrollToRow`: `_scrollReady` guard) and the keyboard stuck after sending a photo on iPhone. Play bundle `~/Documents/EvoKey-Projects/naseebak-release-1.3.0/naseebak-1.3.0-8.aab` with `release-notes.txt` (two versions: switches on / off) (uploaded by the owner, **live on Google Play 2026-11-11** and **required on Android** the same day: force update `mobile_android_min_version` = `latest_version` = 1.3.0); iOS uploaded to App Store Connect / TestFlight the same day (no iPhone minimum until it is on the App Store). No new permissions or data types.
- **1.2.1+7 (2026-11-10, audit fixes on `2595f3f`):** no `ref` after dispose (match page, chat send, push prompt), counts and bell re-read on resume and on a foreground push, a tab link switches tabs even when already on the page, a decision keeps the loaded pages, the «مهتم» and safety sheets open on the root navigator (above the tab bar), home status-bar strip, mic refusal keeps its message, slide-to-cancel chevron, load-older cursor, cached failed reply keeps its quote, «اشتراكي» shows the subscription's own credits, `LogoutButton` with a busy state, the optional-update card lives in the tab shell, `goldText` on light, 44 px targets, `arabicCount`. Play bundle `~/Documents/EvoKey-Projects/naseebak-release-1.2.1/naseebak-1.2.1-7.aab` (not uploaded by Claude); iOS uploaded to App Store Connect / TestFlight the same day.
- **1.2.0+6 (2026-11-10, from `d441363`):** Lebanon («المذهب» in setup, edit, preferences and «شرط أساسي», details view), sign-in code wording from the server's `otpChannel`, +961 guardian phones, the Pro «أولوية في الاقتراحات» line. Play bundle `~/Documents/EvoKey-Projects/naseebak-release-1.2.0/naseebak-1.2.0-6.aab` (release notes beside it, not uploaded by Claude); iOS uploaded to App Store Connect / TestFlight the same day (`xcodebuild -exportArchive`, destination upload; the "Upload Symbols Failed … objective_c.framework" warning is harmless). Before review: the privacy answers must declare sensitive info (religious beliefs: sect). Once live on both stores: force update to 1.2.0.
- **1.1.1+5 (2026-11-10, from `df7a947`):** chip labels readable again (1.1.0's theme gave chips a `WidgetStateTextStyle`, which Flutter's chip never resolves, so every label had no colour and iOS painted it white; now `labelStyle` with a `WidgetStateColor`), «شرط أساسي» navy label. Play bundle `~/Documents/EvoKey-Projects/naseebak-release-1.1.1/naseebak-1.1.1-5.aab`; iOS uploaded to TestFlight the same day. Once 1.1.1 is live on Play, raise the Android force update to 1.1.1.
- **1.1.0+4 (Pro, merged into `feature/fcm-push` 2026-11-11, not built for the stores yet):** Pro plans and «اشتراكي» on their
  own screen `/pro` (link card on the credits screen, entry in «حسابي»), photos and voice notes in chat (Pro to send, everyone to view and play), the Pro badge on cards,
  chats and home, `ChatCache` v2 (drops 1.0.x caches), image cache cleared on sign-out. The modern chat (2026-11-10,
  above): new look, one status bar, pill composer with hold-to-record, reply, reactions, typing, starters, the
  long-press menu with «إبلاغ عن الرسالة» (`report.messageId`), photo preview and viewer, voice waveform, speed and
  unplayed dot. Needs the server's chat commits (`replyTo`, `reactions`, `partnerTyping`, `starters`, `polledAt` /
  `reactionUpdates`, `report.messageId`); 1.0.x keeps working (all additive). New packages `record` and
  `just_audio`; new permissions: iOS `NSMicrophoneUsageDescription` («لتسجيل رسالة صوتية في المحادثة»), the photo text
  now covers chat, Android `RECORD_AUDIO`; privacy manifest adds `AudioData`. **Before upload, update the store privacy
  answers** (Play Data safety and App Store privacy labels): audio (voice notes) and photos are now collected in chat,
  linked to the user, for app functionality, not tracking. Give the review account no Pro: it never sees Pro (above).
  Ships only once the server's Pro branch is live (`pro_enabled` off: `canBuy` false and nobody is Pro, so nothing Pro
  shows). QA'd on the iOS Simulator (iOS 17.5) and an Android emulator against a local backend on 2026-11-09. Local
  QA note: the built-in test numbers count as test accounts locally, so start `next start` with
  `ALLOW_BUILTIN_TEST_PHONES=false` to see Pro in the app (codes then come from `/api/dev/sms-outbox`), and the mock
  Pro checkout returns a relative url the app refuses (https only), so finish it with
  `POST /api/dev/mock-checkout/<paymentId> {"outcome":"paid"}`.
  **Also in 1.1.0+4 (QA round 2 and the design pass, 2026-11-10/11):** one Cairo type scale and the token sheet,
  brand kit (one avatar with the veil and the time arc, the match seal drawn in the match dialog with a haptic, line
  art, card skeletons), the shared suggestion card, sand «مجلس» rooms (chat, family steps, guardian), one banner slot on
  home and suggestions, badge colours by meaning, the names «الاقتراحات / التوافقات / بانتظار ردّهم», each match tile's
  next step (server `nextStep`), report only vs report and end, the family offer after both wrote, a paused member's
  Pro note and cancel, family steps open the guardian form first, Android 14 back goes home first and one task in
  recents (`taskAffinity` removed), the last chat reopens after process death (30 min), system text up to 2×, Arabic
  Material labels («إغلاق»), no opacity layers in the splash, sign-in and intro (`AlphaFade`).
  **Device checks still needed before upload:** predictive back and recents on an Android 14 phone (A2-M1, A2-M2),
  frame times on a real Android phone (A2-M6), and the launch / sign-in log on a device with Impeller free of
  «SetInheritedOpacity» (A-L10). The report-only option needs the server branch live first.
- **Full setup, 7 steps (2026-11-14, merged into local main, next app version, not released):** setup covers the whole profile and partner preferences, 6 steps without «شروط أساسية» when `counts.flags.mutualSuggestions` is false. `setup_steps.dart` mirrors `src/lib/setup-steps.ts` (keep them identical). Shared `ProfileFieldControl`, `PartnerPrefsFields`, `DealbreakerToggles`. Setup resumes at the first step with a missing required answer; the final PUT carries `dealbreakers`; a required choice whose list the server doesn't send is hidden.
- **Admin popup on home only (owner, 2026-11-14, next app version):** `AlertGate` (tab shell, `active: shell.currentIndex == 0`) asks and shows only while the home tab is selected, nothing is pushed over the tabs and the app is in front; a check is owed on first open, after resume, after a popup closes, or when one was put off. The website does the same (`AlertPopup` only on `/dashboard`).
- **Blurred photo preview (2026-11-14, next app version after 1.4.0, not released):** `MemberAvatar` takes `preview`, read from `candidate.photoPreview` (card level also accepted). Shown only when locked, with no photo and not dimmed; only `data:image/webp;base64,` URIs up to 4096 chars, decoded once per string; a bad value falls back to the letter veil. Matches, chats and my own avatar are unchanged.
- **Planned, not built (next version):** a `purchase` analytics event, and popup taps:
  `features/alerts/alert_gate.dart` posts `/api/alerts/{id}/dismiss` with no body, so admin → Popup Alerts can't tell an
  app tap from a close — send `{ "action": "TAPPED" | "CLOSED" }` like the website does (the server already accepts it;
  «Seen» is counted on the server and needs nothing from the app).

## Gotchas

- Android needs Kotlin 2.3 (`settings.gradle.kts`) for Play services built with Kotlin 2.4.
- iOS Podfile pins `$FirebaseSDKVersion = '12.19.0'`; Firebase stopped publishing CocoaPods after Oct 2026, so this pin
  still builds but no newer Firebase will come that way — move to Swift Package Manager before the next Firebase update.
- `flutter build ios --simulator` fails (no x86_64 engine): use `flutter run -d <simulator>`.
- The first launch after an install clears a keychain token (iOS keeps it after the app is deleted).
- Arabic text can't be typed with `adb shell input text`.
