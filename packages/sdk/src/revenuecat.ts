import type { AnyPulsoClient, Integration } from "./types.js";
export function commerce(client: AnyPulsoClient) {
  const run = async <T>(kind: "purchase" | "restore" | "paywall", action: () => Promise<T>, product?: string) => {
    client.track(kind === "paywall" ? "paywall_viewed" : kind + "_started", { product });
    try {
      const result = await action();
      if (kind !== "paywall") client.track(kind + "_completed", { product });
      return result;
    } catch (error) {
      const cancelled = (error as { userCancelled?: boolean } | null)?.userCancelled;
      client.track(kind + (cancelled ? "_cancelled" : "_failed"), { product });
      throw error;
    } finally {
      if (kind === "paywall") client.track("paywall_closed");
    }
  };
  return {
    purchase: <T>(product: string, action: () => Promise<T>) => run("purchase", action, product),
    restore: <T>(action: () => Promise<T>) => run("restore", action),
    paywall: <T>(action: () => Promise<T>) => run("paywall", action),
  };
}

type Info = { entitlements: { active: Record<string, unknown> } };
type Purchases = {
  getAppUserID(): Promise<string>;
  getCustomerInfo(): Promise<Info>;
  addCustomerInfoUpdateListener(fn: (info: Info) => void): unknown;
  removeCustomerInfoUpdateListener(fn: (info: Info) => void): unknown;
};

export function revenueCat({ purchases, entitlement }: { purchases: Purchases; entitlement?: string }): Integration {
  return (client) => {
    let revision = 0,
      last = "",
      id = "";
    const update = async (info?: Info) => {
      if (!client.getConsent().analytics) return;
      const session = client.getSessionId();
      const request = ++revision;
      const [current, customer] = await Promise.all([purchases.getAppUserID(), info ?? purchases.getCustomerInfo()]);
      if (request !== revision || session !== client.getSessionId() || !client.getConsent().analytics) return;
      if (current !== id) {
        id = current;
        client.linkRevenueCat(id);
        last = "";
      }
      const keys = Object.keys(customer.entitlements.active).sort();
      const premium = entitlement ? keys.includes(entitlement) : keys.length > 0;
      client.setSuperProperties({ premium });
      const signature = JSON.stringify(keys);
      if (last !== signature)
        client.track(last ? "subscription_changed" : "subscription_status", { premium, entitlements: keys });
      last = signature;
    };
    const listener = (info?: Info) => {
      void update(info).catch(() => undefined);
    };
    purchases.addCustomerInfoUpdateListener(listener);
    let enabled = client.getConsent().analytics;
    const stop = client.onConsentChange((c) => {
      if (c.analytics === enabled) return;
      enabled = c.analytics;
      revision++;
      id = "";
      last = "";
      if (enabled) listener();
    });
    listener();
    return () => {
      stop();
      revision++;
      purchases.removeCustomerInfoUpdateListener(listener);
    };
  };
}
