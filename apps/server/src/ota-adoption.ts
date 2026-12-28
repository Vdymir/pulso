// How many people were seen running each OTA update.
//
// Pulso counts no update requests: they carry no person, most of them come from builds that already have the update,
// and a download is not a launch. What it can measure is what the Pulso SDK reports from inside the app, with consent:
// each performance measurement carries the ID of the update that was running.
import type { DB } from "./db.ts";
import type { Range } from "./metrics-base.ts";
import type { Platform } from "./ota-schemas.ts";

export interface OtaAdoption {
  platforms: {
    platform: Platform;
    /** People with a measurement in the period, whatever they ran: also the embedded bundle or an unknown update. */
    users: number;
    /** By the update of their latest measurement, so nobody counts twice on a platform. */
    updates: { id: string; users: number; lastSeen: number }[];
  }[];
}

type AdoptionRow = { platform: Platform; id: string | null; users: number; last_seen: number };

export const otaAdoption = (db: DB, appId: string, { from, to }: Range): OtaAdoption => {
  const rows = db
    .prepare(
      // SQLite takes the other columns of a group with MAX from the row that has the maximum.
      `WITH latest AS (
         SELECT platform, LOWER(update_id) AS update_id, MAX(ts) AS ts FROM perf
         WHERE app_id = ?1 AND ts BETWEEN ?2 AND ?3 AND user_key IS NOT NULL AND platform IN ('ios', 'android')
         GROUP BY platform, user_key
       ), running AS (
         SELECT platform, update_id, COUNT(*) AS users, MAX(ts) AS last_seen FROM latest GROUP BY platform, update_id
       )
       SELECT r.platform, u.id, r.users, r.last_seen FROM running r
       LEFT JOIN ota_updates u ON u.app_id = ?1 AND LOWER(u.id) = r.update_id AND u.platform = r.platform
       ORDER BY r.platform DESC, r.users DESC, u.id`,
    )
    .all(appId, from, to) as AdoptionRow[];
  const platforms: OtaAdoption["platforms"] = [];
  for (const { platform, id, users, last_seen: lastSeen } of rows) {
    let entry = platforms.find((x) => x.platform === platform);
    if (!entry) platforms.push((entry = { platform, users: 0, updates: [] }));
    entry.users += users;
    if (id !== null) entry.updates.push({ id, users, lastSeen });
  }
  return { platforms };
};
