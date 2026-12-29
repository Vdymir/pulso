import type { DB } from "./db.ts";
import type { Row } from "./metrics.ts";
import { compareVersions } from "./util.ts";

/**
 * Release health: stability, adoption and buyer impact of each app version, per platform.
 *
 * Attribution: sessions and errors count toward the version and platform recorded on their own row,
 * which is the build that produced them, not the version the user runs today.
 *
 * Coverage: crash-free rates only use sessions. A fatal report without a session (native crashes
 * collected on the next launch are detached from it on purpose) or whose session never reached the
 * server cannot be placed in that denominator, so it is counted apart as an unlinked fatal report
 * instead of being folded into, or silently dropped from, the crash-free figures.
 */

/** Fewest sessions on both sides of a comparison before a release is judged. */
export const MIN_SESSIONS = 30;
/** Smallest crash-free drop, in rate points, that counts as a regression (0.5 percentage points). */
export const MIN_DROP = 0.005;
/** One-sided 95 % critical value of the two-proportion z-test. */
const Z_CRITICAL = 1.645;
const MAX_RELEASES = 12;
/** Platforms come from the apps, and anybody can invent one. The ones with the most sessions are shown. */
export const MAX_PLATFORMS = 20;
const UNKNOWN = "unknown";

type Range = { from: number; to: number };
type Verdict = "regressed" | "improved" | "stable" | "insufficient" | "baseline";

const round = (n: number, digits = 4) => Number(n.toFixed(digits));
const rate = (good: number, total: number) => (total > 0 ? round(good / total) : null);

/** One-sided z statistic for "rate b is below rate a"; positive when b is worse. */
const zDrop = (goodA: number, totalA: number, goodB: number, totalB: number) => {
  const pa = goodA / totalA,
    pb = goodB / totalB,
    pooled = (goodA + goodB) / (totalA + totalB);
  const se = Math.sqrt(pooled * (1 - pooled) * (1 / totalA + 1 / totalB));
  if (se === 0) return pa === pb ? 0 : Math.sign(pa - pb) * Infinity;
  return (pa - pb) / se;
};

export interface Release {
  version: string;
  firstSeen: number | null;
  lastSeen: number | null;
  sessions: number;
  users: number;
  crashedSessions: number;
  crashedUsers: number;
  crashFreeSessions: number | null;
  crashFreeUsers: number | null;
  adoption: number | null;
  latestUsers: number;
  errors: number;
  fatal: { linked: number; unlinked: number; unlinkedUsers: number };
  newIssues: number;
  buyers: { users: number; affected: number };
  comparison: { baseline: string | null; verdict: Verdict; sessionsDelta: number | null; usersDelta: number | null };
}

const judge = (release: Release, baseline: Release | undefined): Release["comparison"] => {
  if (!baseline) return { baseline: null, verdict: "baseline", sessionsDelta: null, usersDelta: null };
  const delta = (a: number | null, b: number | null) => (a === null || b === null ? null : round(b - a));
  const sessionsDelta = delta(baseline.crashFreeSessions, release.crashFreeSessions);
  const usersDelta = delta(baseline.crashFreeUsers, release.crashFreeUsers);
  const base = { baseline: baseline.version, sessionsDelta, usersDelta };
  if (release.sessions < MIN_SESSIONS || baseline.sessions < MIN_SESSIONS) return { ...base, verdict: "insufficient" };
  const z = zDrop(
    baseline.sessions - baseline.crashedSessions,
    baseline.sessions,
    release.sessions - release.crashedSessions,
    release.sessions,
  );
  const drop = -(sessionsDelta ?? 0);
  if (drop >= MIN_DROP && z >= Z_CRITICAL) return { ...base, verdict: "regressed" };
  if (-drop >= MIN_DROP && -z >= Z_CRITICAL) return { ...base, verdict: "improved" };
  return { ...base, verdict: "stable" };
};

