import type { DB } from "./db.ts";
import { fillDays, ratio, round, reader, type Range, type Row } from "./metrics-base.ts";
import { DAY, nowMillis } from "./util.ts";

/** Subscriptions and revenue, from RevenueCat events. */
export const createRevenueMetrics = (db: DB) => {
  const { all, get } = reader(db);
  const PERIODS = [7, 30, 91, 182, 365];
  const nearestPeriod = (days: number) =>
    PERIODS.reduce((best, p) => (Math.abs(p - days) < Math.abs(best - days) ? p : best), 30);
  const DEFAULT_COMMISSION = 0.15;

  const subscriptions = (appId: string, includeSandbox: boolean, now = nowMillis()) => {
    const rows = all(
      `SELECT type, app_user_id, user_key, product_id, period_type, store, price_usd, ts, purchased_at, expiration_at, original_transaction_id
       FROM revenue_events WHERE app_id = ? ${includeSandbox ? "" : "AND (environment IS NULL OR environment = 'PRODUCTION')"} ORDER BY ts`,
      appId,
    );
    type Sub = {
      key: string;
      userKey: string | null;
      productId: string | null;
      store: string | null;
      status: string;
      periodType: string | null;
      expiresAt: number | null;
      willRenew: boolean;
      billingIssue: boolean;
      lastPrice: number | null;
      periodDays: number | null;
    };
    const subs = new Map<string, Sub>();
    for (const e of rows) {
      if (e.type === "NON_RENEWING_PURCHASE" || !e.product_id) continue;
      const key = e.original_transaction_id ?? `${e.app_user_id}|${e.product_id}`;
      const sub: Sub = subs.get(key) ?? {
        key,
        userKey: e.user_key,
        productId: e.product_id,
        store: e.store,
        status: "active",
        periodType: e.period_type,
        expiresAt: null,
        willRenew: true,
        billingIssue: false,
        lastPrice: null,
        periodDays: null,
      };
      sub.userKey = e.user_key ?? sub.userKey;
      // Each event carries the current expiration (a refund brings it earlier), so the latest event wins.
      if (e.expiration_at) sub.expiresAt = e.expiration_at;
      switch (e.type) {
        case "INITIAL_PURCHASE":
        case "RENEWAL":
        case "PRODUCT_CHANGE":
        case "UNCANCELLATION":
        case "SUBSCRIPTION_EXTENDED":
          sub.willRenew = true;
          sub.billingIssue = false;
          if (e.period_type) sub.periodType = e.period_type;
          if (e.product_id) sub.productId = e.product_id;
          break;
        case "CANCELLATION":
          sub.willRenew = false;
          break;
        case "BILLING_ISSUE":
          sub.billingIssue = true;
          break;
        case "EXPIRATION":
          sub.expiresAt = Math.min(sub.expiresAt ?? e.ts, e.ts);
          sub.willRenew = false;
          break;
      }
      if (e.price_usd > 0 && e.purchased_at && e.expiration_at) {
        sub.lastPrice = e.price_usd;
        sub.periodDays = nearestPeriod((e.expiration_at - e.purchased_at) / DAY);
      }
      subs.set(key, sub);
    }
    for (const sub of subs.values()) {
      const live = sub.expiresAt !== null && sub.expiresAt > now;
      sub.status = !live ? "expired" : sub.periodType === "TRIAL" ? "trial" : sub.billingIssue ? "billing_issue" : "active";
    }
    return [...subs.values()];
  };

  const revenue = (appId: string, r: Range, includeSandbox = false) => {
    const env = includeSandbox ? "" : "AND (environment IS NULL OR environment = 'PRODUCTION')";
    const inRange = all(
      `SELECT type, user_key, product_id, period_type, store, country, price_usd, tax_pct, commission_pct, is_trial_conversion, ts
       FROM revenue_events WHERE app_id = ? AND ts BETWEEN ? AND ? ${env}`,
      appId,
      r.from,
      r.to,
    );
    let gross = 0;
    let refunds = 0;
    let proceeds = 0;
    const payers = new Set<string>();
    let trialsStarted = 0;
    let trialConversions = 0;
    let newPaid = 0;
    let churned = 0;
    const byProduct = new Map<string, { product: string; revenue: number; transactions: number }>();
    const byStore = new Map<string, number>();
    const byCountry = new Map<string, number>();
    const byDay = new Map<number, { revenue: number; refunds: number }>();
    for (const e of inRange) {
      const price = Number(e.price_usd ?? 0);
      const day = Math.floor(e.ts / DAY);
      const d = byDay.get(day) ?? { revenue: 0, refunds: 0 };
      if (price > 0) {
        gross += price;
        proceeds += price * (1 - (e.tax_pct ?? 0) - (e.commission_pct ?? DEFAULT_COMMISSION));
        if (e.user_key) payers.add(e.user_key);
        d.revenue += price;
        const p = byProduct.get(e.product_id ?? "?") ?? { product: e.product_id ?? "?", revenue: 0, transactions: 0 };
        p.revenue += price;
        p.transactions++;
        byProduct.set(p.product, p);
        byStore.set(e.store ?? "?", (byStore.get(e.store ?? "?") ?? 0) + price);
        byCountry.set(e.country ?? "?", (byCountry.get(e.country ?? "?") ?? 0) + price);
      } else if (price < 0) {
        refunds += price;
        proceeds += price * (1 - (e.tax_pct ?? 0) - (e.commission_pct ?? DEFAULT_COMMISSION));
        d.refunds += price;
      }
      byDay.set(day, d);
      if (e.type === "INITIAL_PURCHASE" && e.period_type === "TRIAL") trialsStarted++;
      // A new paid subscription is a direct purchase or a trial's first paid period.
      if (e.type === "INITIAL_PURCHASE" && e.period_type !== "TRIAL") newPaid++;
      if (e.type === "RENEWAL" && e.is_trial_conversion === 1) {
        trialConversions++;
        newPaid++;
      }
      if (e.type === "EXPIRATION" && e.period_type !== "TRIAL") churned++;
    }

    const subs = subscriptions(appId, includeSandbox);
    const active = subs.filter((s) => s.status === "active" || s.status === "billing_issue");
    const mrr = active.reduce((sum, s) => sum + (s.lastPrice && s.periodDays ? (s.lastPrice * 30.4375) / s.periodDays : 0), 0);
    const activeUsers = Number(
      get("SELECT COUNT(DISTINCT user_key) n FROM sessions WHERE app_id = ? AND started_at BETWEEN ? AND ?", appId, r.from, r.to)
        .n ?? 0,
    );
    const net = gross + refunds;

    // Usage of each buyer in the period: whether they appear in this app's sessions, and their latest platform.
    // Looked up once per user, because large apps have many purchases per user.
    const payerList = [...payers];
    const hasSession = db.prepare("SELECT 1 FROM sessions WHERE app_id = ? AND user_key = ? LIMIT 1");
    const platformOf = db.prepare(
      "SELECT platform FROM sessions WHERE app_id = ? AND user_key = ? AND platform IS NOT NULL ORDER BY last_seen DESC LIMIT 1",
    );
    const usageOf = new Map<string, { linked: boolean; platform: string | null }>();
    const usageOfBuyer = (userKey: string) => {
      let found = usageOf.get(userKey);
      if (!found) {
        const linked = hasSession.get(appId, userKey) !== undefined;
        const latest = linked ? (platformOf.get(appId, userKey) as Row | undefined) : undefined;
        found = { linked, platform: latest?.platform ?? null };
        usageOf.set(userKey, found);
      }
      return found;
    };
    const byPlatform = new Map<string, number>();
    // Coverage: production revenue rows in the period whose buyer also appears in this app's sessions. RevenueCat
    // anonymous IDs and users who never opened an instrumented build cannot be joined with usage.
    let linkedRevenueEvents = 0;
    for (const e of inRange) {
      const buyer = e.user_key === null ? null : usageOfBuyer(e.user_key);
      if (buyer?.linked) linkedRevenueEvents++;
      if (!(e.price_usd > 0)) continue;
      const platform = buyer?.platform ?? "No usage data";
      byPlatform.set(platform, (byPlatform.get(platform) ?? 0) + e.price_usd);
    }
    // Compared here and not in SQL, where the query would carry one parameter per active subscriber.
    const activeKeys = new Set(active.map((s) => s.userKey).filter((k) => !!k));
    const crashedPayers = activeKeys.size
      ? all(
          `SELECT DISTINCT user_key FROM sessions WHERE app_id = ? AND crashed = 1 AND started_at BETWEEN ? AND ?`,
          appId,
          r.from,
          r.to,
        ).filter((x) => activeKeys.has(x.user_key)).length
      : 0;
    const atRiskMrr = active
      .filter((s) => s.billingIssue || !s.willRenew)
      .reduce((sum, s) => sum + (s.lastPrice && s.periodDays ? (s.lastPrice * 30.4375) / s.periodDays : 0), 0);

    const sortDesc = (m: Map<string, number>) =>
      [...m.entries()]
        .map(([key, value]) => ({ key, revenue: round(value) }))
        .sort((a, b) => (b.revenue ?? 0) - (a.revenue ?? 0));

    return {
      kpis: {
        grossRevenue: round(gross),
        refunds: round(refunds),
        netRevenue: round(net),
        proceeds: round(proceeds),
        mrr: round(mrr),
        arr: round(mrr * 12),
        activeSubscriptions: active.length,
        activeTrials: subs.filter((s) => s.status === "trial").length,
        billingIssues: subs.filter((s) => s.status === "billing_issue").length,
        cancelledButActive: active.filter((s) => !s.willRenew).length,
        atRiskMrr: round(atRiskMrr),
        newPaidSubscriptions: newPaid,
        trialsStarted,
        trialConversions,
        churned,
        payingUsers: payers.size,
        arpu: activeUsers > 0 ? round(net / activeUsers, 3) : null,
        arppu: payers.size > 0 ? round(net / payers.size) : null,
        payerConversion: ratio(payerList.filter((k) => !k.startsWith("$RCAnonymousID")).length, activeUsers),
        payersWithCrashes: crashedPayers,
      },
      daily: fillDays(
        r,
        [...byDay.entries()].map(([day, v]) => ({ day, revenue: round(v.revenue), refunds: round(v.refunds) })),
        () => ({ revenue: 0, refunds: 0 }),
      ),
      byProduct: [...byProduct.values()]
        .map((p) => ({ ...p, revenue: round(p.revenue) }))
        .sort((a, b) => (b.revenue ?? 0) - (a.revenue ?? 0)),
      byStore: sortDesc(byStore),
      byCountry: sortDesc(byCountry).slice(0, 15),
      byPlatform: sortDesc(byPlatform),
      coverage: {
        revenueEvents: inRange.length,
        linkedRevenueEvents,
      },
      recent: all(
        `SELECT id, type, app_user_id, user_key, product_id, period_type, store, environment, price_usd, currency, price_local, country, cancel_reason, ts
         FROM revenue_events WHERE app_id = ? ${env} ORDER BY ts DESC LIMIT 50`,
        appId,
      ),
    };
  };

  /** Net production revenue (purchases minus refunds) in [from, to], as `revenue` reports it in `netRevenue`. */
  const netRevenue = (appId: string, from: number, to: number) =>
    round(
      Number(
        get(
          "SELECT TOTAL(price_usd) n FROM revenue_events WHERE app_id = ? AND ts BETWEEN ? AND ? AND (environment IS NULL OR environment = 'PRODUCTION')",
          appId,
          from,
          to,
        ).n,
      ),
    ) ?? 0;

  return { subscriptions, revenue, netRevenue };
};
