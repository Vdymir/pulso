import { DAY } from "./util.ts";
import type { AppSpec } from "./seed-apps.ts";
import { between, chance, pick, rand, restartRandom, uid } from "./seed-random.ts";

export type PlanChange = { at: number; plan: "pro" | "free" };

/** The RevenueCat events of one subscription from its trial until now, and when it changes the user's plan. */
export const subscribe = (input: {
  rcId: string;
  product: AppSpec["products"][number];
  store: string;
  at: number;
  now: number;
}) => {
  const { rcId, product, store, at, now } = input;
  const revenue: Record<string, unknown>[] = [];
  const planChanges: PlanChange[] = [];
  const otx = uid();
  const country = pick(["MX", "ES", "CO", "AR", "US", "CL"]);
  const common = {
    app_user_id: rcId,
    original_app_user_id: rcId,
    product_id: product.id,
    original_transaction_id: otx,
    store,
    environment: chance(0.03) ? "SANDBOX" : "PRODUCTION",
    currency: "USD",
    country_code: country,
    commission_percentage: 0.15,
    tax_percentage: 0.08,
  };
  revenue.push({
    ...common,
    id: uid(),
    type: "INITIAL_PURCHASE",
    period_type: "TRIAL",
    price: 0,
    purchased_at_ms: at,
    expiration_at_ms: at + product.trialDays * DAY,
    event_timestamp_ms: at,
  });
  let periodStart = at + product.trialDays * DAY;
  // Renewals happen up to the current time, so they must not decide what the user does next.
  const next = Math.floor(rand() * 2 ** 32);
  if (chance(0.45)) {
    planChanges.push({ at: periodStart, plan: "free" });
    if (periodStart < now)
      revenue.push({
        ...common,
        id: uid(),
        type: "EXPIRATION",
        period_type: "TRIAL",
        expiration_reason: "UNSUBSCRIBE",
        event_timestamp_ms: periodStart,
        expiration_at_ms: periodStart,
      });
  } else {
    let renewal = 1;
    planChanges.push({ at: periodStart, plan: "pro" });
    while (periodStart < now) {
      const end = periodStart + product.periodDays * DAY;
      revenue.push({
        ...common,
        id: uid(),
        type: "RENEWAL",
        period_type: "NORMAL",
        is_trial_conversion: renewal === 1,
        renewal_number: renewal,
        price: product.price,
        price_in_purchased_currency: product.price,
        purchased_at_ms: periodStart,
        expiration_at_ms: end,
        event_timestamp_ms: periodStart,
      });
      if (chance(0.03)) {
        const when = periodStart + between(1, 5) * DAY;
        planChanges.push({ at: when, plan: "free" }); // refunded
        if (when < now)
          revenue.push({
            ...common,
            id: uid(),
            type: "CANCELLATION",
            cancel_reason: "CUSTOMER_SUPPORT",
            price: -product.price,
            price_in_purchased_currency: -product.price,
            expiration_at_ms: when,
            event_timestamp_ms: when,
          });
        break;
      }
      if (chance(0.12)) {
        const when = periodStart + between(2, product.periodDays - 1) * DAY;
        planChanges.push({ at: end, plan: "free" }); // canceled: access lasts until the period ends
        if (when < now)
          revenue.push({
            ...common,
            id: uid(),
            type: "CANCELLATION",
            cancel_reason: "UNSUBSCRIBE",
            expiration_at_ms: end,
            event_timestamp_ms: when,
          });
        if (end < now)
          revenue.push({
            ...common,
            id: uid(),
            type: "EXPIRATION",
            period_type: "NORMAL",
            expiration_reason: "UNSUBSCRIBE",
            expiration_at_ms: end,
            event_timestamp_ms: end,
          });
        break;
      }
      if (chance(0.03) && end > now)
        revenue.push({
          ...common,
          id: uid(),
          type: "BILLING_ISSUE",
          event_timestamp_ms: now - between(0, 3) * DAY,
          expiration_at_ms: end,
        });
      periodStart = end;
      renewal++;
    }
  }
  restartRandom(next);
  return { revenue, planChanges };
};
