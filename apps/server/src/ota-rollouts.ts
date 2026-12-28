// Gradual rollouts of OTA updates: who is offered an update, and the changes that a rollout can go through.
//
// The group of an installation comes from EAS-Client-ID, a random ID that expo-updates itself creates on the device and
// sends with every request, also without the Pulso SDK. It only lives in memory while a request is answered: it is never
// stored, logged or related to analytics.
import type { DB } from "./db.ts";
import { tx } from "./db.ts";
import type { OtaRolloutChange } from "./ota-schemas.ts";
import { OtaProblem } from "./ota-problem.ts";

/** `completed`, `cancelled` and `superseded` are final. An update without a rollout was offered to everyone at once. */
export type RolloutStatus = "active" | "paused" | "completed" | "cancelled" | "superseded";
export type RolloutRow = {
  status: RolloutStatus;
  percentage: number;
  revision: number;
  started_at: number;
  updated_at: number;
};

/** The updates that everyone may get: published at once, or with a completed rollout. `u` is the row of ota_updates. */
export const releasedSql = (u: string) =>
  `NOT EXISTS (SELECT 1 FROM ota_rollouts x WHERE x.app_id = ${u}.app_id AND x.update_id = ${u}.id AND x.status <> 'completed')`;

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/**
 * Whether an installation is in the first `percentage` of an update. The same one always gets the same answer, and a
 * larger percentage keeps everyone who was in. Each update draws its own groups, so the first ones are not always the
 * same people. Without a valid ID it waits until the rollout ends.
 */
export const isOffered = (updateId: string, clientId: string | undefined, percentage: number) => {
  if (percentage >= 100) return true;
  if (!clientId || !UUID.test(clientId)) return false;
  const digest = new Bun.CryptoHasher("sha256").update(`${updateId}:${clientId.toLowerCase()}`).digest();
  return (digest.readUIntBE(0, 6) / 2 ** 48) * 100 < percentage;
};

export const describeRollout = (row: RolloutRow) => ({
  status: row.status,
  /** Share of installations that are offered the update. Not how many have it. */
  percentage: row.percentage,
  /** Grows with every change. A change must name the one it was decided on. */
  revision: row.revision,
  startedAt: row.started_at,
  updatedAt: row.updated_at,
});

const isOpen = (status: RolloutStatus) => status === "active" || status === "paused";

export const createRollouts = (db: DB, now: () => number) => {
  const byUpdate = db.prepare(
    "SELECT status, percentage, revision, started_at, updated_at FROM ota_rollouts WHERE app_id = ? AND update_id = ?",
  );
  const openOf = db.prepare(
    `SELECT u.id FROM ota_rollouts r JOIN ota_updates u ON u.app_id = r.app_id AND u.id = r.update_id
     WHERE r.app_id = ? AND r.status IN ('active', 'paused') AND u.channel = ? AND u.platform = ? AND u.runtime_version = ?
       AND u.key_id = ?`,
  );
  const update = db.prepare(
    "UPDATE ota_rollouts SET status = ?, percentage = ?, revision = revision + 1, updated_at = ? WHERE app_id = ? AND update_id = ?",
  );
  const find = (appId: string, updateId: string) => (byUpdate.get(appId, updateId) as RolloutRow | undefined) ?? null;

  /** The open rollout of the builds that get updates with this key. There is never more than one. */
  const open = (appId: string, channel: string, platform: string, runtimeVersion: string, keyId: string) =>
    (openOf.get(appId, channel, platform, runtimeVersion, keyId) as { id: string } | undefined)?.id ?? null;

  const start = (appId: string, updateId: string, percentage: number) =>
    db
      .prepare(
        `INSERT INTO ota_rollouts (app_id, update_id, status, percentage, revision, started_at, updated_at)
         VALUES (?, ?, 'active', ?, 1, ?, ?)`,
      )
      .run(appId, updateId, percentage, now(), now());

  /** A newer update for everyone leaves the open rollout without effect. */
  const supersede = (appId: string, updateId: string) => {
    const row = find(appId, updateId);
    if (row) update.run("superseded", row.percentage, now(), appId, updateId);
  };

  /**
   * Applies a change that was decided on one revision, or says why not. Asking for what already is changes nothing, so
   * a request can be repeated. Call it inside a transaction.
   */
  const apply = (
    appId: string,
    updateId: string,
    input: OtaRolloutChange,
  ): OtaProblem | { changed: boolean; before: RolloutRow } => {
    const refuse = (status: OtaProblem["status"], error: string) => new OtaProblem({ status, error });
    const row = find(appId, updateId);
    if (!row) return refuse(409, `Update ${updateId} has no gradual rollout: everyone was offered it at once`);
    const percentage = input.percentage ?? row.percentage;
    const asked = input.status ?? row.status;
    const status = asked === "active" && percentage === 100 ? "completed" : asked;
    // A percentage on its own asks for that share to be offered the update, which only these two states do.
    const isServed = input.status !== undefined || row.status === "active" || row.status === "completed";
    if (isServed && status === row.status && percentage === row.percentage) return { changed: false, before: row };
    if (!isOpen(row.status)) return refuse(409, `The rollout is already ${row.status}, which is final`);
    if (input.revision !== row.revision)
      return refuse(
        409,
        `The rollout changed meanwhile: it is ${row.status} at ${row.percentage}%, revision ${row.revision}. Look at it again`,
      );
    if (percentage < row.percentage)
      return refuse(409, `The rollout is at ${row.percentage}% and can only grow. Pause or cancel it to stop it`);
    if (status === "paused" && input.percentage !== undefined)
      return refuse(409, "The rollout is paused. Resume it to change its percentage");
    update.run(status, percentage, now(), appId, updateId);
    return { changed: true, before: row };
  };
  const change = (...input: Parameters<typeof apply>) => tx(db, () => apply(...input));

  return { find, open, start, supersede, apply, change };
};
