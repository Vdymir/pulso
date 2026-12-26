// The demo apps: their users, screens, errors, products and surveys.

import type { AnswerValue, SurveyStatus } from "./surveys.ts";
import { between, rand, surveyPick, surveyRand, weighted } from "./seed-random.ts";

/** A version and the day (0-59) it ships. `startMs` is what it adds to the app start. */
export interface AppVersion {
  v: string;
  build: string;
  day: number;
  startMs?: number;
  /** Over-the-air updates of this version, oldest first. The first one is the bundle it ships with. */
  updates?: { id: string; day: number; startMs?: number }[];
}

export interface AppSpec {
  name: string;
  users: number;
  platforms: { name: string; weight: number }[];
  versions: AppVersion[];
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

export const APPS: AppSpec[] = [
  {
    name: "FitTrack",
    users: 900,
    platforms: [
      { name: "ios", weight: 0.62 },
      { name: "android", weight: 0.38 },
    ],
    versions: [
      { v: "3.1.0", build: "310", day: 0 },
      {
        v: "3.2.0",
        build: "320",
        day: 24,
        startMs: 500,
        updates: [
          { id: "0b6f1c52-6d0e-4c55-9a53-3f1f5c7a2e10", day: 24, startMs: 500 },
          { id: "7d2a94e8-1f3b-4b67-8c0d-52e6b1a9f431", day: 33, startMs: 150 },
        ],
      },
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
      // Regression in 3.2.0, fixed in 3.2.1.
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
