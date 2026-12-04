# iPhone Apple In-App Purchase (credits + Pro) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** On the iPhone app, the gated account (962796922292) buys credit packages and Pro plans through Apple's in-app purchase; the server verifies Apple's signed transactions and notifications and applies them to the existing credits / Pro tables.

**Architecture:** Flutter `in_app_purchase` (StoreKit 2) in the app; the server verifies JWS with `@apple/app-store-server-library`, applies each transaction once (`Payment.appleTransactionId` unique, Pro keyed by `appleOriginalTransactionId`), and handles App Store Server Notifications V2 by reusing `grantProCredits`, `applyRefund` and the Pro notices. A server env list `APPLE_IAP_PHONES` gates everything.

**Tech Stack:** Next.js 16 route handlers, Prisma (Postgres), vitest; Flutter + Riverpod, `in_app_purchase`, flutter_test.

**Spec:** `docs/superpowers/specs/2026-12-04-ios-apple-iap-design.md`

## Global Constraints

- Bundle id `com.naseebak.naseebakApp`.
- Product ids: consumables `com.naseebak.credits.10`, `com.naseebak.credits.25`, `com.naseebak.credits.50` (10 / 25 / 50 credits); subscriptions `com.naseebak.pro.weekly`, `com.naseebak.pro.monthly`, `com.naseebak.pro.yearly`.
- Gate: `APPLE_IAP_PHONES` (comma list, any phone format, normalised with `normalizePhone`; `*` = everyone) AND request header `X-App-Platform: ios`.
- Env `APPLE_APP_ID` (numeric) is required for Production verification; Sandbox is accepted only for listed phones; Xcode local verification only when `NODE_ENV !== "production"` and `APPLE_IAP_XCODE=true`.
- Schema changes additive only (production uses `prisma db push`).
- With `appleIap` on, the app never shows a Stripe buy button.
- New app version 1.6.0+11.
- Arabic copy for new lines (exact):
  - not applied: «لم نتمكن من إضافة هذا الشراء إلى حسابك. يمكنك طلب استرداد المبلغ من Apple.»
  - other account: «هذا الاشتراك مرتبط بحساب آخر في نصيبك.»
  - pending: «الشراء بانتظار الموافقة.»
  - restore button: «استعادة المشتريات»; nothing to restore: «لا توجد مشتريات لاستعادتها.»
  - manage Apple Pro: «إدارة الاشتراك من إعدادات Apple»

## Review Focus

- The app posts the same transaction twice (retry after timeout, relaunch) → credits once, second answer `already`, app finishes it.
- Notification `SUBSCRIBED`/`DID_RENEW` arrives before the app's post (or the app never posts) → subscription created from `appAccountToken`; the later app post answers `already`.
- Gated account with a live Stripe Pro (or a non-listed phone, or sandbox for an unlisted phone) completes an Apple purchase → `not_applied`, nothing granted, admin alert, app finishes and shows the refund line.
- `REFUND` notification for a credit pack whose credits are partly spent → status REFUNDED once, balance floored at 0 (existing `applyRefund` behaviour).
- Old app build or Android sends `X-App-Platform: android` for the gated phone → `appleIap: false`, test-account rule unchanged (no payments shown).

---

### Task 1: Gate (`appleIapFor`) and `/api/mobile/me` fields

**Files:**
- Create: `src/lib/payments/apple/gate.ts`
- Modify: `src/lib/mobile-config.ts` (`appPaymentsFor`), `src/lib/mobile-me.ts`, `src/app/api/mobile/me/route.ts`, `src/app/api/mobile/auth/token/route.ts` (pass the platform), `src/lib/pro/my-state.ts` (pass the platform through), `prisma/schema.prisma` (`User.appleAccountToken String? @unique`)
- Test: `src/__tests__/payments/apple-gate.test.ts`

