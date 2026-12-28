// The updates that a new one is measured against, and whether going back to one of them would work.
//
// "Stable" is what everyone in the same channel, platform, runtime version and key was offered before. An update for
// another runtime version would not run on the installed builds, and one with another key would be refused by them.
import { Effect } from "effect";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Effect and Web Crypto cannot read X.509 certificates.
import { X509Certificate } from "node:crypto";
import { type DB, parse } from "./db.ts";
import { validityProblem } from "./ota-certificates.ts";
import { createOtaFiles } from "./ota-files.ts";
import { releasedSql, type RolloutRow } from "./ota-rollouts.ts";
import type { OtaManifest, Platform } from "./ota-schemas.ts";

/** Most updates reviewed at once, the newest ones. */
export const MAX_REVIEWED = 10;

export type PublishedUpdate = {
  id: string;
  channel: string;
  platform: Platform;
  runtime_version: string;
  key_id: string;
  created_at: number;
  published_at: number;
  message: string | null;
  manifest: string;
  /** NULL when it was offered to everyone at once. */
  status: RolloutRow["status"] | null;
  percentage: number | null;
  revision: number | null;
};

/** What must hold for a rollback to work, each one checked. */
export type DestinationCheck =
  | "earlier_update" // There is one, for the same channel, platform, runtime version and key, that everyone was offered.
  | "compared" // It is the baseline, so there is evidence of how it does.
  | "other_content" // It has another bundle.
  | "newest" // Nothing was published after the update to leave.
  | "files" // Every file of it is on this server.
  | "certificate" // The certificate of its key can still sign.
  | "updates_on"; // The app serves updates.
export interface Destination {
  updateId: string | null;
  /** Every check holds. */
  verified: boolean;
  checks: { check: DestinationCheck; ok: boolean }[];
}

export const createStableUpdates = (db: DB, { dir, now }: { dir: string | undefined; now: () => number }) => {
  const files = createOtaFiles(dir);
  const columns = `u.id, u.channel, u.platform, u.runtime_version, u.key_id, u.created_at, u.published_at, u.message,
    u.manifest, r.status, r.percentage, r.revision`;
  const from = "FROM ota_updates u LEFT JOIN ota_rollouts r ON r.app_id = u.app_id AND r.update_id = u.id";
  const sameBuilds =
    "n.app_id = u.app_id AND n.channel = u.channel AND n.platform = u.platform AND n.runtime_version = u.runtime_version AND n.key_id = u.key_id";
  const byId = db.prepare(`SELECT ${columns} ${from} WHERE u.app_id = ? AND u.id = LOWER(?)`);
  // A rollback repeats an update that is already known, against one that somebody decided to leave.
  const underReview = db.prepare(
    `SELECT ${columns} ${from} WHERE u.app_id = ? AND u.rollback_of IS NULL
       AND (u.published_at > ? OR r.status IN ('active', 'paused'))
       AND NOT EXISTS (SELECT 1 FROM ota_updates n WHERE ${sameBuilds} AND n.created_at > u.created_at)
     ORDER BY u.rowid DESC LIMIT ${MAX_REVIEWED}`,
  );
  const earlier = db.prepare(
    `SELECT ${columns} ${from} WHERE u.app_id = ? AND u.channel = ? AND u.platform = ? AND u.runtime_version = ?
       AND u.key_id = ? AND u.created_at < ? AND ${releasedSql("u")} ORDER BY u.created_at DESC LIMIT 1`,
  );
  const newer = db.prepare(
    `SELECT 1 FROM ota_updates WHERE app_id = ? AND channel = ? AND platform = ? AND runtime_version = ? AND key_id = ?
       AND created_at > ? LIMIT 1`,
  );
  const knownAsset = db.prepare("SELECT 1 FROM ota_assets WHERE app_id = ? AND hash = ? AND published = 1");
  const certificate = db.prepare("SELECT certificate FROM ota_certificates WHERE app_id = ? AND key_id = ?");
  const settings = db.prepare("SELECT enabled FROM ota_settings WHERE app_id = ?");

  const get = (appId: string, id: string) => (byId.get(appId, id) as PublishedUpdate | undefined) ?? null;
  /** The newest update of each audience, while its rollout is open or it was published after `since`. */
  const recent = (appId: string, since: number) => underReview.all(appId, since) as PublishedUpdate[];
  const audience = (appId: string, u: PublishedUpdate) =>
    [appId, u.channel, u.platform, u.runtime_version, u.key_id, u.created_at] as const;
  /** What everyone had before this update, or null when it was the bundle of the native build. */
  const before = (appId: string, update: PublishedUpdate) =>
    (earlier.get(...audience(appId, update)) as PublishedUpdate | undefined) ?? null;

  /** Checks the update to go back to from another one. Nothing here is guessed: what cannot be checked does not hold. */
  const destination = Effect.fn("ota.destination")(function* (appId: string, update: PublishedUpdate, baseline: string | null) {
    const target = before(appId, update);
    const checks: Destination["checks"] = [{ check: "earlier_update", ok: target !== null }];
    if (!target) return { updateId: null, verified: false, checks } satisfies Destination;
    const contentOf = (u: PublishedUpdate) => parse<OtaManifest>(u.manifest);
    const content = contentOf(target);
    const hashes = content ? [content.launchAsset, ...content.assets].map((asset) => asset.hash) : [];
    const known = hashes.length > 0 && hashes.every((hash) => knownAsset.get(appId, hash));
    const lost = known && dir ? yield* files.missing(appId, hashes) : hashes;
    const signer = certificate.get(appId, target.key_id) as { certificate: string } | undefined;
    checks.push(
      { check: "compared", ok: baseline?.toLowerCase() === target.id },
      { check: "other_content", ok: !!content && content.launchAsset.hash !== contentOf(update)?.launchAsset.hash },
      { check: "newest", ok: !newer.get(...audience(appId, update)) },
      { check: "files", ok: known && lost.length === 0 },
      { check: "certificate", ok: !!signer && validityProblem(new X509Certificate(signer.certificate), now()) === null },
      { check: "updates_on", ok: (settings.get(appId) as { enabled: number } | undefined)?.enabled === 1 },
    );
    return { updateId: target.id, verified: checks.every((x) => x.ok), checks } satisfies Destination;
  });

  return { get, recent, before, destination };
};
export type StableUpdates = ReturnType<typeof createStableUpdates>;
