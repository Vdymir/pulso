// Outages of a provider, attacks, campaigns: what happened outside the app and may explain a difference between two
// releases. People write them down. Without any, nobody knows whether there was one.
import type { DB } from "./db.ts";
import type { ExternalIncidentInput } from "./release-recommendation-schemas.ts";
import { shortId } from "./util.ts";

export const MAX_INCIDENTS = 200;

type IncidentRow = {
  id: string;
  title: string;
  started_at: number;
  ended_at: number | null;
  platform: string | null;
  created_at: number;
  updated_at: number;
};
const incidentOf = (row: IncidentRow) => ({
  id: row.id,
  title: row.title,
  startedAt: row.started_at,
  endedAt: row.ended_at,
  platform: row.platform,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});
export type ExternalIncident = ReturnType<typeof incidentOf>;

export const createExternalIncidents = (db: DB, now: () => number) => {
  const rows = db.prepare("SELECT * FROM external_incidents WHERE app_id = ? ORDER BY started_at DESC, id");
  const row = db.prepare("SELECT * FROM external_incidents WHERE app_id = ? AND id = ?");
  const during = db.prepare(
    `SELECT * FROM external_incidents WHERE app_id = ?1 AND started_at <= ?3 AND (ended_at IS NULL OR ended_at >= ?2)
       AND (platform IS NULL OR platform = ?4) ORDER BY started_at DESC, id`,
  );
  const get = (appId: string, id: string) => {
    const found = row.get(appId, id) as IncidentRow | undefined;
    return found ? incidentOf(found) : null;
  };
  const list = (appId: string) => (rows.all(appId) as IncidentRow[]).map(incidentOf);

  const save = (appId: string, input: ExternalIncidentInput, id: string = shortId()) => {
    db.prepare(
      `INSERT INTO external_incidents (id, app_id, title, started_at, ended_at, platform, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET title = excluded.title, started_at = excluded.started_at,
         ended_at = excluded.ended_at, platform = excluded.platform, updated_at = excluded.updated_at`,
    ).run(id, appId, input.title, input.startedAt, input.endedAt, input.platform, now(), now());
    return get(appId, id) as ExternalIncident;
  };

  return {
    list,
    get,
    save,
    full: (appId: string) => list(appId).length >= MAX_INCIDENTS,
    remove: (appId: string, id: string) =>
      Number(db.prepare("DELETE FROM external_incidents WHERE app_id = ? AND id = ?").run(appId, id).changes) > 0,
    /** The ones known on a platform at some moment of a period. */
    during: (appId: string, platform: string, from: number, to: number) =>
      (during.all(appId, from, to, platform) as IncidentRow[]).map(incidentOf),
  };
};
