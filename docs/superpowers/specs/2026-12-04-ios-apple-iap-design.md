# iPhone in-app purchase (Apple) for credits and Pro — design

Date: 2026-12-04 · Status: draft for owner approval

## Intent

Members on the iPhone app buy credit packages and Pro membership with Apple's in-app purchase (StoreKit) instead of
Stripe in the browser. Apple's review requires its own billing for digital goods; Stripe stays for the website and
Android. For now only **one account** gets it: phone **962796922292** (0796922292, سارة — also the Apple review
login). Turning it on for everyone later must be a setting change, not a new app build.

## Goals

- iPhone app, gated account: the credits screen sells the credit packages through Apple; the Pro screen sells the
  weekly / monthly / yearly plans through Apple as auto-renewing subscriptions.
- Credits land on the account once per Apple transaction, even if the app retries, crashes, or Apple re-sends.
- Apple Pro behaves like Stripe Pro everywhere on the server: badge, media sending, credit grants on each renewal,
  yearly monthly drip, end of membership, refund taking back credits.
- Restore purchases button (Apple requires it for subscriptions).
- Everyone else sees exactly what they see today.

## Non-goals

- No Google Play billing (Android keeps Stripe).
- No price changes on the website or Android.
- No admin UI for Apple products in this round (product ids are fixed in code; prices live in App Store Connect).
- No sale-offer bonus credits on Apple purchases in this round.

## Anti-goals

- A gated account sees both Stripe and Apple buttons on iPhone (Apple rejects that). On iPhone with Apple IAP on, the
  Stripe buy buttons are gone.
- Credits granted from an unverified or forged receipt, or twice for one transaction.
- Apple Pro that stays live after Apple ends or refunds it, or ends while Apple still charges.

## Constraints

- Apple prices are App Store Connect price points (USD tiers / local equivalents), not our JOD/SAR prices.
- Bundle id `com.naseebak.naseebakApp`. Product ids (owner creates them in App Store Connect):
  - Consumables: `com.naseebak.credits.10`, `com.naseebak.credits.25`, `com.naseebak.credits.50`
    (credits = 10 / 25 / 50, fixed in server code; suggested prices $3.99 / $7.99 / $13.99).
  - Auto-renewable subscriptions, one group «Naseebak Pro»: `com.naseebak.pro.weekly`, `com.naseebak.pro.monthly`,
    `com.naseebak.pro.yearly`. Credits per grant come from the member's country Pro plan config (Admin → Countries),
    as for Stripe.
- Apple review and TestFlight purchases are **sandbox**: the server accepts sandbox transactions only for phones on
  the Apple list.
- Ships with a new iPhone app build (1.6.0); the server part is additive and inert until the setting is filled.

## Approaches

- **A. Own server verifies Apple directly (chosen).** App buys with `in_app_purchase`; the server verifies Apple's
  signed transactions with Apple's official `@apple/app-store-server-library` and receives App Store Server
  Notifications V2 for renewals, expiry, refunds. Most code, no third party, no extra fee, data stays on our server.
- B. RevenueCat between app and server. Less receipt code, but a new vendor with purchase data, 1% over $2.5k/month,
  and its webhook still has to be mapped into `ProSubscription` — saves less than it seems.
- C. Verify only the first purchase, app reports renewals. Cheapest, but Pro state drifts from Apple's (live after
  refund, lapsed while charged). Rejected.
- The existing Stripe account can't take App Store payments, so it doesn't change this choice; it stays for web
  and Android.

Owner asked for a recommendation and took A (2026-12-04).

## Design

### Gate

