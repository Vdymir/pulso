// Outbound alerts: rules per app that notify server-configured destinations about new issues,
// regressions, crash-free sessions dropping below a threshold and changes in usage or revenue metrics.
// Scheduled digests (digests.ts) send through the same destinations, renderer and outbox.
//
// Destinations (webhook, Slack, Teams, Discord, email) are configured only by whoever runs the server, through
// PULSO_ALERT_DESTINATIONS or PULSO_ALERT_DESTINATIONS_FILE. The dashboard and the API only see their ID,
// name and type, so a dashboard user can neither point Pulso at an arbitrary URL nor read a secret.
//
// Alerts go through a durable outbox (alert_deliveries): matching writes a row in the same transaction as the
// ingest that caused it, and the dispatcher sends pending rows with retries and backoff. A unique dedup key
// per destination keeps one notification per issue, regression or threshold breach.
import { DateTime, Effect, Option } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { z } from "zod";
import type { Audit } from "./audit.ts";
import { type DB, parse } from "./db.ts";
import { scrubText } from "./privacy.ts";
import { nowMillis, shortId } from "./util.ts";

// ───────── Destinations (server configuration) ─────────

const httpsUrl = z
  .string()
  .url()
  .refine((u) => u.startsWith("https://"), "must use https://");
const destinationBase = {
  id: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,39}$/, "use 1-40 lowercase letters, digits, _ or -"),
  name: z.string().trim().min(1).max(80),
  /** Language of the notification text. */
  locale: z.enum(["en", "es"]).default("en"),
};

/** Hosts of Teams Workflows webhooks: the public cloud, then US Government GCC, GCC High and DoD. */
const TEAMS_HOSTS = [
  ".api.powerplatform.com",
  ".api.gov.powerplatform.microsoft.us",
  ".api.high.powerplatform.microsoft.us",
  ".api.appsplatform.us",
];

export const destinationSchema = z.discriminatedUnion("type", [
  z.object({
    ...destinationBase,
    type: z.literal("webhook"),
    url: httpsUrl,
    /** Signs each request with HMAC-SHA256 so the receiver can verify it came from Pulso. */
    secret: z.string().min(16).max(256).optional(),
  }),
  z.object({
    ...destinationBase,
    type: z.literal("slack"),
    /** hooks.slack-gov.com is the same service for GovSlack. */
    url: httpsUrl.refine(
      (u) => ["hooks.slack.com", "hooks.slack-gov.com"].includes(new URL(u).hostname),
      "must be a hooks.slack.com URL",
    ),
  }),
  z.object({
    ...destinationBase,
    type: z.literal("teams"),
    /** Only Workflows webhooks: Microsoft retired the older ones, on webhook.office.com, in May 2026. */
    url: httpsUrl.refine((u) => {
      const url = new URL(u);
      return TEAMS_HOSTS.some((host) => url.hostname.endsWith(host)) && url.pathname.includes("/workflows/");
    }, "must be the URL of a Teams Workflows webhook, on api.powerplatform.com"),
  }),
  z.object({
    ...destinationBase,
    type: z.literal("discord"),
    url: httpsUrl.refine((u) => {
      const url = new URL(u);
      // The test versions of the Discord app, PTB and Canary, copy webhook URLs with their own subdomain.
      return (
        /^((ptb|canary)\.)?(discord|discordapp)\.com$/.test(url.hostname) && /^\/api\/(v\d+\/)?webhooks\//.test(url.pathname)
      );
    }, "must be a discord.com/api/webhooks URL"),
  }),
  z.object({
    ...destinationBase,
    type: z.literal("email"),
    /** HTTP email API that accepts { from, to, subject, text } with a bearer key, such as Resend's /emails. */
    endpoint: httpsUrl,
    apiKey: z.string().min(1).max(512),
    from: z.string().min(3).max(200),
    to: z.array(z.email()).min(1).max(20),
  }),
]);
export type Destination = z.infer<typeof destinationSchema>;
export const DESTINATION_TYPES = ["webhook", "slack", "teams", "discord", "email"] as const;

/**
 * Parses the destinations JSON. Errors name the entry and field, never a value, because the JSON
 * holds webhook URLs and API keys.
 */
export const parseDestinations = (raw: string | undefined): Destination[] => {
  if (!raw?.trim()) return [];
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new Error("PULSO_ALERT_DESTINATIONS is not valid JSON");
  }
  const parsed = z.array(destinationSchema).max(50).safeParse(value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new Error(`PULSO_ALERT_DESTINATIONS: ${issue?.path.join(".") || "value"} ${issue?.message ?? "is invalid"}`);
  }
  const ids = new Set<string>();
  for (const d of parsed.data) {
    if (ids.has(d.id)) throw new Error(`PULSO_ALERT_DESTINATIONS: duplicate id "${d.id}"`);
    ids.add(d.id);
  }
  return parsed.data;
};

