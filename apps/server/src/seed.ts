/**
 * Datos de demostración: 3 apps con 60 días de uso, errores, rendimiento, feedback, flags y
 * suscripciones de RevenueCat (trials, conversiones, renovaciones, cancelaciones y reembolsos).
 *
 *   DATABASE_PATH=./demo.db bun src/seed.ts
 *
 * Todo es SIMULADO: sirve para ver el dashboard con datos, no para sacar conclusiones.
 */
import { Console, Effect } from "effect";
import { fileURLToPath } from "node:url";
import { openDb, tx } from "./db.ts";
import { createExperiments } from "./experiments.ts";
import { DEFAULT_GUARDRAILS } from "./guardrails.ts";
import { createIngest, type IngestEvent } from "./ingest.ts";
import { createRevenueCat } from "./revenuecat.ts";
import { nowMillis, DAY, token } from "./util.ts";

const db = openDb(process.env.DATABASE_PATH ?? fileURLToPath(new URL("../pulso.db", import.meta.url)));
const ingest = createIngest(db, { maxAgeMs: 120 * DAY });
const rc = createRevenueCat(db);

// PRNG determinista (mulberry32): la demo sale igual en cada ejecución.
const generator = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const rand = generator(42);
const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)] as T;
const chance = (p: number) => rand() < p;
const between = (a: number, b: number) => a + rand() * (b - a);
const lognormal = (median: number, spread = 0.5) =>
  median * Math.exp(spread * Math.sqrt(-2 * Math.log(rand() || 1e-9)) * Math.cos(2 * Math.PI * rand()));
let n = 0;
/** Random lowercase hex for trace (32) and span (16) identifiers. */
const hex = (length: number) =>
  Array.from({ length }, () => Math.floor(rand() * 16).toString(16))
    .join("")
    .replace(/^0/, "1");
const uid = () => `seed-${(++n).toString(36)}-${Math.floor(rand() * 1e9).toString(36)}`;

interface AppSpec {
  name: string;
  users: number;
  platforms: { name: string; weight: number }[];
  versions: { v: string; day: number }[]; // día (0-59) en que sale cada versión
  screens: string[];
  actions: string[];
  products: { id: string; price: number; periodDays: number; trialDays: number; weight: number }[];
  store: (platform: string) => string;
  paywallRate: number;
  trialRate: number;
  routes: { method: string; host: string; path: string; ms: number }[];
  errors: { type: string; message: () => string; stack: string; p: number; fatal?: boolean; onlyVersion?: string }[];
  web?: boolean;
}

// Campaigns draw from their own generator, so adding them leaves the rest of the demo unchanged.
const campaignRand = generator(7);
let campaignOpens = 0;
/**
 * The `campaign_open` event of a session, if it came from a campaign: most users of the day-35 spike came from a
 * paid social launch, and other users sometimes arrive from the newsletter, search ads or a partner blog.
 */
function campaignOpen(firstDay: number, firstSession: boolean): Record<string, string> | undefined {
  const r = campaignRand();
  if (firstSession && firstDay >= 35 && firstDay <= 38 && r < 0.7)
    return { source: "instagram", medium: "paid_social", campaign: "spring_launch" };
  if (!firstSession) return r < 0.04 ? { source: "newsletter", medium: "email", campaign: "weekly_digest" } : undefined;
  if (r < 0.12) return { source: "newsletter", medium: "email", campaign: "weekly_digest" };
  if (r < 0.22) return { source: "google", medium: "cpc", campaign: "brand_search" };
  if (r < 0.27) return { source: "partner_blog", medium: "referral" };
  return undefined;
}

const stack = (fn: string, file: string) =>
  `Error\n    at ${fn} (${file}:${Math.floor(between(10, 400))}:${Math.floor(between(2, 60))})\n    at commitRoot (node_modules/react-native/Libraries/Renderer.js:1:1)`;

