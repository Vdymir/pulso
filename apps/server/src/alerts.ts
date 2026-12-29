// Outbound alerts: rules per app that notify server-configured destinations about new issues,
// regressions, crash-free sessions dropping below a threshold and changes in usage or revenue metrics.
// Scheduled digests (digests.ts) send through the same destinations, renderer and outbox.
//
// Alerts go through a durable outbox (alert_deliveries): matching writes a row in the same transaction as the
// ingest that caused it, and the dispatcher (alert-delivery.ts) sends pending rows with retries and backoff. A
// unique dedup key per destination keeps one notification per issue, regression or threshold breach.

import { type DB, parse } from "./db.ts";
import { scrubText } from "./privacy.ts";
import { nowMillis, shortId } from "./util.ts";
import { type AlertsOptions, createDispatcher, type DeliveryRow } from "./alert-delivery.ts";
import { createMetricValues } from "./alert-metrics.ts";
import { cut, describe, type DigestFacts, type Notification } from "./alert-text.ts";
import {
  type AlertKind,
  type AlertRule,
  BASELINE_OFFSET_MS,
  comparesWindows,
  DEFAULT_MIN_BASELINE,
  metricSettings,
  type RuleInput,
  ruleOf,
  type RuleRow,
} from "./alert-rules.ts";
import { publicDestination } from "./alert-destinations.ts";
import { isTracker } from "./alert-tickets.ts";

export { type Destination, parseDestinations } from "./alert-destinations.ts";
export { ruleSchema } from "./alert-rules.ts";
export { type DigestNumber, type DigestFacts, type Notification, describe, cut } from "./alert-text.ts";
export { render, signature } from "./alert-render.ts";
export { RETRY_DELAYS_MS, DESTINATION_PAUSE_MS, MAX_RETRY_AFTER_MS, retryAfterMs, type Fetch } from "./alert-delivery.ts";

/** Most issue notifications one rule sends per hour; the rest are kept as suppressed. */
export const RULE_HOURLY_LIMIT = 20;
/** At most this many test notifications per destination every 10 minutes. */
export const TEST_LIMIT = 5;
/** Minimum time between two crash-free or metric alerts of the same rule. */
export const CRASH_FREE_COOLDOWN_MS = 3_600_000;
/** A metric rule is evaluated at most this often: its queries read every row of its windows. */
export const METRIC_INTERVAL_MS = 5 * 60_000;
export const DELIVERY_RETENTION_MS = 30 * 86_400_000;