/** What the API shows of a destination. */
export const publicDestination = (d: Destination) => ({ id: d.id, name: d.name, type: d.type });

// ───────── Rules (dashboard configuration) ─────────

export const ALERT_KINDS = ["new_issue", "regression", "crash_free", "metric"] as const;
export type AlertKind = (typeof ALERT_KINDS)[number];

export const ALERT_METRICS = ["events", "sessions", "active_users", "errors", "revenue"] as const;
export type AlertMetric = (typeof ALERT_METRICS)[number];
export const ALERT_CONDITIONS = ["above", "below", "drops", "rises"] as const;
export type AlertCondition = (typeof ALERT_CONDITIONS)[number];
/** `drops` and `rises` are not evaluated when the earlier window holds less than this (events, users, USD…). */
export const DEFAULT_MIN_BASELINE = 20;
/** `drops` and `rises` compare a window with the same one this long before, so weekday and hour match. */
const BASELINE_OFFSET_MS = 7 * 86_400_000;
const comparesWindows = (condition: AlertCondition) => condition === "drops" || condition === "rises";

const ruleBase = {
  name: z.string().trim().min(1).max(80),
  destinations: z
    .array(z.string().max(40))
    .min(1)
    .max(5)
    .refine((ids) => new Set(ids).size === ids.length, "duplicate destination"),
  enabled: z.boolean().default(true),
};
export const ruleSchema = z.discriminatedUnion("kind", [
  z.object({ ...ruleBase, kind: z.literal("new_issue"), fatalOnly: z.boolean().default(false) }),
  z.object({ ...ruleBase, kind: z.literal("regression"), fatalOnly: z.boolean().default(false) }),
  z.object({
    ...ruleBase,
    kind: z.literal("crash_free"),
    /** Alert when crash-free sessions fall below this percentage. */
    threshold: z.number().min(50).max(100),
    windowHours: z.int().min(1).max(168).default(24),
    /** Below this many sessions in the window the rate is too noisy to alert on. */
    minSessions: z.int().min(1).max(1_000_000).default(100),
  }),
  z
    .object({
      ...ruleBase,
      kind: z.literal("metric"),
      metric: z.enum(ALERT_METRICS),
      /** Only tracked events with this name. */
      eventName: z.string().trim().min(1).max(200).optional(),
      condition: z.enum(ALERT_CONDITIONS),
      /** A value for `above` and `below`; a percentage for `drops` and `rises`. */
      threshold: z.number().min(-1e12).max(1e12),
      windowHours: z.int().min(1).max(168).default(24),
      minBaseline: z.number().min(1).max(1e12).optional(),
    })
    .superRefine((r, ctx) => {
      const issue = (path: string, message: string) => ctx.addIssue({ code: "custom", path: [path], message });
      if (r.eventName !== undefined && r.metric !== "events") issue("eventName", "only for the events metric");
      if (comparesWindows(r.condition)) {
        if (r.threshold <= 0 || r.threshold > (r.condition === "drops" ? 100 : 100_000))
          issue("threshold", "percentage out of range");
      } else if (r.threshold < 0 && r.metric !== "revenue") issue("threshold", "must not be negative");
    }),
]);
export type RuleInput = z.infer<typeof ruleSchema>;

type RuleRow = {
  id: string;
  app_id: string;
  name: string;
  kind: AlertKind;
  destinations: string;
  fatal_only: number;
  threshold: number | null;
  window_hours: number | null;
  min_sessions: number | null;
  enabled: number;
  state: "ok" | "firing";
  last_value: number | null;
  last_evaluated_at: number | null;
  last_fired_at: number | null;
  created_at: number;
  updated_at: number;
  metric: AlertMetric | null;
  event_name: string | null;
  condition: AlertCondition | null;
  min_baseline: number | null;
};

const metricSettings = (r: RuleRow) => {
  const condition = r.condition ?? "above";
  return {
    metric: r.metric ?? "events",
    ...(r.event_name === null ? {} : { eventName: r.event_name }),
    condition,
    threshold: r.threshold ?? 0,
    windowHours: r.window_hours ?? 24,
    ...(comparesWindows(condition) ? { minBaseline: r.min_baseline ?? DEFAULT_MIN_BASELINE } : {}),
  };
};