**Interfaces:**
- Produces: `appleIapPhones(): string[] | "*"`; `isAppleIapPhone(phone: string | null | undefined): boolean`; `appleIapFor(phone, platform: string | null | undefined): boolean`; `platformOf(request: Request | undefined): "ios" | "android" | null`; `appPaymentsFor(phone, platform?: string | null): Promise<boolean>` (true when `appleIapFor`, else existing rule); `ensureAppleAccountToken(userId: string): Promise<string>` (UUID v4, created once); `mobileMe(userId, platform?)` adds `appleIap: boolean` and, when true, `appleAccountToken: string`.

- [ ] Step 1: tests: `appleIapFor("962796922292","ios")` true with env `"0796922292"`; false for `"android"`, `null`, other phone; `"*"` → true for any phone on ios; `appPaymentsFor("962796922292","ios")` true while the phone is also in `EXTRA_TEST_PHONES` and `appPaymentsFor("962796922292")` stays false; `ensureAppleAccountToken` returns the same value twice (db mocked like `mobile-config.test.ts`).
- [ ] Step 2: run `pnpm vitest run src/__tests__/payments/apple-gate.test.ts` → FAIL.
- [ ] Step 3: implement; add the column; `npx prisma generate`.
- [ ] Step 4: run the new test and `pnpm vitest run src/__tests__/mobile` → PASS.
- [ ] Step 5: commit `feat(payments): Apple IAP gate and appleIap in mobile me`.

### Task 2: Products, schema and verification

**Files:**
- Create: `src/lib/payments/apple/products.ts`, `src/lib/payments/apple/verify.ts`, `src/lib/payments/apple/certs/AppleRootCA-G3.cer`, `AppleRootCA-G2.cer`, `AppleIncRootCertificate.cer` (public certs from apple.com/certificateauthority)
- Modify: `prisma/schema.prisma` (`PaymentProvider.APPLE`; `Payment.appleTransactionId String? @unique`; `ProSubscription.appleOriginalTransactionId String? @unique`, `appleEnvironment String?`), `package.json` (`@apple/app-store-server-library`)
- Test: `src/__tests__/payments/apple-products.test.ts`, `src/__tests__/payments/apple-verify.test.ts`