export const createAlerts = (db: DB, opts: AlertsOptions) => {
  const now = opts.now ?? nowMillis;
  const byId = new Map(opts.destinations.map((d) => [d.id, d]));
  const base = opts.publicUrl.replace(/\/+$/, "");

  const q = {
    rules: db.prepare("SELECT * FROM alert_rules WHERE app_id = ? ORDER BY created_at"),
    rule: db.prepare("SELECT * FROM alert_rules WHERE app_id = ? AND id = ?"),
    activeRules: db.prepare("SELECT * FROM alert_rules WHERE app_id = ? AND kind = ? AND enabled = 1"),
    crashRules: db.prepare("SELECT * FROM alert_rules WHERE kind = 'crash_free' AND enabled = 1"),
    metricRules: db.prepare("SELECT * FROM alert_rules WHERE kind = 'metric' AND enabled = 1"),
    appName: db.prepare("SELECT name FROM apps WHERE id = ?"),
    insertDelivery: db.prepare(
      `INSERT OR IGNORE INTO alert_deliveries (id, app_id, rule_id, destination, kind, dedup_key, payload, status, attempts, next_attempt_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
    ),
    insertDigest: db.prepare(
      `INSERT OR IGNORE INTO alert_deliveries (id, app_id, digest_id, destination, kind, dedup_key, payload, status, attempts, next_attempt_at, created_at)
       VALUES (?, ?, ?, ?, 'digest', ?, ?, 'pending', 0, ?, ?)`,
    ),
    ruleSentSince: db.prepare(
      "SELECT COUNT(DISTINCT dedup_key) n FROM alert_deliveries WHERE rule_id = ? AND created_at >= ? AND status != 'suppressed'",
    ),
    // Test notifications and digests sent with "Send now": their dedup keys start with "test:".
    testsSince: db.prepare(
      "SELECT COUNT(*) n FROM alert_deliveries WHERE destination = ? AND dedup_key GLOB 'test:*' AND created_at >= ?",
    ),
    fired: db.prepare("UPDATE alert_rules SET last_fired_at = ? WHERE id = ?"),
    deliveries: db.prepare(
      `SELECT id, rule_id, digest_id, destination, kind, status, attempts, next_attempt_at, last_error, created_at, sent_at, payload
       FROM alert_deliveries WHERE app_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?`,
    ),
    sessions: db.prepare(
      "SELECT COUNT(*) sessions, COALESCE(SUM(crashed), 0) crashed FROM sessions WHERE app_id = ? AND started_at >= ?",
    ),
  };

  // Until 0.7.0 issue rules did not record when they last alerted: take it from the notifications still kept.
  if (!opts.readOnly) {
    db.exec(
      `UPDATE alert_rules SET last_fired_at = (
       SELECT MAX(created_at) FROM alert_deliveries d
       WHERE d.rule_id = alert_rules.id AND d.kind = alert_rules.kind AND d.status != 'suppressed'
     ) WHERE last_fired_at IS NULL AND kind IN ('new_issue', 'regression')`,
    );
  }

  const { metricValue, sendingSince } = createMetricValues(db);
  const { dispatch, sendOnce } = createDispatcher(db, opts, now);

  const appOf = (appId: string) => ({
    id: appId,
    name: (q.appName.get(appId) as { name: string } | undefined)?.name ?? appId,
  });

  /** Queues one notification per destination of a rule. Returns how many will be sent. */
  const enqueue = (appId: string, ruleId: string | null, destinations: readonly string[], key: string, n: Notification) => {
    let added = 0;
    const suppressed = ruleId !== null && n.kind !== "test" && overLimit(ruleId);
    for (const destination of destinations) {
      const res = q.insertDelivery.run(
        shortId(),
        appId,
        ruleId,
        destination,
        n.kind,
        ruleId ? `${ruleId}:${key}` : key,
        JSON.stringify(n),
        suppressed ? "suppressed" : "pending",
        suppressed ? null : now(),
        now(),
      );
      if (!suppressed) added += Number(res.changes);
    }
    return added;
  };

  const overLimit = (ruleId: string) => {
    const rule = db.prepare("SELECT kind FROM alert_rules WHERE id = ?").get(ruleId) as { kind: AlertKind } | undefined;
    if (rule?.kind === "crash_free" || rule?.kind === "metric") return false;
    if (rule?.kind === "release" || rule?.kind === "service") return false;
    return Number((q.ruleSentSince.get(ruleId, now() - 3_600_000) as { n: number }).n) >= RULE_HOURLY_LIMIT;
  };

  /**
   * Called by ingest, inside its transaction, when an error opens a new issue or reopens a resolved one.
   * The message is scrubbed of emails, tokens and card numbers whatever the app's privacy settings.
   */
  const onIssue = (event: {
    appId: string;
    issueId: string;
    kind: "new_issue" | "regression";
    eventId: string;
    type: string;
    message: string;
    culprit: string | null;
    release: string | null;
    fatal: boolean;
  }) => {
    const rules = q.activeRules.all(event.appId, event.kind) as RuleRow[];
    if (rules.length === 0) return;
    const n: Notification = {
      kind: event.kind,
      app: appOf(event.appId),
      facts: {
        issueId: event.issueId,
        type: cut(event.type, 120),
        message: cut(scrubText(event.message), 300),
        culprit: event.culprit ? cut(scrubText(event.culprit), 200) : null,
        release: event.release,
        fatal: event.fatal ? 1 : 0,
      },
      url: `${base}/#/apps/${encodeURIComponent(event.appId)}/errors/${encodeURIComponent(event.issueId)}`,
      at: now(),
    };
    // A regression can happen again after the issue is resolved once more; the error ID tells them apart.
    const key = event.kind === "new_issue" ? `new_issue:${event.issueId}` : `regression:${event.issueId}:${event.eventId}`;
    for (const rule of rules) {
      if (rule.fatal_only === 1 && !event.fatal) continue;
      if (enqueue(event.appId, rule.id, parse<string[]>(rule.destinations) ?? [], key, n) > 0) q.fired.run(n.at, rule.id);
    }
  };

  /**
   * The state machine of threshold rules: notifies once when a breach starts, once when it ends, and at most one
   * alert per cooldown. `breach` is null when there is not enough data to tell, which leaves the state alone.
   */
  const settle = (
    rule: RuleRow,
    at: number,
    breach: boolean | null,
    value: number | null,
    facts: Record<string, string | number>,
  ) => {
    let state = rule.state;
    let firedAt = rule.last_fired_at;
    const kind = rule.kind === "metric" ? "metric" : "crash_free";
    if (breach === true && state === "ok" && (firedAt === null || at - firedAt >= CRASH_FREE_COOLDOWN_MS)) {
      state = "firing";
      firedAt = at;
      notify(rule, kind, `${kind}:${at}`, facts);
    } else if (breach === false && state === "firing") {
      state = "ok";
      notify(rule, `${kind}_recovered`, `recovered:${at}`, facts);
    }
    db.prepare("UPDATE alert_rules SET state = ?, last_value = ?, last_evaluated_at = ?, last_fired_at = ? WHERE id = ?").run(
      state,
      value,
      at,
      firedAt,
      rule.id,
    );
  };

  const notify = (
    rule: RuleRow,
    kind: "crash_free" | "crash_free_recovered" | "metric" | "metric_recovered",
    key: string,
    facts: Record<string, string | number>,
  ) =>
    enqueue(rule.app_id, rule.id, parse<string[]>(rule.destinations) ?? [], key, {
      kind,
      app: appOf(rule.app_id),
      facts: { ruleId: rule.id, ...facts },
      url: `${base}/#/apps/${encodeURIComponent(rule.app_id)}/overview`,
      at: now(),
    });

  const evaluateCrashFree = (rule: RuleRow, at: number) => {
    const hours = rule.window_hours ?? 24;
    const threshold = rule.threshold ?? 99;
    const stats = q.sessions.get(rule.app_id, at - hours * 3_600_000) as { sessions: number; crashed: number };
    const sessions = Number(stats.sessions);
    const enough = sessions >= (rule.min_sessions ?? 100);
    const rate = sessions > 0 ? Math.round((1 - Number(stats.crashed) / sessions) * 10_000) / 100 : null;
    const breach = enough && rate !== null ? rate < threshold : null;
    settle(rule, at, breach, rate, { rate: rate ?? 0, threshold, sessions, windowHours: hours });
  };

  const evaluateMetric = (rule: RuleRow, at: number) => {
    const { metric, eventName, condition, threshold, windowHours, minBaseline } = metricSettings(rule);
    const from = at - windowHours * 3_600_000;
    const facts = { metric, ...(eventName ? { eventName } : {}), condition, threshold, windowHours };
    // `above` needs no history: what is there already is over the line or not.
    const earliest = comparesWindows(condition) ? from - BASELINE_OFFSET_MS : from;
    if (condition !== "above" && !sendingSince(rule, earliest)) return settle(rule, at, null, null, facts);
    const value = metricValue(rule, from, at);
    if (!comparesWindows(condition)) {
      const breach = condition === "above" ? value > threshold : value < threshold;
      return settle(rule, at, breach, value, { ...facts, value });
    }
    const baseline = metricValue(rule, from - BASELINE_OFFSET_MS, at - BASELINE_OFFSET_MS);
    if (baseline < (minBaseline ?? DEFAULT_MIN_BASELINE)) return settle(rule, at, null, null, facts);
    const change = ((value - baseline) / baseline) * 100;
    const shown = Math.round(change * 10) / 10;
    const breach = (condition === "drops" ? -change : change) >= threshold;
    settle(rule, at, breach, shown, { ...facts, value, baseline, change: shown });
  };

  /** Checks every crash-free rule, and every metric rule not checked in the last METRIC_INTERVAL_MS. */
  const evaluate = () => {
    const at = now();
    for (const rule of q.crashRules.all() as RuleRow[]) evaluateCrashFree(rule, at);
    for (const rule of q.metricRules.all() as RuleRow[])
      if (rule.last_evaluated_at === null || at - rule.last_evaluated_at >= METRIC_INTERVAL_MS) evaluateMetric(rule, at);
  };

  const listRules = (appId: string) => (q.rules.all(appId) as RuleRow[]).map(ruleOf);
  const getRule = (appId: string, id: string) => {
    const row = q.rule.get(appId, id) as RuleRow | undefined;
    return row ? ruleOf(row) : null;
  };

  /** The first destination ID that the server does not know, if any. */
  const unknownDestination = (ids: readonly string[]) => ids.find((id) => !byId.has(id)) ?? null;

  /** Whether one of the destinations is an issue tracker, which does not take metrics, recoveries or digests. */
  const hasTracker = (ids: readonly string[]) => opts.destinations.some((d) => ids.includes(d.id) && isTracker(d));

  const saveRule = (appId: string, input: RuleInput, id: string = shortId()) => {
    const at = now();
    const existing = q.rule.get(appId, id) as RuleRow | undefined;
    const crash = input.kind === "crash_free" ? input : null;
    const metric = input.kind === "metric" ? input : null;
    const release = input.kind === "release" ? input : null;
    const service = input.kind === "service" ? input : null;
    const issue = input.kind === "new_issue" || input.kind === "regression" ? input : null;
    const threshold = crash?.threshold ?? metric?.threshold ?? null;
    const windowHours = crash?.windowHours ?? metric?.windowHours ?? null;
    const minBaseline = metric && comparesWindows(metric.condition) ? (metric.minBaseline ?? DEFAULT_MIN_BASELINE) : null;
    // Changing what a rule watches starts its state over.
    const reset =
      !existing ||
      existing.kind !== input.kind ||
      existing.threshold !== threshold ||
      (metric !== null &&
        (existing.metric !== metric.metric ||
          existing.event_name !== (metric.eventName ?? null) ||
          existing.condition !== metric.condition ||
          existing.window_hours !== windowHours ||
          existing.min_baseline !== minBaseline));
    db.prepare(
      `INSERT INTO alert_rules (id, app_id, name, kind, destinations, fatal_only, threshold, window_hours, min_sessions,
         metric, event_name, condition, min_baseline, min_action, service_settings, enabled, state, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ok', ?, ?)
       ON CONFLICT (id) DO UPDATE SET name = excluded.name, kind = excluded.kind, destinations = excluded.destinations,
         fatal_only = excluded.fatal_only, threshold = excluded.threshold, window_hours = excluded.window_hours,
         min_sessions = excluded.min_sessions, metric = excluded.metric, event_name = excluded.event_name,
         condition = excluded.condition, min_baseline = excluded.min_baseline, min_action = excluded.min_action,
         service_settings = excluded.service_settings,
         enabled = excluded.enabled, updated_at = excluded.updated_at,
         state = CASE WHEN ? THEN 'ok' ELSE alert_rules.state END,
         last_fired_at = CASE WHEN alert_rules.kind = excluded.kind THEN alert_rules.last_fired_at END`,
    ).run(
      id,
      appId,
      input.name,
      input.kind,
      JSON.stringify(input.destinations),
      issue?.fatalOnly ? 1 : 0,
      threshold,
      windowHours,
      crash?.minSessions ?? null,
      metric?.metric ?? null,
      metric?.eventName ?? null,
      metric?.condition ?? null,
      minBaseline,
      release?.minAction ?? null,
      service &&
        JSON.stringify({ environment: service.environment, reminders: service.reminders, certificates: service.certificates }),
      input.enabled ? 1 : 0,
      at,
      at,
      reset ? 1 : 0,
    );
    // A rule that now watches something else is checked at the next pass, not after its interval.
    if ((metric && reset) || release)
      db.prepare("UPDATE alert_rules SET last_value = NULL, last_evaluated_at = NULL WHERE id = ?").run(id);
    return getRule(appId, id) as AlertRule;
  };

  const deleteRule = (appId: string, id: string) =>
    Number(db.prepare("DELETE FROM alert_rules WHERE app_id = ? AND id = ?").run(appId, id).changes) > 0;

  const testLimited = (destination: string) =>
    Number((q.testsSince.get(destination, now() - 10 * 60_000) as { n: number }).n) >= TEST_LIMIT;

  /**
   * Queues a digest for its destinations, once per destination and `key`. Call it inside the transaction that
   * moves the digest's schedule forward.
   */
  const enqueueDigest = (appId: string, digestId: string, destinations: readonly string[], key: string, facts: DigestFacts) => {
    const n: Notification = {
      kind: "digest",
      app: appOf(appId),
      facts,
      url: `${base}/#/apps/${encodeURIComponent(appId)}/overview`,
      at: now(),
    };
    const payload = JSON.stringify(n);
    for (const destination of destinations)
      q.insertDigest.run(shortId(), appId, digestId, destination, key, payload, now(), now());
  };

  /** Queues a test notification. Returns false when the destination already got too many tests recently. */
  const test = (appId: string, destination: string) => {
    if (testLimited(destination)) return null;
    const key = `test:${shortId()}`;
    enqueue(appId, null, [destination], key, {
      kind: "test",
      app: appOf(appId),
      facts: {},
      url: `${base}/#/apps/${encodeURIComponent(appId)}/alerts`,
      at: now(),
    });
    return key;
  };

  /**
   * Recent deliveries of an app, with the notification facts but nothing about the destination's address.
   * `locale` is the language of the summary: the reader's, whatever the destination was sent.
   */
  const listDeliveries = (appId: string, locale: "en" | "es" = "en", limit = 50) =>
    (q.deliveries.all(appId, limit) as (DeliveryRow & { payload: string })[]).map((r) => {
      const n = parse<Notification>(r.payload);
      return {
        id: r.id,
        ruleId: r.rule_id,
        digestId: r.digest_id,
        destination: r.destination,
        kind: r.kind,
        status: r.status,
        attempts: r.attempts,
        nextAttemptAt: r.next_attempt_at,
        lastError: r.last_error,
        createdAt: r.created_at,
        sentAt: r.sent_at,
        summary: n ? (describe(n, locale).lines[0] ?? null) : null,
      };
    });

  const prune = () =>
    Number(
      db.prepare("DELETE FROM alert_deliveries WHERE created_at < ? AND status != 'pending'").run(now() - DELIVERY_RETENTION_MS)
        .changes,
    );

  return {
    destinations: opts.destinations.map(publicDestination),
    /** For the rules that are evaluated elsewhere (release-alerts.ts and service-alerts.ts). */
    enqueue,
    appOf,
    onIssue,
    evaluate,
    dispatch,
    /** For the notifications that are about the server (probe-alerts.ts). */
    sendOnce,
    listRules,
    getRule,
    saveRule,
    deleteRule,
    unknownDestination,
    hasTracker,
    test,
    testLimited,
    enqueueDigest,
    listDeliveries,
    prune,
  };
};

export type Alerts = ReturnType<typeof createAlerts>;