const ruleOf = (r: RuleRow) => ({
  id: r.id,
  name: r.name,
  kind: r.kind,
  destinations: parse<string[]>(r.destinations) ?? [],
  enabled: r.enabled === 1,
  ...(r.kind === "crash_free"
    ? { threshold: r.threshold ?? 99, windowHours: r.window_hours ?? 24, minSessions: r.min_sessions ?? 100 }
    : r.kind === "metric"
      ? metricSettings(r)
      : { fatalOnly: r.fatal_only === 1 }),
  state: r.state,
  lastValue: r.last_value,
  lastEvaluatedAt: r.last_evaluated_at,
  lastFiredAt: r.last_fired_at,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});
export type AlertRule = ReturnType<typeof ruleOf>;

// ───────── Notifications ─────────

export type NotificationKind = AlertKind | "crash_free_recovered" | "metric_recovered" | "test" | "digest";

/**
 * A number of a digest and the same one for the previous period. `null` means there is no data, never zero.
 * `change` is a percentage of `previous` (percentage points for rates), or null when it cannot be told.
 */
export interface DigestNumber {
  value: number | null;
  previous: number | null;
  change: number | null;
}

/** What a digest reports: aggregates of one app, never anything about a single user. */
export interface DigestFacts {
  digestId: string;
  frequency: "daily" | "weekly";
  timeZone: string;
  /** First and last day of the period in `timeZone`, as YYYY-MM-DD. */
  from: string;
  to: string;
  /** Sent with "Send now". */
  test: boolean;
  activeUsers: DigestNumber;
  sessions: DigestNumber;
  /** Percentage of sessions without a crash. */
  crashFreeSessions: DigestNumber;
  newIssues: DigestNumber;
  /** Absent when the app has no RevenueCat production data. */
  netRevenue?: DigestNumber;
  topIssues: { type: string; title: string; users: number }[];
  topEvents: (DigestNumber & { name: string })[];
}

type NotificationBase = {
  app: { id: string; name: string };
  /** Dashboard link to the issue or app. */
  url: string;
  at: number;
};

/** What a notification says, kept apart from how each destination type formats it. Never holds PII. */
export type Notification = NotificationBase &
  (
    | {
        kind: Exclude<NotificationKind, "digest">;
        /** Facts the text is built from: issue type, scrubbed message, release, rate… */
        facts: Record<string, string | number | null>;
      }
    | { kind: "digest"; facts: DigestFacts }
  );

const esNumber = new Intl.NumberFormat("es", { maximumFractionDigits: 6 });
/** "12.345,6", as Spanish writes it. */
const es = (n: number) => esNumber.format(n);
/** "1,4 %": Spanish puts a space before the sign, which must not wrap to the next line. */
const esPct = (n: number) => `${es(n)}\u00a0%`;