export const createReleaseHealth = (db: DB) => {
  const all = (sql: string, ...params: (string | number)[]) => db.prepare(sql).all(...params) as Row[];
  const key = (platform: unknown, version: unknown) => `${String(platform)}\u0000${String(version)}`;

  return (appId: string, r: Range) => {
    const buyers = `SELECT user_key FROM revenue_events WHERE app_id = ? AND price_usd > 0
      AND COALESCE(environment, 'PRODUCTION') = 'PRODUCTION' AND user_key IS NOT NULL AND ts <= ?`;

    const sessions = all(
      `SELECT COALESCE(platform, '${UNKNOWN}') platform, COALESCE(app_version, '${UNKNOWN}') version,
              COUNT(*) sessions, COUNT(DISTINCT user_key) users, SUM(crashed) crashed,
              COUNT(DISTINCT CASE WHEN crashed = 1 THEN user_key END) crashed_users,
              MIN(started_at) first_seen, MAX(last_seen) last_seen,
              COUNT(DISTINCT CASE WHEN user_key IN (${buyers}) THEN user_key END) buyers
       FROM sessions WHERE app_id = ? AND started_at BETWEEN ? AND ? GROUP BY 1, 2`,
      appId,
      r.to,
      appId,
      r.from,
      r.to,
    );
    // Adoption: where each user's latest session in the period ran, so a platform adds up to 100 %.
    const latest = all(
      `SELECT platform, version, COUNT(*) users FROM (
         SELECT COALESCE(platform, '${UNKNOWN}') platform, COALESCE(app_version, '${UNKNOWN}') version,
                ROW_NUMBER() OVER (PARTITION BY user_key, COALESCE(platform, '${UNKNOWN}') ORDER BY last_seen DESC, id) rank
         FROM sessions WHERE app_id = ? AND started_at BETWEEN ? AND ? AND user_key IS NOT NULL
       ) WHERE rank = 1 GROUP BY 1, 2`,
      appId,
      r.from,
      r.to,
    );
    const errors = all(
      `SELECT COALESCE(e.platform, '${UNKNOWN}') platform, COALESCE(e.app_version, '${UNKNOWN}') version, COUNT(*) errors,
              SUM(CASE WHEN e.fatal = 1 AND s.id IS NOT NULL THEN 1 ELSE 0 END) linked,
              SUM(CASE WHEN e.fatal = 1 AND s.id IS NULL THEN 1 ELSE 0 END) unlinked,
              COUNT(DISTINCT CASE WHEN e.fatal = 1 AND s.id IS NULL THEN e.user_key END) unlinked_users
       FROM errors e LEFT JOIN sessions s ON s.app_id = e.app_id AND s.id = e.session_id
       WHERE e.app_id = ? AND e.ts BETWEEN ? AND ? GROUP BY 1, 2`,
      appId,
      r.from,
      r.to,
    );
    // An issue is new in a release when its first occurrence came from that version, within the period.
    const newIssues = all(
      `SELECT COALESCE(e.platform, '${UNKNOWN}') platform, i.first_release version, COUNT(DISTINCT i.id) n
       FROM issues i JOIN errors e ON e.issue_id = i.id AND e.app_version = i.first_release
       WHERE i.app_id = ? AND i.first_seen BETWEEN ? AND ? GROUP BY 1, 2`,
      appId,
      r.from,
      r.to,
    );
    // Buyers hurt by a release: a crashed session or a fatal report, linked or not, on that version.
    const affected = all(
      `SELECT platform, version, user_key FROM (
         SELECT COALESCE(platform, '${UNKNOWN}') platform, COALESCE(app_version, '${UNKNOWN}') version, user_key
         FROM sessions WHERE app_id = ? AND crashed = 1 AND started_at BETWEEN ? AND ?
         UNION
         SELECT COALESCE(platform, '${UNKNOWN}'), COALESCE(app_version, '${UNKNOWN}'), user_key
         FROM errors WHERE app_id = ? AND fatal = 1 AND ts BETWEEN ? AND ?
       ) WHERE user_key IN (${buyers})`,
      appId,
      r.from,
      r.to,
      appId,
      r.from,
      r.to,
      appId,
      r.to,
    );

    const index = <T>(rows: Row[], pick: (row: Row) => T) => new Map(rows.map((x) => [key(x.platform, x.version), pick(x)]));
    const latestBy = index(latest, (x) => Number(x.users));
    const errorsBy = index(errors, (x) => x);
    const newBy = index(newIssues, (x) => Number(x.n));
    const affectedBy = new Map<string, Set<string>>();
    for (const x of affected) {
      const k = key(x.platform, x.version);
      affectedBy.set(k, (affectedBy.get(k) ?? new Set()).add(String(x.user_key)));
    }

    const platforms = new Map<string, Release[]>();
    const seen = new Set<string>();
    const addRelease = (platform: string, version: string, s: Row | undefined) => {
      const k = key(platform, version);
      if (seen.has(k)) return;
      seen.add(k);
      const e = errorsBy.get(k);
      const count = (n: unknown) => Number(n ?? 0);
      const sessionsN = count(s?.sessions),
        usersN = count(s?.users),
        crashed = count(s?.crashed),
        crashedUsers = count(s?.crashed_users);
      const release: Release = {
        version,
        firstSeen: s?.first_seen ?? null,
        lastSeen: s?.last_seen ?? null,
        sessions: sessionsN,
        users: usersN,
        crashedSessions: crashed,
        crashedUsers,
        crashFreeSessions: rate(sessionsN - crashed, sessionsN),
        crashFreeUsers: rate(usersN - crashedUsers, usersN),
        adoption: null,
        latestUsers: latestBy.get(k) ?? 0,
        errors: count(e?.errors),
        fatal: { linked: count(e?.linked), unlinked: count(e?.unlinked), unlinkedUsers: count(e?.unlinked_users) },
        newIssues: newBy.get(k) ?? 0,
        buyers: { users: count(s?.buyers), affected: affectedBy.get(k)?.size ?? 0 },
        comparison: { baseline: null, verdict: "baseline", sessionsDelta: null, usersDelta: null },
      };
      const others = platforms.get(platform);
      if (others) others.push(release);
      else platforms.set(platform, [release]);
    };
    for (const s of sessions) addRelease(String(s.platform), String(s.version), s);
    // A version may only show up through detached crash reports; keep it so those reports stay visible.
    for (const e of errors) addRelease(String(e.platform), String(e.version), undefined);

    const byVersion = (a: Release, b: Release) =>
      a.version === UNKNOWN ? 1 : b.version === UNKNOWN ? -1 : compareVersions(b.version, a.version);

    const result = [...platforms.entries()]
      .map(([platform, releases]) => {
        const latestTotal = releases.reduce((sum, x) => sum + x.latestUsers, 0);
        const ordered = releases.sort(byVersion);
        // Compare each version with the closest older one that has enough sessions to be a baseline.
        for (const [i, release] of ordered.entries()) {
          release.adoption = rate(release.latestUsers, latestTotal);
          if (release.version === UNKNOWN) {
            release.comparison = { baseline: null, verdict: "insufficient", sessionsDelta: null, usersDelta: null };
            continue;
          }
          const older = ordered.slice(i + 1).filter((x) => x.version !== UNKNOWN);
          release.comparison = judge(release, older.find((x) => x.sessions >= MIN_SESSIONS) ?? older[0]);
        }
        const total = (pick: (x: Release) => number) => releases.reduce((sum, x) => sum + pick(x), 0);
        return {
          platform,
          sessions: total((x) => x.sessions),
          users: latestTotal,
          unlinkedFatal: total((x) => x.fatal.unlinked),
          regressions: releases.filter((x) => x.comparison.verdict === "regressed").length,
          releases: ordered.slice(0, MAX_RELEASES),
        };
      })
      .sort((a, b) => b.sessions - a.sessions);

    const everything = [...platforms.values()].flat();
    const sum = (pick: (x: Release) => number) => everything.reduce((s, x) => s + pick(x), 0);
    const totalSessions = sum((x) => x.sessions);
    const versioned = everything.filter((x) => x.version !== UNKNOWN).reduce((s, x) => s + x.sessions, 0);
    const linked = sum((x) => x.fatal.linked),
      unlinked = sum((x) => x.fatal.unlinked);
    return {
      thresholds: { minSessions: MIN_SESSIONS, minDrop: MIN_DROP },
      coverage: {
        sessions: totalSessions,
        versionedSessions: versioned,
        versionCoverage: rate(versioned, totalSessions),
        fatalReports: linked + unlinked,
        linkedFatal: linked,
        unlinkedFatal: unlinked,
        unlinkedFatalUsers: Number(
          (
            db
              .prepare(
                `SELECT COUNT(DISTINCT e.user_key) n FROM errors e LEFT JOIN sessions s ON s.app_id = e.app_id AND s.id = e.session_id
                 WHERE e.app_id = ? AND e.fatal = 1 AND s.id IS NULL AND e.ts BETWEEN ? AND ?`,
              )
              .get(appId, r.from, r.to) as Row | undefined
          )?.n ?? 0,
        ),
        fatalLinkage: rate(linked, linked + unlinked),
      },
      buyers: {
        affected: new Set(affected.map((x) => String(x.user_key))).size,
      },
      platforms: result.slice(0, MAX_PLATFORMS),
      ...(result.length > MAX_PLATFORMS ? { omittedPlatforms: result.length - MAX_PLATFORMS } : {}),
    };
  };
};

export type ReleaseHealth = ReturnType<ReturnType<typeof createReleaseHealth>>;