- New server env `APPLE_IAP_PHONES` (comma list, like `EXTRA_TEST_PHONES`), set to `962796922292`.
- `appleIapFor(phone, platform)` = platform is `ios` (the app's `X-App-Platform` header) and phone on the list.
- `/api/mobile/me` gains `appleIap: boolean`. When true it also returns `appPayments: true` (overriding the
  test-account rule for this number only), so all existing purchase surfaces show.
- Server routes that sell through Apple refuse any account where `appleIapFor` is false.
- Stripe checkout routes refuse requests from that account on the iPhone app (defence against an old screen).

### App (Flutter)

- Add `in_app_purchase` (StoreKit 2 path). A `StoreController` (Riverpod) starts the purchase-stream listener at app
  start when signed in and `appleIap` is true, queries the six products, and finishes transactions only after the
  server confirms.
- Credits screen: when `appleIap`, package cards come from `/api/payments/plans` (ids, credits) matched to the
  StoreKit products by `appleProductId`, priced with Apple's localized price; «شراء» calls `buyConsumable`.
- Pro screen: same, plans with `appleProductId`, `buyNonConsumable` on the subscription product; «إدارة الاشتراك»
  opens Apple's manage-subscriptions page (cancel/resume buttons hidden for Apple Pro); «استعادة المشتريات» calls
  `restorePurchases`.
- On a purchased / restored update, the app sends the signed transaction (JWS) to
  `POST /api/payments/apple/transactions`, then refreshes counts / `/api/pro`, then `completePurchase`. A failed
  send leaves the transaction unfinished, so StoreKit re-delivers it on the next launch.
- Pending (Ask to Buy) and cancelled states show short Arabic lines; nothing is credited.

### Server

- Dependency `@apple/app-store-server-library`; Apple root certificates (Apple Root CA G2/G3, public) committed under
  `src/lib/payments/apple/certs/`. `SignedDataVerifier` for Production and Sandbox, bundle id above; app Apple id
  from env `APPLE_APP_ID` (needed for production verification).
- Schema (additive): `PaymentProvider.APPLE`; `Payment.appleTransactionId String? @unique`;
  `ProSubscription.appleOriginalTransactionId String? @unique`; `ProSubscription.appleEnvironment String?`; `User.appleAccountToken String? @unique`.
- `POST /api/payments/apple/transactions` (Bearer, gated): verify JWS → reject wrong bundle / unknown product /
  sandbox for a non-listed phone → the `appAccountToken` (a UUID the app derives from the user id and passes at
  purchase) must match the caller when present.
  - Consumable: in one transaction create a COMPLETED `Payment` (provider APPLE, type PACKAGE, planName = package id,
    amount from Apple's `price`/`currency` when present) with `appleTransactionId`, increment credits; a unique-key
    clash means already credited → return `already`. Ledger row + notice as in `fulfilCheckoutSession`.
  - Subscription: upsert `ProSubscription` by `appleOriginalTransactionId` (plan from product id, country from the
    member, `currentPeriodEnd` = `expiresDate`), create the Payment row for this `transactionId`, grant credits with
    `grantProCredits` key `apple:<transactionId>` (yearly: first month + drip as Stripe yearly). Refuse if the member
    already has a live Stripe Pro (`ALREADY_PRO`).
- `POST /api/payments/apple/notifications` (public, Apple calls it): verify the signed payload, then:
  `SUBSCRIBED` / `DID_RENEW` → same path as above (renewal = new transactionId → new grant);
  `DID_CHANGE_RENEWAL_STATUS` → `cancelAtPeriodEnd`; `DID_FAIL_TO_RENEW` → PAST_DUE (+ existing failed notice);
  `EXPIRED` / `GRACE_PERIOD_EXPIRED` → ENDED (+ existing ended notice); `REFUND` → mark Payment REFUNDED and take
  credits back like the existing refund path (`lib/payments/refund`), ending Pro if it was a subscription
  transaction; `DID_CHANGE_RENEWAL_PREF` (plan switch) → plan updated at next renewal. Unknown types → 200, logged.
  Always answer 200 after a successful verify so Apple stops retrying; 400 on a bad signature.
- `/api/payments/plans` and `/api/pro` add `appleProductId` to each offer when the caller is `appleIap`.
- Account deletion / pause: Apple subscriptions can't be cancelled by us. Decided during the build: a pause or deletion
  *request* leaves a live Apple Pro row live, and the leave notice tells the member to cancel in Apple settings (copy
  variant); the deletion cron (the account actually going) ends the row locally.

### Edge cases (builder's calls, 2026-12-04)

- **Refuse before Apple charges.** The app shows Apple buy buttons only where the server says the member can buy
  (`canBuy`, not already Pro, plan sold in their country). If the server still refuses a transaction Apple already
  charged (live Stripe Pro, gate off, sandbox for an unlisted phone), it records the Payment as `APPLE_NOT_APPLIED`,
  grants nothing, sends the admin alert, and answers `{status:"not_applied"}`; the app finishes the transaction (so it
  never loops) and tells the member to ask Apple for a refund. A bad signature or wrong bundle is answered 400 and the
  app does not finish (it may be a transient error).
- **One Apple ID, two accounts.** The app always passes `appAccountToken` = a UUID stored on the user
  (`User.appleAccountToken`, created on first need). The server requires it to match the caller. An Apple
  subscription stays with the account it was bought on; a restore on another account gets `not_applied` with the line
  «هذا الاشتراك مرتبط بحساب آخر في نصيبك.». Notifications find the member by `appleOriginalTransactionId`, else by
  `appAccountToken`; so a `SUBSCRIBED` notice arriving before the app's post can create the subscription. The token is
  compared without regard to case. An `OTHER_ACCOUNT` refusal (like `NO_MEMBER`) is alerted but never recorded against
  the transaction id, so the owner's later post or Apple's notification still applies it (final review, 2026-12-04).
- **Plan switch.** An upgrade (Apple: new transaction at once) grants the new plan's credits immediately and restarts
  the yearly drip; the old period's credits are kept (Apple's prorated refund of an upgrade is not a `REFUND`
  notification). A downgrade applies at the next renewal (`DID_CHANGE_RENEWAL_PREF` only stores it).
- **Country config.** Apple offers show only for plans and packages the member's country sells today (same filters as
  Stripe). A renewal grants the `creditsPerGrant` stored on the subscription row, like Stripe renewals.
- **Turning it on for everyone.** `APPLE_IAP_PHONES=*` means every iPhone app member. Before that step, an iPhone
  member with Stripe Pro sees their Pro state with «إدارة الاشتراك من موقع نصيبك» and no Stripe buttons (only needed
  once it's on for everyone; with one number there are none).

### Owner tasks (outside code)

- App Store Connect: Paid Apps agreement + banking, create the 3 consumables and the subscription group with 3
  subscriptions (ids above), prices, review screenshots; set App Store Server Notifications V2 URL (production and
  sandbox) to `https://naseebak.com/api/payments/apple/notifications`; a sandbox tester account.
- Server `.env`: `APPLE_IAP_PHONES=962796922292`, `APPLE_APP_ID=<numeric app id>`.

## Testing

- Unit tests (vitest) for the gate, product-id mapping, the transaction handler (idempotent, wrong bundle, sandbox for
  non-listed phone, refund) with Apple verification stubbed.
- Local end to end with Xcode's StoreKit configuration file (`Products.storekit`) in the simulator, against the local
  server with verification in a test mode that accepts Xcode-signed transactions (local env only).
- Then TestFlight + sandbox account against production with the one number.

## Left to the builder

- File layout under `src/lib/payments/apple/` and `naseebak_app/lib/features/store/`.
- Exact Arabic copy for pending / cancelled / restore lines (follow existing tone).
- How the StoreKit config file is generated for local testing.