**Interfaces:**
- Produces: `type AppleProduct = { kind: "credits"; credits: 10 | 25 | 50 } | { kind: "pro"; plan: ProPlanId }`; `appleProduct(productId: string): AppleProduct | null`; `appleProductIdForPackage(pkg: CreditPackage): string | null` (by credits); `appleProductIdForPlan(plan: ProPlanId): string`; `packageForAppleCredits(credits, country, prices, jod): CreditPackage | null` (the country's package with those credits, for `planName`).
- `type AppleTx = { transactionId: string; originalTransactionId: string; productId: string; bundleId: string; environment: "Production" | "Sandbox" | "Xcode"; appAccountToken: string | null; purchaseDate: Date; expiresDate: Date | null; price: number | null; currency: string | null; revocationDate: Date | null }`
- `verifyAppleTransaction(jws: string): Promise<AppleTx>` (throws `AppleVerifyError`); `verifyAppleNotification(signedPayload: string): Promise<{ type: string; subtype: string | null; tx: AppleTx | null; renewal: { autoRenewStatus: boolean; autoRenewProductId: string | null } | null }>`. Verifier tries Production then Sandbox (Xcode only under the local flag). Price from Apple is in milli-units: divide by 1000.

- [ ] Step 1: tests: product map round-trips all six ids, unknown id → null; `verifyAppleTransaction` with the library's `SignedDataVerifier` mocked: Production ok, Production fails + Sandbox ok → environment Sandbox, wrong bundle → `AppleVerifyError`, Xcode refused when `NODE_ENV=production`.
- [ ] Step 2: run → FAIL.
- [ ] Step 3: `pnpm add @apple/app-store-server-library`; implement; schema; `npx prisma generate`.
- [ ] Step 4: run tests → PASS; `pnpm tsc --noEmit` clean.
- [ ] Step 5: commit `feat(payments): Apple product map and signed transaction verification`.

### Task 3: Apply a transaction (credits + Pro) and the app endpoint

**Files:**
- Create: `src/lib/payments/apple/apply.ts`, `src/app/api/payments/apple/transactions/route.ts`
- Test: `src/__tests__/payments/apple-apply.test.ts`, `src/__tests__/payments/apple-transactions-route.test.ts`

**Interfaces:**
- Consumes: Task 1 gate + `ensureAppleAccountToken`, Task 2 `AppleTx`, `appleProduct`, existing `grantProCredits`, `recordCredit`, `notify`, `sendAdminAlert`, `getCountrySettings`, `proOffersFor`.
- Produces: `applyAppleTransaction(tx: AppleTx, opts: { userId?: string }): Promise<{ status: "applied" | "already" | "not_applied"; reason?: "OTHER_ACCOUNT" | "ALREADY_PRO" | "NOT_GATED" | "NOT_SOLD" | "NO_MEMBER" }>`. Member = `opts.userId`, else the user whose `appleAccountToken` = `tx.appAccountToken`, else the owner of an existing `ProSubscription` with that `originalTransactionId`.
  - Rules in order: Payment with `appleTransactionId` exists → `already`. Token present and belongs to another user, or an Apple Pro row with this original id belongs to another user → `not_applied OTHER_ACCOUNT`. Member not `isAppleIapPhone` (or Sandbox and not listed) → `NOT_GATED`. Product not sold in member's country → `NOT_SOLD`. Pro product and member has a live Stripe Pro → `ALREADY_PRO`. Every `not_applied` writes a Payment row `status: FAILED, failureReason: "APPLE_NOT_APPLIED:<reason>"` with the `appleTransactionId` (so it is reported once) and sends the admin alert.
  - Credits: one db transaction: Payment (`provider APPLE`, `type PACKAGE`, `status COMPLETED`, `planName` = country package id, `amount`/`currency` from Apple or the package price, `appleTransactionId`), increment `matchCredits`; then ledger PURCHASE + the same notice as `fulfilCheckoutSession`.
  - Pro: upsert `ProSubscription` by `appleOriginalTransactionId` (plan from product, `status ACTIVE`, `currentPeriodEnd = expiresDate`, `cancelAtPeriodEnd false`, `creditsPerGrant` from the country's plan config on create / plan change, `appleEnvironment`), Payment (`type SUBSCRIPTION`, `planName` `pro_<plan>`, `proSubscriptionId`), then `grantProCredits` key `apple:<transactionId>` with `restartYear` for yearly and, for yearly, `advanceNextTo` = one month after purchase (as Stripe yearly does in `handleProInvoicePaid`). A plan different from the stored one = upgrade: update plan + `creditsPerGrant`, grant now.
- Route `POST /api/payments/apple/transactions` body `{ jws: string }`, Bearer only (`requireUser`), gate checked with `platformOf(request)`: 403 `APPLE_IAP_DISABLED` when not gated (app keeps the transaction), 400 `INVALID_TRANSACTION` on `AppleVerifyError` (app keeps it), else 200 `{ status, reason?, message? }` where `message` is the Arabic not-applied / other-account line.

- [ ] Step 1: tests (db mocked as in `fulfil.test.ts`): credits applied once then `already`; unknown token of another user → `OTHER_ACCOUNT`; live Stripe Pro → `ALREADY_PRO` with FAILED row + alert; monthly Pro creates row and grants with key `apple:<id>`; renewal (new transactionId, same original) extends `currentPeriodEnd` and grants again; monthly → yearly upgrade grants yearly credits now; Sandbox tx for an unlisted phone → `NOT_GATED`; route returns 400 on bad JWS and 403 for `X-App-Platform: android`.
- [ ] Step 2: run → FAIL.
- [ ] Step 3: implement.
- [ ] Step 4: run tests → PASS.
- [ ] Step 5: commit `feat(payments): apply Apple transactions for credits and Pro`.

### Task 4: App Store Server Notifications

**Files:**
- Create: `src/lib/payments/apple/notifications.ts`, `src/app/api/payments/apple/notifications/route.ts`
- Modify: `src/lib/payments/refund.ts` / `src/lib/pro/manage.ts` only if `applyRefund` / `cancelProNow` call Stripe for a row with no `stripeSubscriptionId` (must skip Stripe for Apple rows)
- Test: `src/__tests__/payments/apple-notifications.test.ts`

**Interfaces:**
- Consumes: `verifyAppleNotification`, `applyAppleTransaction`, `applyRefund`, `endProLocally`, Pro notices (`PRO_FAILED_*`, `PRO_ENDED_*`).
- Produces: `handleAppleNotification(n): Promise<"ok" | "ignored">`: `SUBSCRIBED`, `DID_RENEW` → `applyAppleTransaction(tx)`; `DID_CHANGE_RENEWAL_STATUS` → `cancelAtPeriodEnd = !autoRenewStatus`; `DID_FAIL_TO_RENEW` → `PAST_DUE` + failed notice (Apple copy: no "card" wording — use «تعذّر تجديد اشتراك Pro عبر Apple. حدّث طريقة الدفع في إعدادات Apple.»); `EXPIRED`, `GRACE_PERIOD_EXPIRED` → `endProLocally` + ended notice; `REFUND` → `applyRefund({ paymentId })` of the Payment with that `appleTransactionId`; `DID_CHANGE_RENEWAL_PREF` → ignored (plan changes on the next `DID_RENEW`); others → `ignored`. Route: POST `{ signedPayload }`, 400 on bad signature, else 200 always (errors logged with `[apple]`).

- [ ] Step 1: tests for each type above with verification mocked; refund of a credit pack calls `applyRefund` once; unknown type → 200 `ignored`.
- [ ] Step 2: run → FAIL.
- [ ] Step 3: implement.
- [ ] Step 4: run → PASS.
- [ ] Step 5: commit `feat(payments): App Store Server Notifications V2`.

### Task 5: Apple product ids on offers; Stripe refused for Apple members

**Files:**
- Modify: `src/app/api/payments/plans/route.ts`, `src/lib/pro/my-state.ts`, `src/app/api/pro/route.ts`, `src/app/api/payments/checkout/route.ts`, `src/app/api/pro/checkout/route.ts`
- Test: extend `src/__tests__/payments/checkout-routes.test.ts`, `src/__tests__/pro/` state test

**Interfaces:**
- Produces: each package in `/api/payments/plans` and each offer in `/api/pro` carries `appleProductId: string` only when `appleIapFor(phone, platformOf(request))`; `/api/pro` adds `store: "apple" | "stripe" | null` for the live subscription (apple when `appleOriginalTransactionId` set). Both Stripe checkout routes answer 403 `USE_APPLE_IAP` for an Apple-gated iOS request.

- [ ] Step 1: tests: gated ios request → `appleProductId` present and Stripe checkout 403; android request for same phone → no `appleProductId`.
- [ ] Step 2–4: fail, implement, pass.
- [ ] Step 5: commit `feat(payments): Apple product ids on offers`.

### Task 6: App — store service and models

**Files:**
- Modify: `naseebak_app/pubspec.yaml` (`in_app_purchase: ^3.2.3`, version `1.6.0+11`), `lib/features/auth/me.dart` (`appleIap`, `appleAccountToken`), `lib/features/credits/credits_repository.dart` (`CreditPackage.appleProductId`, `postAppleTransaction`), `lib/features/pro/pro_repository.dart` (`ProOffer.appleProductId`, `MyProState.store`)
- Create: `lib/features/store/apple_store.dart`
- Test: `naseebak_app/test/apple_store_test.dart`

**Interfaces:**
- Produces: `appleIapProvider = Provider<bool>` (me.appleIap && Platform.isIOS); `class AppleStore` (Riverpod `appleStoreProvider`) with `Future<Map<String, ProductDetails>> products(Set<String> ids)`, `Future<void> buy(ProductDetails p, {required bool consumable})` (passes `applicationUserName: me.appleAccountToken`), `Future<void> restore()`, `Stream<AppleStoreEvent> events`; `sealed class AppleStoreEvent` = `Applied(productId)`, `Already(productId)`, `NotApplied(message)`, `Pending()`, `Cancelled()`, `Failed(message)`. It listens to `InAppPurchase.instance.purchaseStream` from app start while signed in with `appleIap`; for `purchased`/`restored` it calls `CreditsRepository.postAppleTransaction(jws)` (`purchase.verificationData.serverVerificationData`) and calls `completePurchase` only after a 200 (`applied`/`already`/`not_applied`); then invalidates counts, `/api/pro`, me. `AppleStore` takes an `InAppPurchase`-like interface so tests inject a fake.

- [ ] Step 1: tests with a fake store + fake API: 200 applied → completePurchase called once, `Applied` event; 400 → not completed; `not_applied` → completed and `NotApplied` with the server message; `pending` status → `Pending`, nothing posted; `me.dart` parses `appleIap` (default false).
- [ ] Step 2: `cd naseebak_app && flutter test test/apple_store_test.dart` → FAIL.
- [ ] Step 3: `flutter pub add in_app_purchase`; implement.
- [ ] Step 4: run → PASS; `flutter analyze` clean.
- [ ] Step 5: commit `feat(app): Apple store service`.

### Task 7: App — credits and Pro screens on Apple

**Files:**
- Modify: `lib/features/credits/credits_screen.dart`, `lib/features/pro/pro_screen.dart`, `lib/features/pro/pro_section.dart`
- Test: `naseebak_app/test/apple_purchase_screens_test.dart`

**Interfaces:**
- Consumes: Task 6.
- Behaviour: when `appleIapProvider` is true, package cards and Pro plan cards show Apple's `ProductDetails.price` (fallback: hide the card when Apple has no product for its `appleProductId`), «شراء» / «اشترك الآن» call `AppleStore.buy`; no `launchUrl`, no Stripe polling; event lines from the copy in Global Constraints; «استعادة المشتريات» on the Pro screen; Apple Pro (`store == "apple"`) shows «إدارة الاشتراك من إعدادات Apple» opening `https://apps.apple.com/account/subscriptions` instead of cancel/resume. Everything else unchanged when false.

- [ ] Step 1: widget tests: appleIap true → Apple price text shown, tapping buy calls fake store with the right id and never opens a URL; Apple Pro → manage link, no cancel button; appleIap false → existing Stripe behaviour (existing tests still pass).
- [ ] Step 2–4: fail, implement, `flutter test` (whole suite) pass.
- [ ] Step 5: commit `feat(app): buy credits and Pro with Apple on iPhone`.

### Task 8: Local end-to-end, docs

**Files:**
- Create: `naseebak_app/ios/Products.storekit` (six products, ids above, prices $3.99/$7.99/$13.99 and weekly/monthly/yearly in one group) and wire it into the Runner scheme's StoreKit configuration
- Modify: `naseebak_app/CLAUDE.md` (Payments section), `CLAUDE.md` (open items: owner tasks), `.env.example` (`APPLE_IAP_PHONES`, `APPLE_APP_ID`, `APPLE_IAP_XCODE`)

- [ ] Step 1: local server with `APPLE_IAP_PHONES=962796922292 APPLE_IAP_XCODE=true ALLOW_BUILTIN_TEST_PHONES=true`; `pnpm db:push`.
- [ ] Step 2: run the app on an iOS simulator with the StoreKit config; sign in as 0796922292; buy 10 credits → balance +10; buy monthly Pro → Pro live with credits; restore → `already`; sign in as another number → no Apple buttons. Screenshots for the owner.
- [ ] Step 3: `pnpm vitest run` and `pnpm tsc --noEmit` and `flutter test` all pass.
- [ ] Step 4: update docs; commit `docs: Apple IAP owner steps and app notes`.
