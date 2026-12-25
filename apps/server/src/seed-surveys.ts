import type { DB } from "./db.ts";
import { type AnswerValue, createSurveys, surveyResponseSchema, surveySchema } from "./surveys.ts";
import { bucket, compareVersions, DAY } from "./util.ts";
import type { AppSpec } from "./seed-apps.ts";
import { prefix, surveyRand } from "./seed-random.ts";

/** A session in the last 30 days where a survey could be shown, with when each event that can trigger one first happened. */
export interface SurveyMoment {
  ts: number;
  sessionId: string;
  userId?: string;
  anonymousId: string;
  platform: string;
  appVersion: string;
  triggers: Map<string, number>;
}

/**
 * Creates the app's demo surveys through the same code as the admin API, then records their outcomes as the SDKs
 * would send them. Returns how many outcomes it recorded.
 */
export function seedSurveys(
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
