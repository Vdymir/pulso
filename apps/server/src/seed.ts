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
import { type DB, databasePath, openDb, tx } from "./db.ts";
import { createExperiments } from "./experiments.ts";
import { DEFAULT_GUARDRAILS } from "./guardrails.ts";
import { createIngest, type IngestEvent } from "./ingest.ts";
import { createRevenueCat } from "./revenuecat.ts";
import { type AnswerValue, createSurveys, surveyResponseSchema, type SurveyStatus, surveySchema } from "./surveys.ts";
import { bucket, compareVersions, nowMillis, DAY, token } from "./util.ts";

// PRNG determinista (mulberry32): la demo sale igual en cada ejecución.
const generator = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
let rand = generator(42);
const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)] as T;
const chance = (p: number) => rand() < p;
const between = (a: number, b: number) => a + rand() * (b - a);
const lognormal = (median: number, spread = 0.5) =>
  median * Math.exp(spread * Math.sqrt(-2 * Math.log(rand() || 1e-9)) * Math.cos(2 * Math.PI * rand()));
let n = 0;
/** Prefix of every generated ID, set per app so that seeding one app never reuses the IDs of another. */
let prefix = "seed";
/** Random lowercase hex for trace (32) and span (16) identifiers. */
const hex = (length: number) =>
  Array.from({ length }, () => Math.floor(rand() * 16).toString(16))
    .join("")
    .replace(/^0/, "1");
const uid = () => `${prefix}-${(++n).toString(36)}-${Math.floor(rand() * 1e9).toString(36)}`;

