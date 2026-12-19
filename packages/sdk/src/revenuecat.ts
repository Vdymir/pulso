import type { Integration, PulsoClient } from "./types.js";
type Info = { entitlements: { active: Record<string, unknown> } };
type Purchases = {
  getAppUserID(): Promise<string>;
  getCustomerInfo(): Promise<Info>;
  addCustomerInfoUpdateListener(fn: (info: Info) => void): unknown;
  removeCustomerInfoUpdateListener(fn: (info: Info) => void): unknown;
};

export function revenueCat({purchases, entitlement}: {purchases: Purchases; entitlement?: string}): Integration {
  return client => {
    let revision = 0, last = "", id = "";
    const update = async (info?: Info) => {
      const request = ++revision;
      const [current, customer] = await Promise.all([purchases.getAppUserID(), info ?? purchases.getCustomerInfo()]);
      if (request !== revision) return;
      if (current !== id) {
        id = current;
        client.linkRevenueCat(id);
        last = "";
      }
      const keys = Object.keys(customer.entitlements.active).sort();
      const premium = entitlement ? keys.includes(entitlement) : keys.length > 0;
      client.setSuperProperties({premium});
      const signature = JSON.stringify(keys);
      if (last !== signature) client.track(last ? "subscription_changed" : "subscription_status", {premium, entitlements:keys});
      last = signature;
    };
    const listener = (info?: Info) => { void update(info).catch(() => undefined); };
    purchases.addCustomerInfoUpdateListener(listener);
    listener();
    return () => { revision++; purchases.removeCustomerInfoUpdateListener(listener); };
  };
}
