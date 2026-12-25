# @vdymirlabs/pulso-revenuecat

Connect [RevenueCat](https://www.revenuecat.com) to [Pulso](https://github.com/Vdymir/pulso) in React Native and Expo apps. The `revenueCat()` integration links each RevenueCat customer to the Pulso user, keeps a `premium` property on every event and records subscription changes. The `commerce()` helper wraps paywalls, purchases and restores so you can measure each step of the purchase flow. Revenue itself comes from RevenueCat webhooks sent to your Pulso server, so you can see which errors, releases and funnels affect paying customers. The package re-exports `@vdymirlabs/pulso/revenuecat`, so both import paths are equivalent.

## Prerequisites

- A React Native or Expo app with [`react-native-purchases`](https://www.npmjs.com/package/react-native-purchases) installed and configured. Any object with `getAppUserID`, `getCustomerInfo`, `addCustomerInfoUpdateListener` and `removeCustomerInfoUpdateListener` works. `react-native-purchases-ui` is only needed for RevenueCat paywalls. This package never imports either of them: you pass your configured `Purchases` object as `revenueCat({ purchases })`, so they are not peer dependencies and you install them yourself.
- A Pulso client from `@vdymirlabs/pulso` or [`@vdymirlabs/pulso-expo`](https://www.npmjs.com/package/@vdymirlabs/pulso-expo). Keep every `@vdymirlabs/pulso*` package on the same version.
- A running Pulso server reachable from the internet over HTTPS, with `PUBLIC_URL` set so the dashboard shows the right webhook URL. See [Deploy](https://github.com/Vdymir/pulso/blob/main/README.md#deploy) and [Run locally](https://github.com/Vdymir/pulso/blob/main/README.md#run-locally).
- An app created in the Pulso dashboard and its public key (`pk_...`) from **Settings**. Clients only ever use the public key. The webhook authorization (`rcw_...`), the admin token and API tokens never go in the app: the SDK refuses them and stays disabled.
- On the RevenueCat side: a project with your app, products and entitlements, and permission to add a webhook under **Project settings → Integrations → Webhooks**.

## Installation

```sh
npm install @vdymirlabs/pulso @vdymirlabs/pulso-revenuecat   # or: bun add / pnpm add / yarn add
npx expo install react-native-purchases react-native-purchases-ui
```

## Step-by-step setup

1. **Send revenue to Pulso.** In Pulso, open **Settings** for the app and copy the webhook URL (`https://pulso.example.invalid/v1/integrations/revenuecat/<appId>`) and the authorization header. In RevenueCat, add a webhook under **Project settings → Integrations → Webhooks**, paste both values and choose the environments. If you enable signing, save the signing secret in Pulso too.
2. **Test the webhook.** Send a test event from RevenueCat. Pulso acknowledges `TEST` without recording a sale.
3. **Configure Purchases before the Pulso client**, then add the integration:

   ```ts
   import Purchases from "react-native-purchases";
   import { createExpoPulso } from "@vdymirlabs/pulso-expo";
   import { revenueCat } from "@vdymirlabs/pulso-revenuecat";

   Purchases.configure({ apiKey: process.env.EXPO_PUBLIC_REVENUECAT_KEY ?? "" });

   export const pulso = createExpoPulso({
     endpoint: "https://pulso.example.invalid",
     publicKey: "pk_demo",
     integrations: [revenueCat({ purchases: Purchases, entitlement: "pro" })],
   });
   ```

4. **Use the same user ID in both systems** when a user signs in and out:

   ```ts
   export async function signIn(userId: string) {
     await Purchases.logIn(userId);
     await pulso.identify(userId);
   }

   export async function signOut() {
     await Purchases.logOut();
     await pulso.reset();
   }
   ```

5. **Wrap the purchase flow** with `commerce()`, as shown below.

## Usage

### `revenueCat({ purchases, entitlement? })`

An integration for the client's `integrations` array. At start and on every customer info update it:

- calls `client.linkRevenueCat(appUserId)` when the RevenueCat app user ID changes, so webhook revenue is attributed even to anonymous customers;
- sets the super property `premium`: `true` when `entitlement` is active, or when any entitlement is active if you omit it;
- tracks `subscription_status` once and `subscription_changed` when the active entitlements change, with `{ premium, entitlements }`.

### `commerce(client)`

Returns `paywall`, `purchase` and `restore` wrappers. Each runs your action, records its outcome and returns its result or rethrows its error:

```ts
import Purchases, { type PurchasesPackage } from "react-native-purchases";
import RevenueCatUI from "react-native-purchases-ui";
import { commerce } from "@vdymirlabs/pulso-revenuecat";
import { pulso } from "./pulso";

const shop = commerce(pulso);

export const showPaywall = () => shop.paywall(() => RevenueCatUI.presentPaywall());
export const buy = (pkg: PurchasesPackage) => shop.purchase(pkg.product.identifier, () => Purchases.purchasePackage(pkg));
export const restore = () => shop.restore(() => Purchases.restorePurchases());
```

| Wrapper                     | Events                                                                                                |
| --------------------------- | ----------------------------------------------------------------------------------------------------- |
| `paywall(action)`           | `paywall_viewed`, then `paywall_closed`; `paywall_failed` or `paywall_cancelled` if the action throws |
| `purchase(product, action)` | `purchase_started`, then `purchase_completed`, `purchase_cancelled` or `purchase_failed`              |
| `restore(action)`           | `restore_started`, then `restore_completed`, `restore_cancelled` or `restore_failed`                  |

An error with `userCancelled: true`, as thrown by `react-native-purchases`, counts as cancelled. Purchases made inside a RevenueCat paywall are not reported by `paywall()`; the webhook still records their revenue.

### On the server

Pulso deduplicates webhook deliveries by event ID, counts refunds as negative revenue and excludes sandbox events by default. MRR is an estimate from the latest price and billing period of active paid subscriptions. Historical purchases need a separate import.

## Privacy and consent

The integration and the wrappers follow the analytics consent switch, which is separate from crashes and performance. Without analytics consent, `revenueCat()` links no customer and sends nothing, and starts again when consent is granted. RevenueCat webhooks can carry `subscriber_attributes` such as email or phone number; Pulso drops them before storing a webhook. Erasing a user in Pulso does not delete their data in RevenueCat.

## Documentation

- [RevenueCat integration guide](https://github.com/Vdymir/pulso/blob/main/docs/integrations.md#revenuecat)
- [Connect RevenueCat (webhook setup)](https://github.com/Vdymir/pulso/blob/main/README.md#connect-revenuecat)
- [Privacy: RevenueCat data](https://github.com/Vdymir/pulso/blob/main/docs/privacy.md#revenuecat)
- [SDK reference](https://github.com/Vdymir/pulso/blob/main/docs/sdk.md)
- [Funnels](https://github.com/Vdymir/pulso/blob/main/docs/funnels.md)

## License

MIT