const TEXT = {
  en: {
    number: (n: number) => String(n),
    percent: (n: number) => `${n}%`,
    new_issue: "New issue",
    regression: "Regression",
    crash_free: "Crash-free sessions below threshold",
    crash_free_recovered: "Crash-free sessions recovered",
    metric: "Metric alert",
    metric_recovered: "Metric back to normal",
    test: "Test notification",
    testBody: "Alerts from Pulso reach this destination.",
    rate: (rate: number, threshold: number, sessions: number, hours: number) =>
      `${rate}% crash-free sessions (threshold ${threshold}%) over ${sessions} sessions in the last ${hours} h`,
    metrics: {
      events: "Events",
      sessions: "Sessions",
      active_users: "Active users",
      errors: "Errors",
      revenue: "Net revenue (USD)",
    },
    window: (metric: string, hours: number, value: number) => `${metric} in the last ${hours} h: ${value}`,
    limit: { above: (t: number) => `alerts above ${t}`, below: (t: number) => `alerts below ${t}` },
    compared: (change: number, baseline: number) =>
      `${change < 0 ? "down" : "up"} ${Math.abs(change)}% from ${baseline} a week earlier`,
    change: { drops: (t: number) => `alerts on a drop of ${t}%`, rises: (t: number) => `alerts on a rise of ${t}%` },
    release: "Release",
    open: "Open in Pulso",
    digest: {
      daily: "Daily digest",
      weekly: "Weekly digest",
      test: "test",
      period: (from: string, to: string, zone: string) => (from === to ? `${from} (${zone})` : `${from} to ${to} (${zone})`),
      compared: { daily: "Changes are against the day before.", weekly: "Changes are against the 7 days before." },
      activeUsers: "Active users",
      sessions: "Sessions",
      crashFreeSessions: "Crash-free sessions",
      newIssues: "New issues",
      netRevenue: "Net revenue (USD)",
      topIssues: "New issues that reached most users:",
      users: (n: number) => (n === 1 ? "1 user" : `${n} users`),
      topEvents: "Top events:",
      noData: "no data",
      noComparison: "no earlier data",
      previous: (value: string) => `before: ${value}`,
      versus: (change: string, value: string) => `${change} from ${value}`,
      points: "points",
    },
  },
  es: {
    number: es,
    percent: esPct,
    new_issue: "Nueva incidencia",
    regression: "Regresión",
    crash_free: "Sesiones sin crashes por debajo del umbral",
    crash_free_recovered: "Sesiones sin crashes recuperadas",
    metric: "Alerta de métrica",
    metric_recovered: "Métrica de vuelta a la normalidad",
    test: "Notificación de prueba",
    testBody: "Las alertas de Pulso llegan a este destino.",
    rate: (rate: number, threshold: number, sessions: number, hours: number) =>
      `${esPct(rate)} de sesiones sin crashes (umbral ${esPct(threshold)}) en ${es(sessions)} sesiones de las últimas ${hours} h`,
    metrics: {
      events: "Eventos",
      sessions: "Sesiones",
      active_users: "Usuarios activos",
      errors: "Errores",
      revenue: "Ingresos netos (USD)",
    },
    window: (metric: string, hours: number, value: number) => `${metric} en las últimas ${hours} h: ${es(value)}`,
    limit: { above: (t: number) => `avisa por encima de ${es(t)}`, below: (t: number) => `avisa por debajo de ${es(t)}` },
    compared: (change: number, baseline: number) =>
      `${change < 0 ? "bajan" : "suben"} un ${esPct(Math.abs(change))} desde ${es(baseline)} una semana antes`,
    change: { drops: (t: number) => `avisa al bajar un ${esPct(t)}`, rises: (t: number) => `avisa al subir un ${esPct(t)}` },
    release: "Versión",
    open: "Abrir en Pulso",
    digest: {
      daily: "Resumen diario",
      weekly: "Resumen semanal",
      test: "prueba",
      period: (from: string, to: string, zone: string) => (from === to ? `${from} (${zone})` : `Del ${from} al ${to} (${zone})`),
      compared: { daily: "Cambios respecto al día anterior.", weekly: "Cambios respecto a los 7 días anteriores." },
      activeUsers: "Usuarios activos",
      sessions: "Sesiones",
      crashFreeSessions: "Sesiones sin crashes",
      newIssues: "Nuevas incidencias",
      netRevenue: "Ingresos netos (USD)",
      topIssues: "Nuevas incidencias que llegaron a más usuarios:",
      users: (n: number) => (n === 1 ? "1 usuario" : `${es(n)} usuarios`),
      topEvents: "Eventos principales:",
      noData: "sin datos",
      noComparison: "sin datos anteriores",
      previous: (value: string) => `antes: ${value}`,
      versus: (change: string, value: string) => `${change} desde ${value}`,
      points: "puntos",
    },
  },
} as const;

/** Puts a plus sign before what `format` writes for a rise. */
const signed = (n: number, format: (n: number) => string) => `${n > 0 ? "+" : ""}${format(n)}`;

/** Title and lines of a digest. The first line states the period, and is what the delivery history shows. */
const describeDigest = (app: string, f: DigestFacts, locale: "en" | "es") => {
  const { number, percent, digest: t } = TEXT[locale];
  /** "120 (+20% from 100)", or why there is nothing to compare with. */
  const show = (n: DigestNumber, rate = false) => {
    const write = rate ? percent : number;
    if (n.value === null) return t.noData;
    const value = write(n.value);
    if (n.previous === null) return `${value} (${t.noComparison})`;
    const previous = write(n.previous);
    if (n.change === null) return `${value} (${t.previous(previous)})`;
    const change = rate ? `${signed(n.change, number)} ${t.points}` : signed(n.change, percent);
    return `${value} (${t.versus(change, previous)})`;
  };
  const lines = [
    t.period(f.from, f.to, f.timeZone),
    t.compared[f.frequency],
    `${t.activeUsers}: ${show(f.activeUsers)}`,
    `${t.sessions}: ${show(f.sessions)}`,
    `${t.crashFreeSessions}: ${show(f.crashFreeSessions, true)}`,
    `${t.newIssues}: ${show(f.newIssues)}`,
    ...(f.netRevenue ? [`${t.netRevenue}: ${show(f.netRevenue)}`] : []),
  ];
  if (f.topIssues.length > 0)
    lines.push(t.topIssues, ...f.topIssues.map((i, k) => `${k + 1}. ${i.type}: ${i.title} (${t.users(i.users)})`));
  if (f.topEvents.length > 0) lines.push(t.topEvents, ...f.topEvents.map((e, k) => `${k + 1}. ${e.name}: ${show(e)}`));
  const title = `[${app}] ${t[f.frequency]}${f.test ? ` (${t.test})` : ""}`;
  return { title, lines, open: TEXT[locale].open };
};

