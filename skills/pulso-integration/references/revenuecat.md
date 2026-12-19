# RevenueCat with Pulso

Two separate pieces — both are needed:

1. **Revenue (server-side, required for any money figures):** RevenueCat sends webhooks to the Pulso
   server. Client SDKs never send prices or amounts that count as revenue.
2. **Identity + subscription state (client-side):** the app links the RevenueCat customer to the
   Pulso user and reports entitlement changes and purchase-flow events, so revenue and issues can
   be attributed to users, platforms and experiments.

## 1. Webhook (one-time, done by the user in two dashboards)

1. In Pulso open the app → **Settings**. Copy the webhook URL
   (`<PUBLIC_URL>/v1/integrations/revenuecat/<appId>`) and the authorization header value (`rcw_…`).
   If the URL shows `localhost`, the server's `PUBLIC_URL` is wrong — RevenueCat must reach it over HTTPS.
2. In RevenueCat: **Project settings → Integrations → Webhooks** → add a webhook, paste the URL and
   the authorization header, choose environments. If you enable signing, save the signing secret in
   Pulso **Settings** too.
3. Send RevenueCat's test event. Pulso acknowledges `TEST` without recording a sale.

Facts to tell the user: deliveries are deduplicated by event ID, refunds count as negative revenue,
sandbox is excluded by default (toggle in **Revenue**), MRR is an estimate from the latest price
and period of active paid subscriptions, and historical purchases need a separate import.
The `rcw_…` header is a server secret: it goes into RevenueCat, never into app code.

## 2. Identity rule

Use the **same internal user ID** for `Purchases.logIn(userId)` and `pulso.identify(userId)`.
For anonymous RevenueCat users (no login), link the RevenueCat app user ID explicitly:
`pulso.linkRevenueCat(appUserId)`. The integrations below do this automatically.

Configure Purchases **before** creating/attaching the Pulso integration.

## JavaScript / React Native / Expo (`react-native-purchases`)

```ts
import Purchases from "react-native-purchases";
import RevenueCatUI from "react-native-purchases-ui";
import { createExpoPulso } from "@vdymirlabs/pulso-expo"; // or createPulso from @vdymirlabs/pulso
import { revenueCat, commerce } from "@vdymirlabs/pulso/revenuecat";

Purchases.configure({ apiKey: REVENUECAT_PUBLIC_SDK_KEY });

export const pulso = createExpoPulso({
  endpoint,
  publicKey,
  integrations: [revenueCat({ purchases: Purchases, entitlement: "pro" })],
});

// login
await Purchases.logIn(user.id);
await pulso.identify(user.id);

// purchase flows — call each in its own handler
const shop = commerce(pulso);
const showPaywall = () => shop.paywall(() => RevenueCatUI.presentPaywall());
const buy = () => shop.purchase(productId, () => Purchases.purchasePackage(selected));
const restore = () => shop.restore(() => Purchases.restorePurchases());
```

`revenueCat({ purchases, entitlement? })` listens to customer-info updates (needs
`getAppUserID`, `getCustomerInfo`, `addCustomerInfoUpdateListener`,
`removeCustomerInfoUpdateListener`), calls `linkRevenueCat`, sets the `premium` super property and
tracks `subscription_status` / `subscription_changed` with `{ premium, entitlements }`. It stays idle
without analytics consent. `commerce(client)` returns `{ paywall, purchase, restore }` and tracks
`paywall_viewed`/`paywall_closed`, `<kind>_started`, `_completed`, `_cancelled` (error with
`userCancelled`) or `_failed`. Purchases inside third-party paywall UIs are not seen by the wrappers.

## Swift (`RevenueCat` SDK)

```swift
// after Purchases.configure(withAPIKey:) and Purchases.shared.logIn(user.id)
let info = try await Purchases.shared.customerInfo()
await pulso.updateSubscription(
  Purchases.shared.appUserID, active: Array(info.entitlements.active.keys), entitlement: "pro")

// purchase-flow events; the default `cancelled` predicate only matches CancellationError,
// so pass one that recognises your purchase library's cancellation.
let result = try await pulso.commerce("purchase", product: package.storeProduct.productIdentifier) {
  try await Purchases.shared.purchase(package: package)
}
```

`updateSubscription(_ id:, active:, entitlement:)` links the RevenueCat ID when it changes, sets the
`premium` super property and tracks `subscription_status`/`subscription_changed`. Call it at launch
and whenever customer info changes (for example from `Purchases.shared.customerInfoStream`).
`commerce(_ kind:, product:, cancelled:, action:)` with kind `"purchase"`, `"restore"` or `"paywall"`.

## Android (Kotlin, `com.revenuecat.purchases`)

```kotlin
// after Purchases.configure(...) and logIn(user.id)
Purchases.sharedInstance.getCustomerInfoWith(onError = {}) { info ->
    pulso.updateSubscription(
        Purchases.sharedInstance.appUserID, info.entitlements.active.keys.toList(), entitlement = "pro")
}
```

Call it again from your `UpdatedCustomerInfoListener`. `pulso.commerce(kind, product, cancelled) { … }`
wraps **synchronous** actions only; for callback/coroutine purchase APIs track the same names
manually: `purchase_started`, then `purchase_completed` / `purchase_cancelled` / `purchase_failed`
with `mapOf("product" to productId)`.

## Flutter (`purchases_flutter`)

```dart
final info = await Purchases.getCustomerInfo();
pulso.updateSubscription(await Purchases.appUserID, info.entitlements.active.keys.toList(),
    entitlement: 'pro');
Purchases.addCustomerInfoUpdateListener((info) async => pulso.updateSubscription(
    await Purchases.appUserID, info.entitlements.active.keys.toList(), entitlement: 'pro'));

await pulso.commerce('purchase', () => Purchases.purchasePackage(package),
    product: package.storeProduct.identifier,
    cancelled: (e) => e is PlatformException &&
        PurchasesErrorHelper.getErrorCode(e) == PurchasesErrorCode.purchaseCancelledError);
```

## KMP

`pulso.updateSubscription(id, active, entitlement)` and `pulso.commerce(kind, product, cancelled) { … }`
exist on `dev.pulso.shared.Pulso` with the same semantics; feed them from the platform RevenueCat SDK.

The RevenueCat-side calls above (`customerInfo()`, `appUserID`, `getCustomerInfoWith`,
`purchasePackage`, error helpers) belong to RevenueCat's SDKs and change between major versions —
check them against the version installed in the project. The Pulso-side calls are exact.

## Verify

Make a sandbox purchase, then check **Live** for `purchase_started`/`purchase_completed` and
`subscription_changed`, the user's timeline under **Users**, and **Revenue** with sandbox included.