interface AppSpec {
  name: string;
  users: number;
  platforms: { name: string; weight: number }[];
  versions: { v: string; build: string; day: number }[]; // día (0-59) en que sale cada versión
  screens: string[];
  /** Web only: elements with click autocapture, the route they live in and the chance of a click per visit. */
  clicks?: { tag: "a" | "button"; name?: string; id?: string; route: string; p: number }[];
  surveys: SurveySeed[];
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
let campaignRand = generator(7);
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

// Autocapture and surveys draw from their own generators too, so they leave the rest of the demo unchanged.
let autoRand = generator(11);
const surveyRand = generator(13);
/**
 * Starts new sequences for one user. The demo leaves out what falls after the current time, so with a single sequence
 * for everyone each hour of the day would draw different people.
 */
const reseed = (app: number, user: number) => {
  const seed = Math.imul(app + 1, 0x9e3779b1) ^ Math.imul(user + 1, 0x85ebca6b);
  rand = generator(seed);
  campaignRand = generator(seed ^ 7);
  autoRand = generator(seed ^ 11);
};
const autoChance = (p: number) => autoRand() < p;
const surveyPick = <T>(xs: readonly T[]): T => xs[Math.floor(surveyRand() * xs.length)] as T;
/** Picks a value with the given weights, e.g. weighted([[5, 0.4], [4, 0.6]]). */
const weighted = <T>(options: readonly (readonly [T, number])[]): T => {
  let r = surveyRand() * options.reduce((sum, [, w]) => sum + w, 0);
  for (const [value, w] of options) if ((r -= w) <= 0) return value;
  return options[0]![0];
};
/** An NPS answer where `promoters`, `passives` and the rest (detractors) are the shares of each group. */
const npsAnswer = (promoters: number, passives: number) => {
  const r = surveyRand();
  if (r < promoters)
    return weighted([
      [9, 0.45],
      [10, 0.55],
    ] as const);
  if (r < promoters + passives)
    return weighted([
      [7, 0.5],
      [8, 0.5],
    ] as const);
  return weighted([
    [0, 0.05],
    [2, 0.08],
    [3, 0.1],
    [4, 0.15],
    [5, 0.25],
    [6, 0.37],
  ] as const);
};
/** An optional answer: given by a share `p` of the people who complete the survey. */
const sometimes = (p: number, answer: () => AnswerValue): AnswerValue | undefined => (surveyRand() < p ? answer() : undefined);

/**
 * A demo survey: its definition, how it ran, and how people reacted. Each person in the target sees it at most once
 * in a session where it would trigger; a share of them complete it, another share dismiss it and the rest leave it
 * open. Days count from the start of the demo (0-59) and must fall in the last 30 days, the oldest outcomes the
 * server accepts.
 */
interface SurveySeed {
  definition: unknown;
  status: SurveyStatus;
  startDay: number;
  stopDay?: number;
  showRate: number;
  completeRate: number;
  dismissRate: number;
  answers: Record<string, () => AnswerValue | undefined>;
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
      { v: "3.1.0", build: "310", day: 0 },
      { v: "3.2.0", build: "320", day: 24 },
      { v: "3.2.1", build: "321", day: 41 },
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
    surveys: [
      {
        definition: {
          name: "Workout check-in",
          questions: [
            {
              type: "rating",
              id: "workout",
              prompt: "How was today's workout?",
              required: true,
              lowLabel: "Bad",
              highLabel: "Great",
            },
            {
              type: "single",
              id: "improve",
              prompt: "What would make your workouts better?",
              choices: ["More variety", "Shorter sessions", "Better guidance", "Music integration"],
            },
            { type: "text", id: "comment", prompt: "Anything else you want to tell us?" },
          ],
          targeting: { event: "workout_completed", sample: 60 },
        },
        status: "active",
        startDay: 34,
        showRate: 0.55,
        completeRate: 0.58,
        dismissRate: 0.27,
        answers: {
          workout: () =>
            weighted([
              [5, 0.38],
              [4, 0.34],
              [3, 0.16],
              [2, 0.08],
              [1, 0.04],
            ] as const),
          improve: () =>
            sometimes(0.8, () =>
              weighted([
                ["More variety", 0.4],
                ["Shorter sessions", 0.2],
                ["Better guidance", 0.3],
                ["Music integration", 0.1],
              ] as const),
            ),
          comment: () =>
            sometimes(0.3, () =>
              surveyPick([
                "Loved the new interval timer",
                "The rest timer is too short for me",
                "Please add more stretching routines",
                "Syncing with my watch would be great",
                "The progress chart was slow to load",
              ]),
            ),
        },
      },
      {
        definition: {
          name: "Quarterly NPS",
          questions: [
            { type: "nps", id: "nps", prompt: "How likely are you to recommend FitTrack to a friend?", required: true },
            { type: "text", id: "reason", prompt: "What is the main reason for your score?" },
          ],
        },
        status: "stopped",
        startDay: 31,
        stopDay: 50,
        showRate: 0.35,
        completeRate: 0.42,
        dismissRate: 0.45,
        answers: {
          nps: () => npsAnswer(0.52, 0.3),
          reason: () =>
            sometimes(0.35, () =>
              surveyPick([
                "Simple and motivating",
                "Great workouts, but the app crashed on my progress screen",
                "The yearly plan is good value",
                "I wish there were more programs for beginners",
                "Notifications stopped working after the update",
              ]),
            ),
        },
      },
      {
        definition: {
          name: "Coaching features",
          questions: [
            {
              type: "multiple",
              id: "features",
              prompt: "Which coaching features would you use?",
              required: true,
              choices: ["Weekly plan", "Form videos", "Live classes", "Nutrition tips"],
            },
          ],
          targeting: { platforms: ["ios"], minAppVersion: "3.2.1", sample: 25 },
        },
        status: "draft",
        startDay: 55,
        showRate: 0,
        completeRate: 0,
        dismissRate: 0,
        answers: {},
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
      { v: "1.8.2", build: "182", day: 0 },
      { v: "1.9.0", build: "190", day: 30 },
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
    surveys: [
      {
        definition: {
          name: "Search quality",
          questions: [
            { type: "rating", id: "results", prompt: "How useful were these search results?", required: true },
            {
              type: "multiple",
              id: "problems",
              prompt: "What went wrong?",
              choices: ["Too few results", "Wrong recipes", "Too slow", "Missing filters"],
            },
            { type: "text", id: "missing", prompt: "What were you looking for?" },
          ],
          targeting: { event: "search", platforms: ["android"], minAppVersion: "1.9.0" },
        },
        status: "active",
        startDay: 36,
        showRate: 0.5,
        completeRate: 0.5,
        dismissRate: 0.35,
        answers: {
          results: () =>
            weighted([
              [5, 0.14],
              [4, 0.24],
              [3, 0.27],
              [2, 0.21],
              [1, 0.14],
            ] as const),
          problems: () =>
            sometimes(0.7, () => {
              const picked = ["Too few results", "Wrong recipes", "Too slow", "Missing filters"].filter(
                (_, i) => surveyRand() < [0.35, 0.3, 0.45, 0.25][i]!,
              );
              return picked.length ? picked : ["Too slow"];
            }),
          missing: () =>
            sometimes(0.4, () =>
              surveyPick([
                "vegan lasagna",
                "gluten free bread",
                "quick dinner for two",
                "meal prep chicken",
                "low sugar desserts",
              ]),
            ),
        },
      },
      {
        definition: {
          name: "Recipes+ NPS",
          questions: [
            { type: "nps", id: "nps", prompt: "How likely are you to recommend Recipes+ to a friend?", required: true },
            { type: "text", id: "reason", prompt: "What could we do better?" },
          ],
          targeting: { sample: 50 },
        },
        status: "active",
        startDay: 40,
        showRate: 0.4,
        completeRate: 0.35,
        dismissRate: 0.5,
        answers: {
          nps: () => npsAnswer(0.28, 0.3),
          reason: () =>
            sometimes(0.45, () =>
              surveyPick([
                "Images take forever to load",
                "Search rarely finds what I want",
                "The shopping list is great",
                "Too many ads before the premium plan",
                "More recipes in Spanish, please",
              ]),
            ),
        },
      },
    ],
  },
  {
    name: "Notes Pro",
    users: 420,
    platforms: [{ name: "web", weight: 1 }],
    versions: [
      { v: "2026.11.3", build: "2026113", day: 0 },
      { v: "2026.12.1", build: "2026121", day: 40 },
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
    clicks: [
      { tag: "button", name: "new-note", route: "/notes", p: 0.4 },
      { tag: "a", name: "open-note", route: "/notes", p: 0.7 },
      { tag: "button", name: "share-note", route: "/notes/:id", p: 0.12 },
      { tag: "button", id: "export-pdf", route: "/notes/:id", p: 0.1 },
      { tag: "button", name: "search-submit", route: "/search", p: 0.75 },
      { tag: "a", name: "billing-link", route: "/settings", p: 0.15 },
      { tag: "button", id: "theme-toggle", route: "/settings", p: 0.08 },
      { tag: "button", name: "upgrade", route: "/billing", p: 0.2 },
    ],
    surveys: [
      {
        definition: {
          name: "PDF export",
          questions: [
            {
              type: "single",
              id: "result",
              prompt: "Did the PDF look the way you expected?",
              required: true,
              choices: ["Yes", "Mostly", "No"],
            },
            { type: "text", id: "fix", prompt: "What should we fix?" },
          ],
          targeting: { event: "export_pdf" },
        },
        status: "active",
        startDay: 33,
        showRate: 0.7,
        completeRate: 0.65,
        dismissRate: 0.2,
        answers: {
          result: () =>
            weighted([
              ["Yes", 0.55],
              ["Mostly", 0.3],
              ["No", 0.15],
            ] as const),
          fix: () =>
            sometimes(0.35, () =>
              surveyPick([
                "Code blocks lose their formatting",
                "Images are cut at the page edge",
                "Export takes too long",
                "Add page numbers",
              ]),
            ),
        },
      },
      {
        definition: {
          name: "Pricing",
          questions: [
            {
              type: "single",
              id: "price",
              prompt: "How do you feel about the price of Notes Pro?",
              required: true,
              choices: ["Too expensive", "About right", "A bargain"],
            },
            { type: "nps", id: "nps", prompt: "How likely are you to recommend Notes Pro to a colleague?" },
          ],
          targeting: { event: "paywall_viewed" },
        },
        status: "stopped",
        startDay: 30,
        stopDay: 44,
        showRate: 0.8,
        completeRate: 0.45,
        dismissRate: 0.4,
        answers: {
          price: () =>
            weighted([
              ["Too expensive", 0.45],
              ["About right", 0.45],
              ["A bargain", 0.1],
            ] as const),
          nps: () => sometimes(0.85, () => npsAnswer(0.4, 0.35)),
        },
      },
    ],
    web: true,
  },
];

const DAYS = 60;

/** A session in the last 30 days where a survey could be shown, with when each event that can trigger one first happened. */
interface SurveyMoment {
  ts: number;
  sessionId: string;
  userId?: string;
  anonymousId: string;
  platform: string;
  appVersion: string;
  triggers: Map<string, number>;
}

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
    prefix = `seed-${slug}`;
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
      // Version and build the app last ran with, for lifecycle autocapture. Users never go back to an older version.
      let installed: { v: string; build: string } | undefined;

      for (let d = firstDay; d < DAYS; d++) {
        const age = d - firstDay;
        if (age > 0 && !chance(stickiness * 0.96 ** age + 0.03)) continue;
        const available = [...spec.versions].reverse().find((v) => v.day <= d - (chance(0.7) ? 0 : 5)) ?? spec.versions[0]!;
        const release = installed && compareVersions(installed.v, available.v) > 0 ? installed : available;
        const version = release.v;
        const ctx = { platform, appVersion: version };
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
            // Paywall → trial → (conversión | expira) → renovaciones → (cancelación) / reembolso.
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
                // Renewals happen up to the current time, so they must not decide what the user does next.
                const next = Math.floor(rand() * 2 ** 32);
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
                rand = generator(next);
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

/**
 * Creates the app's demo surveys through the same code as the admin API, then records their outcomes as the SDKs
 * would send them. Returns how many outcomes it recorded.
 */
function seedSurveys(
  db: DB,
  appId: string,
  spec: AppSpec,
  moments: readonly SurveyMoment[],
  at: { start: number; now: number },
): number {
  let clock = at.now;
  // Sampling buckets users by survey ID, so a random ID would sample different people on every run and change every
  // outcome drawn after it. The IDs follow the app instead, skipping any already taken in this database.
  const taken = db.prepare("SELECT 1 FROM surveys WHERE id = ?");
  let surveyCount = 0;
  const surveyId = () => {
    let next: string;
    do next = `${prefix}-survey-${(++surveyCount).toString(36)}`;
    while (taken.get(next));
    return next;
  };
  const surveys = createSurveys(db, { now: () => clock, id: surveyId });
  const byTime = [...moments].sort((a, b) => a.ts - b.ts);
  let recorded = 0;
  for (const seed of spec.surveys) {
    const startedAt = at.start + seed.startDay * DAY + 9 * 3_600_000;
    const stoppedAt = seed.stopDay === undefined ? null : at.start + seed.stopDay * DAY + 18 * 3_600_000;
    clock = startedAt - DAY;
    let survey = surveys.create(appId, surveySchema.parse(seed.definition), null);
    if (seed.status !== "draft") {
      clock = startedAt;
      const started = surveys.transition(appId, survey, "active");
      if ("error" in started) throw new Error(`${spec.name}: could not start "${survey.name}"`);
      survey = started;
    }
    if (seed.status === "stopped" && stoppedAt !== null) {
      clock = stoppedAt;
      const stopped = surveys.transition(appId, survey, "stopped");
      if ("error" in stopped) throw new Error(`${spec.name}: could not stop "${survey.name}"`);
      survey = stopped;
    }
    clock = at.now;
    if (seed.status === "draft") continue;

    const { event, platforms, minAppVersion, sample } = survey.targeting;
    const reached = new Set<string>();
    let outcome = 0;
    const record = (response: Record<string, unknown>) => {
      const result = surveys.record(appId, surveyResponseSchema.parse(response));
      if (!("accepted" in result)) throw new Error(`${spec.name}: "${survey.name}" rejected a simulated outcome`);
      recorded++;
    };
    for (const m of byTime) {
      const ts = event ? m.triggers.get(event) : m.ts + 5000;
      if (ts === undefined || ts < startedAt || ts >= (stoppedAt ?? at.now)) continue;
      if (reached.has(m.anonymousId)) continue;
      if (platforms && !platforms.includes(m.platform)) continue;
      if (minAppVersion && compareVersions(m.appVersion, minAppVersion) < 0) continue;
      if (sample < 100 && bucket(`${survey.id}:${m.userId ?? m.anonymousId}`) >= sample) continue;
      reached.add(m.anonymousId);
      if (surveyRand() >= seed.showRate) continue;
      const who = {
        surveyId: survey.id,
        sessionId: m.sessionId,
        platform: m.platform,
        appVersion: m.appVersion,
        anonymousId: m.anonymousId,
        ...(m.userId ? { userId: m.userId } : {}),
      };
      const id = () => `${survey.id}-${(++outcome).toString(36)}`;
      record({ ...who, id: id(), kind: "shown", ts: ts + 500 });
      const r = surveyRand();
      if (r < seed.completeRate) {
        const answers: Record<string, AnswerValue> = {};
        for (const [question, answer] of Object.entries(seed.answers)) {
          const value = answer();
          if (value !== undefined) answers[question] = value;
        }
        record({ ...who, id: id(), kind: "completed", ts: Math.round(ts + (15 + surveyRand() * 75) * 1000), answers });
      } else if (r < seed.completeRate + seed.dismissRate)
        record({ ...who, id: id(), kind: "dismissed", ts: Math.round(ts + (2 + surveyRand() * 10) * 1000) });
    }
  }
  return recorded;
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