/** Title and plain-text lines of a notification in the destination's language. */
export const describe = (n: Notification, locale: "en" | "es" = "en") => {
  if (n.kind === "digest") return describeDigest(n.app.name, n.facts, locale);
  const t = TEXT[locale];
  const f = n.facts;
  const title = `[${n.app.name}] ${t[n.kind]}`;
  const lines: string[] = [];
  if (n.kind === "new_issue" || n.kind === "regression") {
    lines.push(`${f.type ?? "Error"}: ${f.message ?? ""}`.trim());
    if (f.culprit) lines.push(String(f.culprit));
    if (f.release) lines.push(`${t.release}: ${f.release}`);
  } else if (n.kind === "crash_free" || n.kind === "crash_free_recovered") {
    lines.push(t.rate(Number(f.rate), Number(f.threshold), Number(f.sessions), Number(f.windowHours)));
  } else if (n.kind === "metric" || n.kind === "metric_recovered") {
    const name = t.metrics[f.metric as AlertMetric];
    const label = f.eventName ? `${name} “${f.eventName}”` : name;
    const condition = f.condition as AlertCondition;
    const current = t.window(label, Number(f.windowHours), Number(f.value));
    lines.push(
      condition === "above" || condition === "below"
        ? `${current} (${t.limit[condition](Number(f.threshold))})`
        : `${current}, ${t.compared(Number(f.change), Number(f.baseline))} (${t.change[condition](Number(f.threshold))})`,
    );
  } else lines.push(t.testBody);
  return { title, lines, open: t.open };
};

/** Text no longer than `max`, without half an emoji at the end. */
export const cut = (s: string, max: number) => s.slice(0, max).replace(/[\uD800-\uDBFF]$/, "");

/** JSON for a channel. Half an emoji sent by an app is not valid Unicode, and a strict parser refuses the whole body. */
const jsonBody = (value: unknown) =>
  JSON.stringify(value, (_, v: unknown) => (typeof v === "string" ? v.replace(/\p{Surrogate}/gu, "\ufffd") : v));

