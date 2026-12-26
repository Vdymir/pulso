import { nowMillis } from "./util.ts";
import type { DB } from "./db.ts";
import { sdkSchema } from "./protocol.ts";

const versions: Record<string, string> = Object.fromEntries(
  ["js", "swift", "kotlin", "flutter", "kmp"].map((id) => ["pulso-" + id, "0.10.0"]),
);
export function sdkHealth(db: DB) {
  const save = db.prepare(`INSERT INTO sdk_health
 (app_id,name,version,language,platform,compatibility,last_seen,accepted,rejected,batches,total_ms,dropped_props)
 VALUES(?,?,?,?,?,?,?,?,?,1,?,?)
 ON CONFLICT(app_id,name,version,platform) DO UPDATE SET
 last_seen=excluded.last_seen,accepted=accepted+excluded.accepted,rejected=rejected+excluded.rejected,
 dropped_props=dropped_props+excluded.dropped_props,batches=batches+1,total_ms=total_ms+excluded.total_ms,compatibility=excluded.compatibility`);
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
      const { name, version, language } = sdk.data ?? { name: status, version: "—", language: "—" };
      const platform = (events as Array<{ ctx?: { platform?: string } } | null>).find((e) => e?.ctx?.platform)?.ctx?.platform;
      save.run(
        app,
        name,
        version,
        language,
        typeof platform === "string" ? platform.slice(0, 80) : "—",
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