const APPS: AppSpec[] = [
  {
    name: "FitTrack",
    users: 900,
    platforms: [
      { name: "ios", weight: 0.62 },
      { name: "android", weight: 0.38 },
    ],
    versions: [
      { v: "3.1.0", day: 0 },
      { v: "3.2.0", day: 24 },
      { v: "3.2.1", day: 41 },
    ],
    screens: ["Home", "Workout", "Progress", "Profile", "Settings"],
    actions: ["workout_started", "workout_completed", "goal_set", "share_progress"],
    products: [
      { id: "fittrack_pro_monthly", price: 7.99, periodDays: 30, trialDays: 7, weight: 0.7 },
      { id: "fittrack_pro_yearly", price: 49.99, periodDays: 365, trialDays: 7, weight: 0.3 },
    ],
    store: (p) => (p === "ios" ? "APP_STORE" : "PLAY_STORE"),
    paywallRate: 0.35,
    trialRate: 0.18,
    routes: [
      { method: "GET", host: "api.fittrack.app", path: "/v1/workouts", ms: 180 },
      { method: "POST", host: "api.fittrack.app", path: "/v1/workouts/:id/complete", ms: 260 },
      { method: "GET", host: "api.fittrack.app", path: "/v1/users/:id/stats", ms: 420 },
    ],
    errors: [
      {
        type: "TypeError",
        message: () => "Cannot read property 'duration' of undefined",
        stack: stack("WorkoutSummary", "app/screens/Workout.tsx"),
        p: 0.03,
      },
      {
        type: "NetworkError",
        message: () => `Request timeout after ${Math.floor(between(10, 30))}000 ms`,
        stack: stack("fetchStats", "app/api/client.ts"),
        p: 0.04,
      },
      // Regresión de la 3.2.0, corregida en la 3.2.1.
      {
        type: "RangeError",
        message: () => "Maximum call stack size exceeded",
        stack: stack("useProgressChart", "app/hooks/useProgress.ts"),
        p: 0.06,
        fatal: true,
        onlyVersion: "3.2.0",
      },
    ],
  },
  {
    name: "Recipes+",
    users: 650,
    platforms: [
      { name: "ios", weight: 0.45 },
      { name: "android", weight: 0.55 },
    ],
    versions: [
      { v: "1.8.2", day: 0 },
      { v: "1.9.0", day: 30 },
    ],
    screens: ["Home", "Recipe", "Search", "Favorites", "ShoppingList"],
    actions: ["recipe_viewed", "recipe_saved", "search", "shopping_list_add"],
    products: [{ id: "recetas_premium_monthly", price: 3.99, periodDays: 30, trialDays: 3, weight: 1 }],
    store: (p) => (p === "ios" ? "APP_STORE" : "PLAY_STORE"),
    paywallRate: 0.25,
    trialRate: 0.12,
    routes: [
      { method: "GET", host: "api.recetas.plus", path: "/recipes", ms: 140 },
      { method: "GET", host: "api.recetas.plus", path: "/recipes/:id", ms: 90 },
      { method: "GET", host: "api.recetas.plus", path: "/search", ms: 650 },
    ],
    errors: [
      {
        type: "Error",
        message: () => `Image failed to load: https://cdn.recetas.plus/img/${Math.floor(rand() * 9999)}.jpg`,
        stack: stack("RecipeImage", "src/components/RecipeImage.tsx"),
        p: 0.05,
      },
      {
        type: "SyntaxError",
        message: () => "JSON Parse error: Unexpected token <",
        stack: stack("parseSearch", "src/api/search.ts"),
        p: 0.015,
      },
    ],
  },
  {
    name: "Notes Pro",
    users: 420,
    platforms: [{ name: "web", weight: 1 }],
    versions: [
      { v: "2026.11.3", day: 0 },
      { v: "2026.12.1", day: 40 },
    ],
    screens: ["/notes", "/notes/:id", "/search", "/settings", "/billing"],
    actions: ["note_created", "note_shared", "export_pdf"],
    products: [
      { id: "notas_pro_monthly", price: 9.99, periodDays: 30, trialDays: 14, weight: 0.6 },
      { id: "notas_pro_yearly", price: 89.99, periodDays: 365, trialDays: 14, weight: 0.4 },
    ],
    store: () => "RC_BILLING",
    paywallRate: 0.3,
    trialRate: 0.22,
    routes: [
      { method: "GET", host: "notas.pro", path: "/api/notes", ms: 120 },
      { method: "PUT", host: "notas.pro", path: "/api/notes/:id", ms: 200 },
      { method: "POST", host: "notas.pro", path: "/api/export", ms: 1800 },
    ],
    errors: [
      {
        type: "ChunkLoadError",
        message: () => `Loading chunk ${Math.floor(rand() * 40)} failed.`,
        stack: stack("requireEnsure", "/assets/index.js"),
        p: 0.02,
      },
      { type: "TypeError", message: () => "Failed to fetch", stack: stack("saveNote", "/assets/editor.js"), p: 0.03 },
    ],
    web: true,
  },
];