const slackEscape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const discordEscape = (s: string) => s.replace(/([\\*_~`|[\]()<>#@])/g, "\\$1");

export interface OutboundRequest {
  url: string;
  headers: Record<string, string>;
  body: string;
}

/** Whether a notification is no cause for alarm, which channels show in green instead of red. */
const isCalm = (kind: NotificationKind) => kind.endsWith("_recovered") || kind === "test" || kind === "digest";

/** A paragraph of an Adaptive Card. Unlike a TextBlock, it shows text from an app as it is, without Markdown. */
const paragraph = (text: string, style: Record<string, string> = {}, spacing = "Small") => ({
  type: "RichTextBlock",
  spacing,
  inlines: [{ type: "TextRun", text, ...style }],
});

/** Formats a notification as the HTTP request a destination expects. */
export const render = (d: Destination, n: Notification, deliveryId: string, sentAt: number): OutboundRequest => {
  const { title, lines, open } = describe(n, d.locale);
  const json = { "content-type": "application/json", "user-agent": "Pulso-Alerts/1" };
  switch (d.type) {
    case "webhook": {
      const body = jsonBody({
        type: "pulso.alert",
        version: 1,
        id: deliveryId,
        kind: n.kind,
        app: n.app,
        title,
        text: lines.join("\n"),
        facts: n.facts,
        url: n.url,
        at: n.at,
      });
      const headers: Record<string, string> = { ...json, "x-pulso-delivery": deliveryId, "x-pulso-timestamp": String(sentAt) };
      if (d.secret) headers["x-pulso-signature"] = `sha256=${signature(d.secret, sentAt, body)}`;
      return { url: d.url, headers, body };
    }
    case "slack":
      return {
        url: d.url,
        headers: json,
        body: jsonBody({
          // Phones show only this in the push notification, so it says what happened too.
          text: slackEscape(cut([title, lines[0]].join("\n"), 500)),
          blocks: [
            { type: "header", text: { type: "plain_text", text: cut(title, 150) } },
            {
              type: "section",
              text: {
                type: "mrkdwn",
                // Cut after escaping, which makes it longer, and never through an entity such as &amp;.
                text: cut(lines.map(slackEscape).join("\n"), 2900).replace(/&[a-z]*$/, ""),
                // Text from an app must not turn into links or mentions.
                verbatim: true,
              },
            },
            { type: "section", text: { type: "mrkdwn", text: `<${n.url}|${slackEscape(open)}>` } },
          ],
        }),
      };
    case "teams":
      return {
        url: d.url,
        headers: json,
        body: jsonBody({
          type: "message",
          attachments: [
            {
              contentType: "application/vnd.microsoft.card.adaptive",
              contentUrl: null,
              content: {
                $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
                type: "AdaptiveCard",
                version: "1.2",
                msteams: { width: "Full" },
                body: [
                  paragraph(cut(title, 256), {
                    size: "Medium",
                    weight: "Bolder",
                    color: isCalm(n.kind) ? "Good" : "Attention",
                  }),
                  // A paragraph per line: a TextRun shows a line break as a space.
                  ...lines.flatMap((line) => line.split(/\s*\n\s*/)).map((line) => paragraph(cut(line, 500))),
                ],
                actions: [{ type: "Action.OpenUrl", title: open, url: n.url }],
              },
            },
          ],
        }),
      };
    case "discord": {
      const url = new URL(d.url);
      // Otherwise Discord answers 204 even when it could not save the message.
      url.searchParams.set("wait", "true");
      const description = cut(lines.map(discordEscape).join("\n"), 4000).replace(/\\+$/, "");
      // Without PUBLIC_URL the link is on localhost, which Discord may refuse as an embed URL, message and all.
      const linkable = URL.canParse(n.url) && new URL(n.url).hostname.includes(".");
      return {
        url: url.href,
        headers: json,
        body: jsonBody({
          username: "Pulso",
          // Never ping @everyone, roles or users from text that came from an app.
          allowed_mentions: { parse: [] },
          embeds: [
            {
              title: cut(title, 256),
              ...(linkable ? { description, url: n.url } : { description: `${description}\n${open}: ${n.url}` }),
              timestamp: DateTime.formatIso(DateTime.makeUnsafe(n.at)),
              color: isCalm(n.kind) ? 0x2e9e6b : 0xd64545,
            },
          ],
        }),
      };
    }
    case "email":
      return {
        url: d.endpoint,
        headers: { ...json, authorization: `Bearer ${d.apiKey}`, "idempotency-key": deliveryId },
        body: jsonBody({
          from: d.from,
          to: d.to,
          subject: cut(`[Pulso] ${title}`, 200),
          text: [...lines, "", `${open}: ${n.url}`].join("\n"),
        }),
      };
  }
};

/** HMAC-SHA256 of `${timestamp}.${body}`, hex encoded. Receivers recompute it with the shared secret. */
export const signature = (secret: string, timestamp: number, body: string) =>
  new Bun.CryptoHasher("sha256", secret).update(`${timestamp}.${body}`).digest("hex");

// ───────── Outbox and dispatcher ─────────

/** Wait before each retry; after the last one the delivery is marked failed. */
export const RETRY_DELAYS_MS = [60_000, 5 * 60_000, 30 * 60_000, 2 * 3_600_000, 6 * 3_600_000];
/** How long a destination's other notifications wait after it does not answer or says it gets too many. */
export const DESTINATION_PAUSE_MS = 60_000;
/** Longest wait a destination can ask for with Retry-After. */
export const MAX_RETRY_AFTER_MS = 6 * 3_600_000;
/** Most issue notifications one rule sends per hour; the rest are kept as suppressed. */
export const RULE_HOURLY_LIMIT = 20;
/** At most this many test notifications per destination every 10 minutes. */
export const TEST_LIMIT = 5;
/** Minimum time between two crash-free or metric alerts of the same rule. */
export const CRASH_FREE_COOLDOWN_MS = 3_600_000;
/** A metric rule is evaluated at most this often: its queries read every row of its windows. */
export const METRIC_INTERVAL_MS = 5 * 60_000;
export const DELIVERY_RETENTION_MS = 30 * 86_400_000;
const REQUEST_TIMEOUT = "10 seconds";

type DeliveryRow = {
  id: string;
  app_id: string;
  rule_id: string | null;
  destination: string;
  kind: NotificationKind;
  dedup_key: string;
  payload: string;
  status: "pending" | "sent" | "failed" | "suppressed";
  attempts: number;
  next_attempt_at: number | null;
  last_error: string | null;
  created_at: number;
  sent_at: number | null;
  digest_id: string | null;
};

/** What a Retry-After header asks to wait, in seconds or until a date. Zero when it is missing or makes no sense. */
export const retryAfterMs = (header: string | undefined, at: number) => {
  const value = header?.trim();
  if (!value) return 0;
  const wait = /^\d+(\.\d+)?$/.test(value) ? Number(value) * 1000 : Date.parse(value) - at;
  return Number.isFinite(wait) ? Math.min(Math.max(Math.ceil(wait), 0), MAX_RETRY_AFTER_MS) : 0;
};

/** Fetch-compatible function. Tests inject one so no notification leaves the process. */
export type Fetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface AlertsOptions {
  destinations: readonly Destination[];
  /** Dashboard base URL for links in notifications. */
  publicUrl: string;
  audit: Audit;
  now?: () => number;
  /** Replaces the fetch implementation behind the HTTP client. Injected by tests. */
  fetch?: Fetch;
  /** The database cannot be written: this is a query worker, and the server already filled in what is below. */
  readOnly?: boolean;
}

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
    appCreatedAt: db.prepare("SELECT created_at FROM apps WHERE id = ?"),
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
    due: db.prepare(
      "SELECT * FROM alert_deliveries WHERE status = 'pending' AND next_attempt_at <= ? ORDER BY next_attempt_at LIMIT ?",
    ),
    nextAttempt: db.prepare("SELECT next_attempt_at at FROM alert_deliveries WHERE id = ?"),
    defer: db.prepare(
      "UPDATE alert_deliveries SET next_attempt_at = ? WHERE destination = ? AND status = 'pending' AND next_attempt_at < ?",
    ),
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

  // Metric values over (from, to], with the meaning metrics.ts and reports.ts give them. Each is a range scan on
  // an (app_id, time) index; `+kind` keeps SQLite from picking the (app_id, kind, name, ts) one, which would read
  // the app's whole history when no name narrows it.
  const production = "(environment IS NULL OR environment = 'PRODUCTION')";
  const range = (select: string, table: string, ts: string, extra = "") =>
    db.prepare(`SELECT ${select} v FROM ${table} WHERE app_id = ? AND ${ts} > ? AND ${ts} <= ?${extra}`);
  const values = {
    events: range("COUNT(*)", "events", "ts", " AND +kind IN ('track', 'screen')"),
    namedEvents: range("COUNT(*)", "events", "ts", " AND kind = 'track' AND name = ?"),
    sessions: range("COUNT(*)", "sessions", "started_at"),
    active_users: range("COUNT(DISTINCT user_key)", "sessions", "started_at"),
    errors: range("COUNT(*)", "errors", "ts"),
    revenue: range("TOTAL(price_usd)", "revenue_events", "ts", ` AND ${production}`),
  };
  /** Oldest data of an app: its telemetry, or its production revenue for revenue rules. */
  const oldest = {
    telemetry: ["sessions.started_at", "events.ts", "errors.ts"].map((source) => {
      const [table, column] = source.split(".");
      return db.prepare(`SELECT MIN(${column}) v FROM ${table} WHERE app_id = ?`);
    }),
    revenue: [db.prepare(`SELECT MIN(ts) v FROM revenue_events WHERE app_id = ? AND ${production}`)],
  };

  const metricValue = (rule: RuleRow, from: number, to: number) => {
    const metric = rule.metric ?? "events";
    const row =
      metric === "events" && rule.event_name !== null
        ? values.namedEvents.get(rule.app_id, from, to, rule.event_name)
        : values[metric].get(rule.app_id, from, to);
    return Math.round(Number((row as { v: number }).v) * 100) / 100;
  };

  /**
   * Whether the app was already sending data at `since`. Without this, a new app reads as a drop to nothing.
   * Offline queues can carry timestamps older than the app, so its creation time bounds the answer.
   */
  const sendingSince = (rule: RuleRow, since: number) => {
    const created = (q.appCreatedAt.get(rule.app_id) as { created_at: number } | undefined)?.created_at;
    if (created === undefined || created > since) return false;
    return oldest[rule.metric === "revenue" ? "revenue" : "telemetry"].some((statement) => {
      const first = (statement.get(rule.app_id) as { v: number | null }).v;
      return first !== null && first <= since;
    });
  };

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

  /** Sends one delivery and records the outcome. Errors keep only a status or a short reason, never a URL. */
  const deliver = Effect.fn("alerts.deliver")(function* (row: DeliveryRow) {
    const destination = byId.get(row.destination);
    const attempts = row.attempts + 1;
    const fail = (error: string, retry: boolean, wait = 0) => {
      const delay = RETRY_DELAYS_MS[attempts - 1];
      if (retry && delay !== undefined) {
        db.prepare("UPDATE alert_deliveries SET attempts = ?, next_attempt_at = ?, last_error = ? WHERE id = ?").run(
          attempts,
          now() + Math.max(delay, wait),
          error,
          row.id,
        );
        return "retry" as const;
      }
      db.prepare(
        "UPDATE alert_deliveries SET status = 'failed', attempts = ?, next_attempt_at = NULL, last_error = ? WHERE id = ?",
      ).run(attempts, error, row.id);
      opts.audit.record({
        action: "alert.failed",
        actor: null,
        appId: row.app_id,
        target: row.destination,
        details: { kind: row.kind, attempts, error, ...(row.rule_id ? { rule: row.rule_id } : {}) },
      });
      return "failed" as const;
    };
    if (!destination) return fail("destination not configured", false);
    const n = parse<Notification>(row.payload);
    if (!n) return fail("invalid payload", false);
    const request = render(destination, n, row.id, now());
    const response = yield* HttpClient.execute(
      HttpClientRequest.post(request.url).pipe(
        HttpClientRequest.setHeaders(request.headers),
        HttpClientRequest.bodyText(request.body, "application/json"),
      ),
    ).pipe(
      Effect.timeoutOption(REQUEST_TIMEOUT),
      Effect.result,
      // Never follow redirects: a destination must not bounce Pulso to another host.
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
      // Nor send it the server's trace IDs, which the client adds by default.
      Effect.provideService(HttpClient.TracerPropagationEnabled, false),
      Effect.provide(FetchHttpClient.layer),
      opts.fetch ? Effect.provideService(FetchHttpClient.Fetch, opts.fetch as typeof globalThis.fetch) : (self) => self,
    );
    // The rest of this destination's queue waits too, without using up attempts: insisting on a channel that is over
    // its limit can get Pulso blocked, and one that does not answer would hold up the others for each timeout.
    const pause = (wait: number) => {
      const until = now() + Math.max(wait, DESTINATION_PAUSE_MS);
      q.defer.run(until, row.destination, until);
    };
    if (response._tag === "Failure" || Option.isNone(response.success)) {
      pause(0);
      return fail(response._tag === "Failure" ? "network error" : "timeout", true);
    }
    const { status, headers } = response.success.value;
    if (status >= 200 && status < 300) {
      db.prepare(
        "UPDATE alert_deliveries SET status = 'sent', attempts = ?, sent_at = ?, next_attempt_at = NULL, last_error = NULL WHERE id = ?",
      ).run(attempts, now(), row.id);
      return "sent" as const;
    }
    const wait = retryAfterMs(headers["retry-after"], now());
    if (status === 429) pause(wait);
    // Rate limits, timeouts and server errors may pass; other answers (bad URL, revoked webhook) will not. An email
    // API answers 409 while it still works on an earlier attempt with the same idempotency key.
    const passing = status === 408 || status === 429 || status >= 500 || (status === 409 && destination.type === "email");
    return fail(`HTTP ${status}`, passing, wait);
  });

  /** Sends every delivery that is due, one at a time. */
  const dispatch = Effect.fn("alerts.dispatch")(function* (limit = 25) {
    const rows = q.due.all(now(), limit) as DeliveryRow[];
    const outcomes = { sent: 0, retry: 0, failed: 0 };
    for (const row of rows) {
      // An earlier one in this pass may have put its destination on hold.
      if (Number((q.nextAttempt.get(row.id) as { at: number | null }).at) > now()) continue;
      outcomes[yield* deliver(row)]++;
    }
    return outcomes;
  });

  const listRules = (appId: string) => (q.rules.all(appId) as RuleRow[]).map(ruleOf);
  const getRule = (appId: string, id: string) => {
    const row = q.rule.get(appId, id) as RuleRow | undefined;
    return row ? ruleOf(row) : null;
  };

  /** The first destination ID that the server does not know, if any. */
  const unknownDestination = (ids: readonly string[]) => ids.find((id) => !byId.has(id)) ?? null;

  const saveRule = (appId: string, input: RuleInput, id: string = shortId()) => {
    const at = now();
    const existing = q.rule.get(appId, id) as RuleRow | undefined;
    const crash = input.kind === "crash_free" ? input : null;
    const metric = input.kind === "metric" ? input : null;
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
         metric, event_name, condition, min_baseline, enabled, state, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ok', ?, ?)
       ON CONFLICT (id) DO UPDATE SET name = excluded.name, kind = excluded.kind, destinations = excluded.destinations,
         fatal_only = excluded.fatal_only, threshold = excluded.threshold, window_hours = excluded.window_hours,
         min_sessions = excluded.min_sessions, metric = excluded.metric, event_name = excluded.event_name,
         condition = excluded.condition, min_baseline = excluded.min_baseline,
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
      input.enabled ? 1 : 0,
      at,
      at,
      reset ? 1 : 0,
    );
    // A metric rule that now watches something else is checked at the next pass, not after its interval.
    if (metric && reset) db.prepare("UPDATE alert_rules SET last_value = NULL, last_evaluated_at = NULL WHERE id = ?").run(id);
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
    onIssue,
    evaluate,
    dispatch,
    listRules,
    getRule,
    saveRule,
    deleteRule,
    unknownDestination,
    test,
    testLimited,
    enqueueDigest,
    listDeliveries,
    prune,
  };
};

export type Alerts = ReturnType<typeof createAlerts>;
