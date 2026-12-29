import { DAY, nowMillis } from "./util.ts";
import type { DB } from "./db.ts";
import { sdkSchema } from "./protocol.ts";

/** SDKs, versions and platforms of one app. The rest are together under `OTHERS`. */
export const MAX_SDKS = 200;
export const OTHERS = "others";
const NONE = "—";
const QUIET_MS = 30 * DAY;

const versions: Record<string, string> = Object.fromEntries(
  ["js", "swift", "kotlin", "flutter", "kmp"].map((id) => ["pulso-" + id, "0.15.0"]),
);
export function sdkHealth(db: DB) {
  const save = db.prepare(`INSERT INTO sdk_health
 (app_id,name,version,language,platform,compatibility,last_seen,accepted,rejected,batches,total_ms,dropped_props)
 VALUES(?,?,?,?,?,?,?,?,?,1,?,?)
 ON CONFLICT(app_id,name,version,platform) DO UPDATE SET
 last_seen=excluded.last_seen,accepted=accepted+excluded.accepted,rejected=rejected+excluded.rejected,
 dropped_props=dropped_props+excluded.dropped_props,batches=batches+1,total_ms=total_ms+excluded.total_ms,compatibility=excluded.compatibility`);
  const known = db.prepare("SELECT 1 FROM sdk_health WHERE app_id = ? AND name = ? AND version = ? AND platform = ?");
  const count = db.prepare("SELECT COUNT(*) n FROM sdk_health WHERE app_id = ?");
  const quiet = db.prepare(
    "SELECT rowid id, * FROM sdk_health WHERE app_id = ? AND name != ? AND last_seen < ? ORDER BY last_seen LIMIT 1",
  );
  const remove = db.prepare("DELETE FROM sdk_health WHERE rowid = ?");
  /**
   * Whoever has the public key says which SDK it is, so an app has a limited number of them. A new one takes the place of one
   * that nobody has used for a month. Without one, it counts among the others. What a removed one had goes there too.
   */
  const fits = (app: string, name: string, version: string, platform: string) => {
    if (known.get(app, name, version, platform) || (count.get(app) as { n: number }).n < MAX_SDKS) return true;
    const old = quiet.get(app, OTHERS, nowMillis() - QUIET_MS) as Record<string, string | number> | undefined;
    if (!old) return false;
    remove.run(old.id!);
    const { language, compatibility, last_seen: seen, accepted, rejected, total_ms: ms, dropped_props: dropped } = old;
    save.run(app, OTHERS, NONE, language!, NONE, compatibility!, seen!, accepted!, rejected!, ms!, dropped!);
    return true;
  };
  return {
    record(
      app: string,
      body: unknown,
      events: unknown[],
      accepted: number,
      rejected: number,
      start: number,
      droppedProps: number,
    ) {
      const raw = (body as { sdk?: unknown })?.sdk;
      const sdk = sdkSchema.safeParse(raw);
      const status = sdk.success ? "v1" : raw === undefined ? "legacy" : "invalid";
      const { name, version, language } = sdk.data ?? { name: status, version: NONE, language: NONE };
      const platform = (events as Array<{ ctx?: { platform?: string } } | null>).find((e) => e?.ctx?.platform)?.ctx?.platform;
      const place = typeof platform === "string" ? platform.slice(0, 80) : NONE;
      const own = fits(app, name, version, place);
      save.run(
        app,
        ...(own ? ([name, version, language, place] as const) : ([OTHERS, NONE, NONE, NONE] as const)),
        status,
        nowMillis(),
        accepted,
        rejected,
        performance.now() - start,
        droppedProps,
      );
    },
    list(app: string) {
      return db
        .prepare("SELECT *,total_ms/batches latency FROM sdk_health WHERE app_id=? ORDER BY last_seen DESC LIMIT 100")
        .all(app)
        .map((row) => {
          const latest = versions[String(row.name)];
          return { ...row, latest, update: !!latest && latest.localeCompare(String(row.version), "en", { numeric: true }) > 0 };
        });
    },
  };
}
