// Writes src/demo.json, the simulated FitTrack data on the landing page. Run it again when the server's seed changes:
//   bun apps/website/demo.mjs
// The seed spreads its 60 days back from the current time, so a fixed clock gives the same figures on every run.
import { writeFileSync } from "node:fs";

const NOW = Date.UTC(2026, 11, 21, 22, 39, 9, 34);
Date.now = () => NOW;

const { createApp } = await import("../server/src/app.ts");
const { openDb } = await import("../server/src/db.ts");
const { seedDemo } = await import("../server/src/seed.ts");

const db = openDb(":memory:");
seedDemo(db);
const app = createApp(db, { adminToken: "demo", publicUrl: "https://example.invalid" });
const get = async (path) => {
  const response = await app.request("/api/apps" + path, { headers: { authorization: "Bearer demo" } });
  if (!response.ok) throw new Error(`${path}: ${response.status}`);
  return response.json();
};
const day = (ms) => new Date(ms).toISOString().slice(0, 10);

const base = "/" + (await get("")).find(({ name }) => name === "FitTrack").id;
const daily = (await get(base + "/overview?days=60")).daily.slice(-45);
const from = daily[0].day;
const health = await get(base + "/release-health?days=60");
const firstSeen = {};
for (const { version, firstSeen: ts } of health.platforms.flatMap(({ releases }) => releases))
  firstSeen[version] = Math.min(firstSeen[version] ?? ts, ts);

const issues = await get(base + "/issues?days=30");
const details = Object.fromEntries(
  await Promise.all(issues.map(async ({ id, type }) => [type, await get(`${base}/issues/${id}?days=30`)])),
);
const { latest } = details.RangeError;
const { kpis } = await get(base + "/revenue?days=30");
const { experiments } = await get(base + "/experiments/saved");
const { id } = experiments.find(({ key }) => key === "new-paywall");
const { arms } = await get(`${base}/experiments/saved/${id}/results`);
const [control, v2] = arms;

const demo = {
  from,
  users: daily.map((d) => d.users),
  crashed: daily.map((d) => d.crashed),
  // Net, as the chart says: refunds come as negative amounts.
  revenue: daily.map((d) => Math.round((d.revenue + d.refunds) * 100) / 100),
  releases: Object.entries(firstSeen)
    .map(([label, ts]) => ({ label, day: day(ts) }))
    .filter((release) => release.day > from)
    .sort((a, b) => a.day.localeCompare(b.day)),
  // Ranked by the active subscribers each one reached, as in Errors.
  issues: (await get(base + "/payer-alerts?days=30")).map(({ type, activeSubscribers, affectedUsers, events }) => {
    const issue = issues.find((other) => other.type === type);
    return {
      type,
      message: issue.message,
      fatal: issue.fatal > 0,
      subscribers: activeSubscribers,
      users: affectedUsers,
      events,
      firstRelease: issue.first_release,
      lastRelease: issue.last_release,
      lastDay: day(issue.last_seen),
      daily: details[type].daily.map((d) => d.events),
    };
  }),
  crash: {
    ts: latest.ts,
    frames: [...latest.stack.matchAll(/at (\S+) \((.+)\)/g)].map(([, fn, at]) => ({ fn, at })),
    steps: latest.breadcrumbs.map(({ ts, category, message }) => ({ ts: Math.round(ts), category, message })),
  },
  risk: { mrr: kpis.mrr, atRisk: kpis.atRiskMrr, billing: kpis.billingIssues, cancelled: kpis.cancelledButActive },
  experiment: {
    control: { users: control.users, rate: control.rate, revenue: control.arpu },
    v2: { users: v2.users, rate: v2.rate, revenue: v2.arpu },
    rate: { low: v2.vsControl.low, value: v2.vsControl.difference, high: v2.vsControl.high },
    revenue: { low: v2.vsControl.arpuLow, value: v2.vsControl.arpuDifference, high: v2.vsControl.arpuHigh },
  },
};

writeFileSync(new URL("src/demo.json", import.meta.url), JSON.stringify(demo) + "\n");
db.close();
