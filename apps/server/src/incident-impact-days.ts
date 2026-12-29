// Which of the days before an outage are fair to compare with, and what else happened around it.
import type { DB } from "./db.ts";
import { IMPACT_LIMITS as LIMITS, type IncidentImpact } from "./incident-impact-schemas.ts";
import { readSessions, type Scope, type Session, versionsOf } from "./incident-impact-read.ts";
import { candidateDays, shift, type Span } from "./incident-impact-windows.ts";

type Day = IncidentImpact["days"][number];
/** Two days are alike when people ran the same versions at least by this much. */
const ALIKE = 0.5;
const HOUR = 3_600_000;

const overlaps = (a: Span, b: Span) => a.from < b.to && b.from < a.to;
const sharesOf = (sessions: readonly Session[]) => {
  const versions = versionsOf(sessions);
  const total = [...versions.values()].reduce((sum, x) => sum + x.size, 0);
  return new Map([...versions].map(([key, x]) => [key, x.size / total]));
};
/** How much of two mixes of versions is the same, from 0 to 1. */
const likeness = (a: Map<string, number>, b: Map<string, number>) =>
  [...a].reduce((sum, [key, share]) => sum + Math.min(share, b.get(key) ?? 0), 0);

export const createImpactDays = (db: DB) => {
  const q = {
    incidents: db.prepare(
      `SELECT id, service_id, service, monitor, started_at a, ended_at b FROM service_incidents
       WHERE app_id = ? AND environment = ? AND started_at < ? AND (ended_at IS NULL OR ended_at > ?) ORDER BY started_at DESC`,
    ),
    maintenance: db.prepare(
      `SELECT w.starts_at a, w.ends_at b FROM maintenance_windows w LEFT JOIN monitors m ON m.id = w.monitor_id
       JOIN services s ON s.id = COALESCE(w.service_id, m.service_id)
       WHERE w.app_id = ? AND s.environment = ? AND w.starts_at < ? AND w.ends_at > ?`,
    ),
    external: db.prepare(
      `SELECT id, title, started_at a, ended_at b FROM external_incidents
       WHERE app_id = ? AND started_at < ? AND (ended_at IS NULL OR ended_at >= ?) ORDER BY started_at DESC, id`,
    ),
    deployments: db.prepare(
      `SELECT id, created_at at FROM deployments WHERE app_id = ? AND environment = ? AND created_at BETWEEN ? AND ?
       ORDER BY created_at DESC LIMIT ${LIMITS.related}`,
    ),
    updates: db.prepare(
      `SELECT id, platform, published_at at FROM ota_updates WHERE app_id = ? AND published_at BETWEEN ? AND ?
       ORDER BY published_at DESC LIMIT ${LIMITS.related}`,
    ),
  };
  type Found = { id: string; service_id: string | null; service: string; monitor: string; a: number; b: number | null };
  const spanOf = (x: { a: number; b: number | null }): Span => ({ from: x.a, to: x.b ?? Infinity });

  /** Chooses the days by their versions, their incidents and whether there is data. Never by what went wrong on them. */
  const choose = (scope: Scope, environment: string, extent: Span, lookback?: number) => {
    const { appId } = scope;
    const oldest = extent.from - LIMITS.candidateDays * 24 * HOUR;
    const known = {
      incident: q.incidents.all(appId, environment, extent.to, oldest),
      maintenance: q.maintenance.all(appId, environment, extent.to, oldest),
      external_incident: q.external.all(appId, extent.to, oldest),
    };
    const sessions = new Map<number, Session[]>([[0, readSessions(scope, extent, lookback)]]);
    const now = sharesOf(sessions.get(0)!);
    const reasons = new Map<number, Day["reason"]>();
    const used: number[] = [];
    for (const day of candidateDays()) {
      if (used.length === LIMITS.maxDays) {
        reasons.set(day, "not_needed");
        continue;
      }
      const span = shift(extent, day);
      const busy = (Object.keys(known) as (keyof typeof known)[]).find((key) =>
        (known[key] as { a: number; b: number | null }[]).some((x) => overlaps(spanOf(x), span)),
      );
      if (busy) {
        reasons.set(day, busy);
        continue;
      }
      const own = readSessions(scope, span, lookback);
      if (own.length === 0) {
        reasons.set(day, "no_data");
        continue;
      }
      sessions.set(day, own);
      if (now.size > 0 && likeness(now, sharesOf(own)) < ALIKE) reasons.set(day, "other_release");
      else used.push(day);
    }
    // Better with other versions, and saying it, than with too few days.
    const others = [...reasons].filter(([, reason]) => reason === "other_release").map(([day]) => day);
    const mixed = used.length < LIMITS.minDays && others.length > 0;
    if (mixed)
      for (const day of others.slice(0, LIMITS.maxDays - used.length)) {
        reasons.delete(day);
        used.push(day);
      }
    for (const day of sessions.keys()) if (day > 0 && !used.includes(day)) sessions.delete(day);
    used.sort((a, b) => a - b);
    const list = Array.from({ length: LIMITS.candidateDays }, (_, i) => i + 1).map((day): Day => ({
      ...shift(extent, day),
      used: used.includes(day),
      reason: reasons.get(day) ?? null,
    }));
    return { used, sessions, list, mixed };
  };

  /** Versions that people ran in the outage and hardly any of them before. */
  const newVersions = (sessions: ReadonlyMap<number, readonly Session[]>): IncidentImpact["releases"] => {
    const here = sharesOf(sessions.get(0) ?? []);
    const before = sharesOf([...sessions].flatMap(([day, own]) => (day > 0 ? own : [])));
    if (before.size === 0) return [];
    return [...here]
      .filter(([key, share]) => share >= 0.1 && (before.get(key) ?? 0) < 0.01)
      .slice(0, LIMITS.related)
      .map(([key]) => {
        const [platform, name] = JSON.parse(key) as [string, string];
        return { kind: "version", name, platform, at: null };
      });
  };

  /** What else happened from two hours before the outage until its end. */
  const around = (
    appId: string,
    environment: string,
    { from, to }: Span,
    own: { id: string; serviceId: string | null },
    sessions: ReadonlyMap<number, readonly Session[]>,
  ) => {
    const since = from - 2 * HOUR;
    const deployments = (q.deployments.all(appId, environment, since, to) as { id: string; at: number }[]).map(({ id, at }) => ({
      kind: "deployment" as const,
      name: id,
      platform: null,
      at,
    }));
    const updates = (q.updates.all(appId, since, to) as { id: string; platform: string; at: number }[]).map(
      ({ id, platform, at }) => ({ kind: "update" as const, name: id, platform, at }),
    );
    return {
      releases: [...deployments, ...updates, ...newVersions(sessions)],
      externalIncidents: (q.external.all(appId, to, since) as { id: string; title: string }[])
        .slice(0, LIMITS.related)
        .map(({ id, title }) => ({ id, title })),
      otherIncidents: (q.incidents.all(appId, environment, to, from) as Found[])
        .filter((x) => x.id !== own.id && (x.service_id === null || x.service_id !== own.serviceId))
        .slice(0, LIMITS.related)
        .map((x) => ({ id: x.id, service: x.service, monitor: x.monitor, startedAt: x.a, endedAt: x.b })),
    };
  };

  return { choose, around };
};