const NOW = nowMillis();
const DAYS = 60;
const start = Math.floor(NOW / DAY) * DAY - (DAYS - 1) * DAY;

const insertApp = db.prepare(
  "INSERT INTO apps (id, name, public_key, rc_webhook_auth, rc_signing_secret, created_at) VALUES (?, ?, ?, ?, NULL, ?)",
);
const insertFlag = db.prepare(
  "INSERT OR REPLACE INTO flags (app_id, key, type, default_value, enabled, rules, rollout, description, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?)",
);

/** One saved experiment over the new-paywall flag, whose planned run ended yesterday, so the demo shows a verdict. */
const seedExperiment = (appId: string) =>
  createExperiments(db, { now: () => NOW }).create(
    appId,
    "New paywall",
    "running",
    {
      key: "new-paywall",
      hypothesis: "The v2 paywall gets more users to start a trial",
      control: "control",
      variants: [
        { name: "control", weight: 50 },
        { name: "v2", weight: 50 },
      ],
      goal: "trial_started",
      windowHours: null,
      start: start + (DAYS - 31) * DAY,
      end: start + (DAYS - 1) * DAY,
      guardrails: [...DEFAULT_GUARDRAILS, { type: "latency", name: "screen.load" }],
    },
    null,
  );

for (const spec of APPS) {
  const previousName = spec.name === "Recipes+" ? "Recetas+" : spec.name === "Notes Pro" ? "Notas Pro" : spec.name;
  if (db.prepare("SELECT 1 FROM apps WHERE name IN (?, ?)").get(spec.name, previousName)) {
    Effect.runSync(Console.log(`· ${spec.name} already exists, skipping`));
    continue;
  }
  const appId = token("", 6);
  const publicKey = token("pk_");
  insertApp.run(appId, spec.name, publicKey, token("rcw_", 24), start - DAY);
  insertFlag.run(
    appId,
    "new-paywall",
    "string",
    JSON.stringify("control"),
    JSON.stringify([]),
    JSON.stringify({ percentage: 50, value: "v2" }),
    "Paywall A/B test",
    NOW,
  );
  insertFlag.run(
    appId,
    "offline-mode",
    "boolean",
    "false",
    JSON.stringify([{ conditions: [{ attr: "platform", op: "eq", value: spec.platforms[0]?.name }], value: true }]),
    null,
    "Offline mode by platform",
    NOW,
  );

  const events: IngestEvent[] = [];
  const revenue: Record<string, unknown>[] = [];
  let rejected = 0;
  const flush = () => {
    for (let i = 0; i < events.length; i += 500)
      rejected += ingest.ingestEvents(appId, { model: "demo" }, events.slice(i, i + 500)).rejected;
    events.length = 0;
  };

  for (let u = 0; u < spec.users; u++) {
    const userId = `${spec.name.toLowerCase().replace(/\W/g, "")}_u${u}`;
    const anonymousId = uid();
    const platform = (() => {
      let r = rand();
      for (const p of spec.platforms) if ((r -= p.weight) <= 0) return p.name;
      return spec.platforms[0]?.name ?? "ios";
    })();
    // Más altas al principio de la demo y un pico tras una campaña el día 35.
    const firstDay = Math.min(DAYS - 1, Math.floor(chance(0.15) ? between(35, 38) : rand() ** 1.3 * DAYS));
    const stickiness = between(0.15, 0.55);
    let identified = false;
    let paywallSeen = false;
    let subscribed = false;
    const rcId = chance(0.15) ? `$RCAnonymousID:${uid()}` : userId; // la mayoría usa Purchases.logIn(userId)
    // The new-paywall flag rolls "v2" out to 50 % of users; each user keeps one variant.
    const variant = chance(0.5) ? "v2" : "control";
    // Plan changes (trial converts, expires or is refunded) reach the app's traits on the next open.
    const planChanges: { at: number; plan: "pro" | "free" }[] = [];

    for (let d = firstDay; d < DAYS; d++) {
      const age = d - firstDay;
      if (age > 0 && !chance(stickiness * 0.96 ** age + 0.03)) continue;
      const version = [...spec.versions].reverse().find((v) => v.day <= d - (chance(0.7) ? 0 : 5))?.v ?? spec.versions[0]!.v;
      const ctx = { platform, appVersion: version };
      const sessions = chance(0.3) ? 2 : 1;
      for (let s = 0; s < sessions; s++) {
        const sessionId = uid();
        let t = start + d * DAY + between(7, 23) * 3_600_000 + s * 3 * 3_600_000;
        if (t > NOW) break;
        const sessionStart = t;
        const base = () => ({ id: uid(), ts: Math.round(t), sessionId, anonymousId, ...(identified ? { userId } : {}), ctx });
        events.push({ ...base(), kind: "session_start" });
        const campaign = campaignOpen(firstDay, d === firstDay && s === 0);
        if (campaign)
          events.push({
            id: `seed-campaign-${++campaignOpens}`,
            ts: Math.round(t),
            sessionId,
            anonymousId,
            ...(identified ? { userId } : {}),
            ctx,
            kind: "track",
            name: "campaign_open",
            props: campaign,
          });
        events.push({
          ...base(),
          kind: "perf",
          name: spec.web ? "web.lcp" : "app.start",
          value: lognormal(spec.web ? 1900 : 1300 + (version === "3.2.0" ? 500 : 0), 0.35),
          unit: "ms",
          ...(spec.web ? {} : { attrs: { type: "cold" }, traceId: hex(32), spanId: hex(16), status: "ok" }),
        });
        if (spec.web) {
          events.push({ ...base(), kind: "perf", name: "web.inp", value: lognormal(140, 0.6), unit: "ms" });
          events.push({
            ...base(),
            kind: "perf",
            name: "web.cls",
            value: Math.round(lognormal(0.05, 0.8) * 1000) / 1000,
            unit: "score",
          });
        }
        if (!identified && chance(0.8)) {
          identified = true;
          events.push({
            ...base(),
            kind: "identify",
            traits: { plan: "free", locale: pick(["es-MX", "es-ES", "es-CO", "en-US"]) },
          });
          if (rcId !== userId) events.push({ ...base(), kind: "alias", provider: "revenuecat", externalId: rcId });
        }
        let plan: string | undefined;
        while (identified && planChanges[0] && planChanges[0].at <= t) plan = planChanges.shift()?.plan;
        if (plan) events.push({ ...base(), kind: "identify", traits: { plan } });
        events.push({ ...base(), kind: "track", name: "app_opened" });
        const actions = Math.floor(between(2, 9));
        let crashed = false;
        for (let a = 0; a < actions && !crashed; a++) {
          t += between(5, 120) * 1000;
          const screen = pick(spec.screens);
          events.push({ ...base(), kind: "screen", name: screen });
          // Each screen visit is one trace: the screen load span, with its HTTP request as a child.
          const traceId = hex(32),
            screenSpan = hex(16);
          const screenLoad = lognormal(screen === spec.screens[0] ? 250 : 420, 0.5);
          if (chance(0.6))
            events.push({
              ...base(),
              kind: "track",
              name: pick(spec.actions),
              props: { source: pick(["home", "push", "deeplink"]) },
            });
          if (chance(0.5)) {
            const route = pick(spec.routes);
            const status = chance(0.02) ? pick([0, 500, 503]) : 200;
            const requestMs = Math.min(lognormal(route.ms, 0.45), screenLoad * 0.9);
            events.push({
              ...base(),
              ts: Math.round(t + screenLoad * 0.95),
              kind: "perf",
              name: "http.request",
              value: requestMs,
              unit: "ms",
              attrs: { method: route.method, host: route.host, path: route.path, status },
              traceId,
              spanId: hex(16),
              parentSpanId: screenSpan,
              status: status === 200 ? "ok" : "error",
            });
          }
          events.push({
            ...base(),
            ts: Math.round(t + screenLoad),
            kind: "perf",
            name: "screen.load",
            value: screenLoad,
            unit: "ms",
            attrs: { screen },
            traceId,
            spanId: screenSpan,
            status: "ok",
          });
          for (const err of spec.errors) {
            if (err.onlyVersion && err.onlyVersion !== version) continue;
            if (!chance(err.p / actions)) continue;
            events.push({
              ...base(),
              kind: "error",
              type: err.type,
              message: err.message(),
              stack: err.stack,
              fatal: !!err.fatal,
              handled: !err.fatal,
              breadcrumbs: [{ ts: t - 2000, category: "navigation", message: pick(spec.screens) }],
              tags: { mechanism: err.fatal ? "ErrorUtils" : "manual" },
            });
            if (err.fatal) crashed = true;
          }
          // Paywall → trial → (conversión | expira) → renovaciones → (cancelación) / reembolso.
          if (!subscribed && identified && chance(spec.paywallRate / actions)) {
            paywallSeen = true;
            // Same event as useExperiment("new-paywall") in the SDK.
            events.push({ ...base(), kind: "track", name: "experiment_exposure", props: { experiment: "new-paywall", variant } });
            events.push({ ...base(), kind: "track", name: "paywall_viewed", props: { variant } });
            if (chance(spec.trialRate * (variant === "v2" ? 1.25 : 1))) {
              subscribed = true;
              const product = (() => {
                let r = rand();
                for (const p of spec.products) if ((r -= p.weight) <= 0) return p;
                return spec.products[0]!;
              })();
              t += between(15, 240) * 1000; // decidir lleva un rato
              events.push({ ...base(), kind: "track", name: "trial_started", props: { product: product.id, variant } });
              events.push({ ...base(), kind: "identify", traits: { plan: "trial" } });
              const otx = uid();
              const country = pick(["MX", "ES", "CO", "AR", "US", "CL"]);
              const common = {
                app_user_id: rcId,
                original_app_user_id: rcId,
                product_id: product.id,
                original_transaction_id: otx,
                store: spec.store(platform),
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
                purchased_at_ms: t,
                expiration_at_ms: t + product.trialDays * DAY,
                event_timestamp_ms: t,
              });
              let periodStart = t + product.trialDays * DAY;
              if (chance(0.45)) {
                planChanges.push({ at: periodStart, plan: "free" });
                if (periodStart < NOW)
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
                while (periodStart < NOW) {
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
                    const at = periodStart + between(1, 5) * DAY;
                    planChanges.push({ at, plan: "free" }); // refunded
                    if (at < NOW)
                      revenue.push({
                        ...common,
                        id: uid(),
                        type: "CANCELLATION",
                        cancel_reason: "CUSTOMER_SUPPORT",
                        price: -product.price,
                        price_in_purchased_currency: -product.price,
                        expiration_at_ms: at,
                        event_timestamp_ms: at,
                      });
                    break;
                  }
                  if (chance(0.12)) {
                    const at = periodStart + between(2, product.periodDays - 1) * DAY;
                    planChanges.push({ at: end, plan: "free" }); // canceled: access lasts until the period ends
                    if (at < NOW)
                      revenue.push({
                        ...common,
                        id: uid(),
                        type: "CANCELLATION",
                        cancel_reason: "UNSUBSCRIBE",
                        expiration_at_ms: end,
                        event_timestamp_ms: at,
                      });
                    if (end < NOW)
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
                  if (chance(0.03) && end > NOW)
                    revenue.push({
                      ...common,
                      id: uid(),
                      type: "BILLING_ISSUE",
                      event_timestamp_ms: NOW - between(0, 3) * DAY,
                      expiration_at_ms: end,
                    });
                  periodStart = end;
                  renewal++;
                }
              }
            }
          }
        }
        const duration = t - sessionStart + between(10, 90) * 1000;
        events.push({ ...base(), kind: "session_end", durationMs: duration });
      }
    }
    if (events.length > 5000) flush();
    void paywallSeen;
  }
  flush();
  tx(db, () => {
    for (const e of revenue.sort((a, b) => Number(a.event_timestamp_ms) - Number(b.event_timestamp_ms))) {
      for (const k of ["purchased_at_ms", "expiration_at_ms", "event_timestamp_ms"])
        if (typeof e[k] === "number") e[k] = Math.round(e[k]);
      rc.store(appId, { api_version: "1.0", event: e });
    }
  });

  const fb = [
    ["bug", "The app crashes when I open my weekly progress"],
    ["idea", "I would like to export my data as CSV"],
    ["idea", "Please add dark mode to the home screen"],
    ["bug", "I stopped receiving notifications after the latest update"],
    ["other", "I love the app! Thank you"],
  ] as const;
  for (const [kind, message] of fb) {
    ingest.ingestFeedback(appId, {
      id: uid(),
      kind,
      message,
      userId: `${spec.name.toLowerCase().replace(/\W/g, "")}_u${Math.floor(rand() * 50)}`,
      platform: spec.platforms[0]?.name,
      appVersion: spec.versions.at(-1)?.v,
      metadata: { device: { model: "demo" } },
    });
  }
  seedExperiment(appId);
  if (rejected > 0) throw new Error(`${spec.name}: the server rejected ${rejected} simulated events`);
  Effect.runSync(Console.log(`✓ ${spec.name}: appId=${appId} publicKey=${publicKey} · ${revenue.length} RevenueCat events`));
}
Effect.runSync(Console.log("Simulated demo data is ready."));
