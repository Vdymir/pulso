/**
 * Demo data: 3 apps with 60 days of usage, errors, performance, feedback, flags, autocapture (app lifecycle on
 * mobile, clicks on the web), surveys with their outcomes, and RevenueCat subscriptions (trials, conversions,
 * renewals, cancellations and refunds).
 *
 *   DATABASE_PATH=./demo.db bun src/seed.ts
 *   DATABASE_PATH=./demo.db bun src/seed.ts --scale 0.1   # a tenth of the users, in under a second
 *
 * Apps that already exist are skipped, so running it again adds nothing. Everything is SIMULATED: it is there to
 * see the dashboard with data, not to draw conclusions.
 */

import { parseArgs } from "node:util";
import { Console, Effect } from "effect";
import { databasePath, type DB, openDb, tx } from "./db.ts";
import { createExperiments } from "./experiments.ts";
import { DEFAULT_GUARDRAILS } from "./guardrails.ts";
import { createIngest, type IngestEvent } from "./ingest.ts";
import { createRevenueCat } from "./revenuecat.ts";
import { compareVersions, DAY, nowMillis, token } from "./util.ts";
import { APPS, type AppVersion } from "./seed-apps.ts";
import {
  autoChance,
  autoRand,
  between,
  campaignOpen,
  chance,
  hex,
  lognormal,
  nextCampaignOpen,
  pick,
  prefix,
  rand,
  reseed,
  setPrefix,
  uid,
} from "./seed-random.ts";
import { seedSurveys, type SurveyMoment } from "./seed-surveys.ts";
import { type PlanChange, subscribe } from "./seed-purchases.ts";

const DAYS = 60;

export interface SeedResult {
  name: string;
  appId: string | null;
  publicKey: string | null;
  skipped: boolean;
}

/**
 * Seeds the demo apps into `db`, skipping those that already exist. `scale` multiplies the number of users, so
 * tests can seed a smaller demo.
 */
