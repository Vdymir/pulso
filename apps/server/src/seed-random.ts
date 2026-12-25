// Random draws and IDs of the demo data. Each kind of data has its own generator.

// Deterministic PRNG (mulberry32): the demo comes out the same on every run.
const generator = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
export let rand = generator(42);
/** Goes on with a new sequence, so that what was drawn until now does not decide the rest. */
export const restartRandom = (seed: number) => {
  rand = generator(seed);
};
export const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)] as T;
export const chance = (p: number) => rand() < p;
export const between = (a: number, b: number) => a + rand() * (b - a);
export const lognormal = (median: number, spread = 0.5) =>
  median * Math.exp(spread * Math.sqrt(-2 * Math.log(rand() || 1e-9)) * Math.cos(2 * Math.PI * rand()));
let n = 0;
/** Prefix of every generated ID, set per app so that seeding one app never reuses the IDs of another. */
export let prefix = "seed";
export const setPrefix = (value: string) => {
  prefix = value;
};
/** Random lowercase hex for trace (32) and span (16) identifiers. */
export const hex = (length: number) =>
  Array.from({ length }, () => Math.floor(rand() * 16).toString(16))
    .join("")
    .replace(/^0/, "1");
export const uid = () => `${prefix}-${(++n).toString(36)}-${Math.floor(rand() * 1e9).toString(36)}`;

// Campaigns draw from their own generator, so adding them leaves the rest of the demo unchanged.
let campaignRand = generator(7);
let campaignOpens = 0;
export const nextCampaignOpen = () => ++campaignOpens;
/**
 * The `campaign_open` event of a session, if it came from a campaign: most users of the day-35 spike came from a
 * paid social launch, and other users sometimes arrive from the newsletter, search ads or a partner blog.
 */
export function campaignOpen(firstDay: number, firstSession: boolean): Record<string, string> | undefined {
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
export let autoRand = generator(11);
export const surveyRand = generator(13);
/**
 * Starts new sequences for one user. The demo leaves out what falls after the current time, so with a single sequence
 * for everyone each hour of the day would draw different people.
 */
export const reseed = (app: number, user: number) => {
  const seed = Math.imul(app + 1, 0x9e3779b1) ^ Math.imul(user + 1, 0x85ebca6b);
  rand = generator(seed);
  campaignRand = generator(seed ^ 7);
  autoRand = generator(seed ^ 11);
};
export const autoChance = (p: number) => autoRand() < p;
export const surveyPick = <T>(xs: readonly T[]): T => xs[Math.floor(surveyRand() * xs.length)] as T;
/** Picks a value with the given weights, e.g. weighted([[5, 0.4], [4, 0.6]]). */
export const weighted = <T>(options: readonly (readonly [T, number])[]): T => {
  let r = surveyRand() * options.reduce((sum, [, w]) => sum + w, 0);
  for (const [value, w] of options) if ((r -= w) <= 0) return value;
  return options[0]![0];
};