export function seedDemo(db: DB, options: { scale?: number; log?: (line: string) => void } = {}): SeedResult[] {
  const log = options.log ?? (() => undefined);
  const scale = options.scale ?? 1;
  const ingest = createIngest(db, { maxAgeMs: 120 * DAY });
  const rc = createRevenueCat(db);
  const NOW = nowMillis();
  const start = Math.floor(NOW / DAY) * DAY - (DAYS - 1) * DAY;
  const results: SeedResult[] = [];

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

  for (const [app, spec] of APPS.entries()) {
    const previousName = spec.name === "Recipes+" ? "Recetas+" : spec.name === "Notes Pro" ? "Notas Pro" : spec.name;
    if (db.prepare("SELECT 1 FROM apps WHERE name IN (?, ?)").get(spec.name, previousName)) {
      log(`· ${spec.name} already exists, skipping`);
      results.push({ name: spec.name, appId: null, publicKey: null, skipped: true });
      continue;
    }
    const slug = spec.name.toLowerCase().replace(/\W/g, "");
    setPrefix(`seed-${slug}`);
    let autoEvents = 0;
    const autoId = () => `${prefix}-auto-${(++autoEvents).toString(36)}`;
    const moments: SurveyMoment[] = [];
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

    const users = Math.max(1, Math.round(spec.users * scale));
    for (let u = 0; u < users; u++) {
      reseed(app, u);
      const userId = `${slug}_u${u}`;
      const anonymousId = uid();
      const platform = (() => {
        let r = rand();
        for (const p of spec.platforms) if ((r -= p.weight) <= 0) return p.name;
        return spec.platforms[0]?.name ?? "ios";
      })();
      // More sign-ups at the start of the demo and a spike after a campaign on day 35.
      const firstDay = Math.min(DAYS - 1, Math.floor(chance(0.15) ? between(35, 38) : rand() ** 1.3 * DAYS));
      const stickiness = between(0.15, 0.55);
      let identified = false;
      let paywallSeen = false;
      let subscribed = false;
      const rcId = chance(0.15) ? `$RCAnonymousID:${uid()}` : userId; // most users call Purchases.logIn(userId)
      // The new-paywall flag rolls "v2" out to 50 % of users; each user keeps one variant.
      const variant = chance(0.5) ? "v2" : "control";
      // Plan changes (trial converts, expires or is refunded) reach the app's traits on the next open.
      const planChanges: PlanChange[] = [];
      // Version and build the app last ran with, for lifecycle autocapture. Users never go back to an older version.
      let installed: AppVersion | undefined;

      for (let d = firstDay; d < DAYS; d++) {
        const age = d - firstDay;
        if (age > 0 && !chance(stickiness * 0.96 ** age + 0.03)) continue;
        const available = [...spec.versions].reverse().find((v) => v.day <= d - (chance(0.7) ? 0 : 5)) ?? spec.versions[0]!;
        const release = installed && compareVersions(installed.v, available.v) > 0 ? installed : available;
        const version = release.v;
        // A slow start that a version ships with can be fixed over the air, without a new version.
        const update = release.updates?.findLast((x) => x.day <= d);
        const ctx = { platform, appVersion: version, ...(update ? { updateId: update.id } : {}) };
        const sessions = chance(0.3) ? 2 : 1;
        for (let s = 0; s < sessions; s++) {
          const sessionId = uid();
          let t = start + d * DAY + between(7, 23) * 3_600_000 + s * 3 * 3_600_000;
          if (t > NOW) break;
          const sessionStart = t;
          const firstEvent = events.length;
          const base = () => ({ id: uid(), ts: Math.round(t), sessionId, anonymousId, ...(identified ? { userId } : {}), ctx });
          /** An autocapture event, with its own IDs so the rest of the demo stays the same. */
          const auto = (name: string, at: number, props?: Record<string, string | boolean>) =>
            events.push({
              id: autoId(),
              ts: Math.round(at),
              sessionId,
              anonymousId,
              ...(identified ? { userId } : {}),
              ctx,
              kind: "track",
              name,
              ...(props ? { props } : {}),
            });
          events.push({ ...base(), kind: "session_start" });
          const campaign = campaignOpen(firstDay, d === firstDay && s === 0);
          if (campaign)
            events.push({
              id: `seed-campaign-${nextCampaignOpen()}`,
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
            value: lognormal(spec.web ? 1900 : 1300 + (update?.startMs ?? release.startMs ?? 0), 0.35),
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
          // Lifecycle autocapture exists only in the mobile apps. A cold start reports an install or an update first.
          // Later sessions of the day are mostly returns from the background.
          if (!spec.web) {
            const fromBackground = s > 0 && autoChance(0.65);
            if (!fromBackground) {
              if (!installed) auto("app_installed", t, { version, build: release.build });
              else if (installed.v !== version)
                auto("app_updated", t, {
                  version,
                  build: release.build,
                  previousVersion: installed.v,
                  previousBuild: installed.build,
                });
              installed = release;
            }
            events.push({ ...base(), kind: "track", name: "app_opened", props: { fromBackground } });
          } else void base(); // keeps the shared generator where it was

          const actions = Math.floor(between(2, 9));
          let crashed = false;
          for (let a = 0; a < actions && !crashed; a++) {
            t += between(5, 120) * 1000;
            const screen = pick(spec.screens);
            events.push({ ...base(), kind: "screen", name: screen });
            for (const click of spec.clicks ?? [])
              if (click.route === screen && autoChance(click.p))
                auto("element_clicked", t + 1000 + autoRand() * 20_000, {
                  tag: click.tag,
                  ...(click.name ? { name: click.name } : {}),
                  ...(click.id ? { id: click.id } : {}),
                  route: click.route,
                });
            // Now and then the user leaves the app for a moment and comes back within the same session.
            if (!spec.web && a > 0 && autoChance(0.08)) {
              auto("app_backgrounded", t - 2000);
              auto("app_opened", t - 1000, { fromBackground: true });
            }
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
            // Paywall → trial → (conversion | expiration) → renewals → (cancellation) / refund.
            if (!subscribed && identified && chance(spec.paywallRate / actions)) {
              paywallSeen = true;
              // Same event as useExperiment("new-paywall") in the SDK.
              events.push({
                ...base(),
                kind: "track",
                name: "experiment_exposure",
                props: { experiment: "new-paywall", variant },
              });
              events.push({ ...base(), kind: "track", name: "paywall_viewed", props: { variant } });
              if (chance(spec.trialRate * (variant === "v2" ? 1.5 : 1))) {
                subscribed = true;
                const product = (() => {
                  let r = rand();
                  for (const p of spec.products) if ((r -= p.weight) <= 0) return p;
                  return spec.products[0]!;
                })();
                t += between(15, 240) * 1000; // deciding takes a while
                events.push({ ...base(), kind: "track", name: "trial_started", props: { product: product.id, variant } });
                events.push({ ...base(), kind: "identify", traits: { plan: "trial" } });
                const purchases = subscribe({ rcId, product, store: spec.store(platform), at: t, now: NOW });
                revenue.push(...purchases.revenue);
                planChanges.push(...purchases.planChanges);
              }
            }
          }
          const duration = t - sessionStart + between(10, 90) * 1000;
          if (!spec.web) auto("app_backgrounded", sessionStart + duration);
          events.push({ ...base(), kind: "session_end", durationMs: duration });
          if (sessionStart >= NOW - 29 * DAY) {
            const triggers = new Map<string, number>();
            for (const e of events.slice(firstEvent)) if (e.kind === "track" && !triggers.has(e.name)) triggers.set(e.name, e.ts);
            moments.push({
              ts: Math.round(sessionStart),
              sessionId,
              ...(identified ? { userId } : {}),
              anonymousId,
              platform,
              appVersion: version,
              triggers,
            });
          }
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
        userId: `${slug}_u${Math.floor(rand() * 50)}`,
        platform: spec.platforms[0]?.name,
        appVersion: spec.versions.at(-1)?.v,
        metadata: { device: { model: "demo" } },
      });
    }
    seedExperiment(appId);
    const outcomes = seedSurveys(db, appId, spec, moments, { start, now: NOW });
    if (rejected > 0) throw new Error(`${spec.name}: the server rejected ${rejected} simulated events`);
    log(
      `✓ ${spec.name}: appId=${appId} publicKey=${publicKey} · ${revenue.length} RevenueCat events · ${outcomes} survey outcomes`,
    );
    results.push({ name: spec.name, appId, publicKey, skipped: false });
  }
  return results;
}

/** Reads `--scale`, the share of the demo's users to create: 1 is the whole demo. */
export const seedScale = (args: string[]): number => {
  const { values } = parseArgs({ args, options: { scale: { type: "string" } } });
  if (values.scale === undefined) return 1;
  const scale = Number(values.scale);
  if (!(scale > 0 && scale <= 1)) throw new Error("--scale must be a number above 0 and up to 1");
  return scale;
};

if (import.meta.main) {
  try {
    const scale = seedScale(process.argv.slice(2));
    seedDemo(openDb(databasePath(process.env)), { scale, log: (line) => Effect.runSync(Console.log(line)) });
    Effect.runSync(Console.log("Simulated demo data is ready."));
  } catch (error) {
    Effect.runSync(Console.error(error instanceof Error ? error.message : String(error)));
    process.exitCode = 1;
  }
}
