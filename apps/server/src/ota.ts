// Expo OTA updates: which apps use them, what they published and what each installed build should run.
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Effect and Web Crypto cannot read X.509 certificates.
import { X509Certificate } from "node:crypto";
import { Effect } from "effect";
import { type DB, parse, tx } from "./db.ts";
import { readCertificate, samePublicKey, signatureMatches, validityProblem } from "./ota-certificates.ts";
import { createOtaFiles, hashOf, parseAssetName } from "./ota-files.ts";
import { OtaProblem } from "./ota-problem.ts";
import { createRollouts, describeRollout, isOffered, releasedSql } from "./ota-rollouts.ts";
import {
  ASSET_TYPES,
  MAX_ASSET_BYTES,
  type OtaManifest,
  otaManifestSchema,
  type OtaPublish,
  type OtaRolloutChange,
  type Platform,
} from "./ota-schemas.ts";
import { issueOf } from "./routes/http.ts";

/** How far ahead of the server a publisher's clock may be. A later createdAt would block the updates after it. */
const CLOCK_SKEW_MS = 5 * 60_000;

const problemOf = (status: OtaProblem["status"], error: string) => new OtaProblem({ status, error });

/** The audience of an update. An app only ever receives updates published for exactly these three values. */
export interface Audience {
  channel: string;
  platform: Platform;
  runtimeVersion: string;
}

type UpdateRow = {
  row: number;
  app_id: string;
  id: string;
  channel: string;
  platform: Platform;
  runtime_version: string;
  created_at: number;
  published_at: number;
  key_id: string;
  signature: string;
  manifest: string;
  message: string | null;
  rollback_of: string | null;
  current: number;
};

export const createOta = (db: DB, options: { dir: string | undefined; publicUrl: string; now: () => number }) => {
  const { now } = options;
  const files = createOtaFiles(options.dir);
  /** updates.url of the app. It holds the app ID because builds in the stores keep it forever and public keys rotate. */
  const manifestUrl = (appId: string) => `${options.publicUrl.replace(/\/+$/, "")}/v1/updates/${appId}`;
  const assetBaseUrl = (appId: string) => `${manifestUrl(appId)}/assets/`;

  const settingsRow = db.prepare("SELECT enabled FROM ota_settings WHERE app_id = ?");
  const certificateRows = db.prepare("SELECT key_id, certificate FROM ota_certificates WHERE app_id = ? ORDER BY created_at");
  const certificateRow = db.prepare("SELECT certificate FROM ota_certificates WHERE app_id = ? AND key_id = ?");
  const publishedAsset = db.prepare("SELECT 1 FROM ota_assets WHERE app_id = ? AND hash = ? AND published = 1");
  const knownAsset = db.prepare("SELECT 1 FROM ota_assets WHERE app_id = ? AND hash = ?");
  const audienceSql = "app_id = ? AND channel = ? AND platform = ? AND runtime_version = ?";
  const newest = db.prepare(`SELECT MAX(created_at) AS created_at FROM ota_updates WHERE ${audienceSql}`);
  /** The newest update before a time that everyone, or part of the installations, may get. The key is optional. */
  const offeredBefore = db.prepare(
    `SELECT u.id, u.manifest, u.key_id, u.signature, u.created_at, r.percentage FROM ota_updates u
     LEFT JOIN ota_rollouts r ON r.app_id = u.app_id AND r.update_id = u.id
     WHERE u.app_id = ?1 AND u.channel = ?2 AND u.platform = ?3 AND u.runtime_version = ?4 AND (?5 IS NULL OR u.key_id = ?5)
       AND u.created_at < ?6 AND (r.status IS NULL OR r.status IN ('active', 'completed'))
     ORDER BY u.created_at DESC LIMIT 1`,
  );
  const sameAudience = (n: string) =>
    `${n}.app_id = u.app_id AND ${n}.channel = u.channel AND ${n}.platform = u.platform AND ${n}.runtime_version = u.runtime_version`;
  const columns = `u.rowid AS row, u.*, ${releasedSql("u")} AND NOT EXISTS (
    SELECT 1 FROM ota_updates n WHERE ${sameAudience("n")} AND n.created_at > u.created_at AND ${releasedSql("n")}) AS current`;
  const updateById = db.prepare(`SELECT ${columns} FROM ota_updates u WHERE u.app_id = ? AND u.id = ?`);

  const rollouts = createRollouts(db, now);

  const enabled = (appId: string) => (settingsRow.get(appId) as { enabled: number } | undefined)?.enabled === 1;

  const settings = (appId: string) => {
    const { assets, bytes } = db
      .prepare("SELECT COUNT(*) AS assets, COALESCE(SUM(size), 0) AS bytes FROM ota_assets WHERE app_id = ?")
      .get(appId) as { assets: number; bytes: number };
    return {
      enabled: enabled(appId),
      manifestUrl: manifestUrl(appId),
      assetBaseUrl: assetBaseUrl(appId),
      assetTypes: ASSET_TYPES,
      maxAssetBytes: MAX_ASSET_BYTES,
      /** Older servers ignore the rollout of a publication and offer it to everyone, so publishers look for this first. */
      rollouts: true,
      certificates: (certificateRows.all(appId) as { key_id: string; certificate: string }[]).map((row) => {
        const certificate = new X509Certificate(row.certificate);
        return {
          keyId: row.key_id,
          fingerprint: certificate.fingerprint256,
          expiresAt: Date.parse(certificate.validTo),
        };
      }),
      stored: { assets, bytes },
    };
  };

  /** Turns updates on or off and adds a certificate. Published updates are kept when they are off. */
  const configure = (appId: string, input: { enabled: boolean; certificate?: { keyId: string; pem: string } | undefined }) =>
    tx(db, (): OtaProblem | null => {
      if (input.certificate) {
        const { keyId, pem } = input.certificate;
        const certificate = readCertificate(pem, now());
        if (typeof certificate === "string") return problemOf(400, certificate);
        const previous = certificateRow.get(appId, keyId) as { certificate: string } | undefined;
        // Builds that embed the old certificate would ask for this key ID and reject everything signed with the new key.
        if (
          previous &&
          !samePublicKey(new X509Certificate(previous.certificate), certificate) &&
          db.prepare("SELECT 1 FROM ota_updates WHERE app_id = ? AND key_id = ? LIMIT 1").get(appId, keyId)
        )
          return problemOf(409, `Updates were already published with key ID ${keyId}. Use a new key ID for a new key`);
        db.prepare(
          `INSERT INTO ota_certificates (app_id, key_id, certificate, created_at) VALUES (?, ?, ?, ?)
           ON CONFLICT (app_id, key_id) DO UPDATE SET certificate = excluded.certificate`,
        ).run(appId, keyId, certificate.toString(), now());
      }
      if (input.enabled && certificateRows.all(appId).length === 0)
        return problemOf(400, "Add the app's code signing certificate to enable OTA updates");
      db.prepare(
        `INSERT INTO ota_settings (app_id, enabled, updated_at) VALUES (?, ?, ?)
         ON CONFLICT (app_id) DO UPDATE SET enabled = excluded.enabled, updated_at = excluded.updated_at`,
      ).run(appId, input.enabled ? 1 : 0, now());
      return null;
    });

  /** Stores an asset that no app can download until a published update uses it. */
  const saveAsset = Effect.fn("ota.save")(function* (appId: string, hash: string, bytes: Uint8Array) {
    if (bytes.byteLength === 0) return problemOf(400, "The asset is empty");
    if (hashOf(bytes) !== hash) return problemOf(400, "The body does not match the SHA-256 in the URL");
    yield* files.save(appId, hash, bytes);
    db.prepare("INSERT OR IGNORE INTO ota_assets (app_id, hash, size, created_at) VALUES (?, ?, ?, ?)").run(
      appId,
      hash,
      bytes.byteLength,
      now(),
    );
    return null;
  });

  /** Assets to upload before publishing: unknown to the app, or lost from the disk. */
  const missingAssets = Effect.fn("ota.missing")(function* (appId: string, hashes: readonly string[]) {
    const lost = new Set(yield* files.missing(appId, hashes));
    return [...new Set(hashes)].filter((hash) => lost.has(hash) || !knownAsset.get(appId, hash));
  });

  /** Checks one signed manifest on its own, before looking at what is already published. */
  const readManifest = (appId: string, { manifest: text, signature }: OtaPublish["updates"][number]) => {
    const parsed = otaManifestSchema.safeParse(parse(text));
    if (!parsed.success) return problemOf(400, `Invalid manifest: ${issueOf(parsed.error)}`);
    const manifest = parsed.data;
    const createdAt = Date.parse(manifest.createdAt);
    if (Number.isNaN(createdAt)) return problemOf(400, "Invalid manifest: createdAt is not a date");
    if (createdAt > now() + CLOCK_SKEW_MS)
      return problemOf(400, "createdAt is in the future. Check the clock of the machine that publishes");
    const row = certificateRow.get(appId, signature.keyId) as { certificate: string } | undefined;
    if (!row) return problemOf(400, `The app has no certificate with key ID ${signature.keyId}`);
    const certificate = new X509Certificate(row.certificate);
    const problem = validityProblem(certificate, now());
    if (problem) return problemOf(400, problem);
    if (!signatureMatches(certificate, text, signature.sig))
      return problemOf(400, `The signature does not match the certificate with key ID ${signature.keyId}`);
    const base = assetBaseUrl(appId);
    const keys = new Set<string>();
    for (const asset of [manifest.launchAsset, ...manifest.assets]) {
      const name = asset.url.startsWith(base) ? parseAssetName(asset.url.slice(base.length)) : null;
      if (name?.hash !== asset.hash) return problemOf(400, `Asset ${asset.key} must have a URL under ${base}`);
      if (name.contentType !== asset.contentType)
        return problemOf(400, `Asset ${asset.key} must have the content type ${name.contentType}`);
      if (keys.has(asset.key)) return problemOf(400, `Asset key ${asset.key} is repeated`);
      keys.add(asset.key);
    }
    if (manifest.launchAsset.contentType !== ASSET_TYPES.js) return problemOf(400, "launchAsset must be a .js asset");
    return { manifest, createdAt };
  };

  const insert = (appId: string, input: OtaPublish, checked: { manifest: OtaManifest; createdAt: number }[]) => {
    const add = db.prepare(
      `INSERT INTO ota_updates (app_id, id, channel, platform, runtime_version, created_at, published_at, key_id, signature,
         manifest, message, rollback_of) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    /** Open rollouts that these updates end. */
    const superseded: string[] = [];
    const publishAsset = db.prepare("UPDATE ota_assets SET published = 1 WHERE app_id = ? AND hash = ? AND published = 0");
    for (const [i, { manifest, createdAt }] of checked.entries()) {
      const { manifest: text, signature, rollbackOf } = input.updates[i]!;
      const { id, runtimeVersion, metadata } = manifest;
      const audience = [appId, metadata.channel, metadata.platform, runtimeVersion] as const;
      if (updateById.get(appId, id)) return problemOf(409, `Update ${id} is already published`);
      const last = (newest.get(...audience) as { created_at: number | null }).created_at;
      // Apps only move to a newer createdAt, so an older one would be published and never installed.
      if (last !== null && last >= createdAt)
        return problemOf(409, `A newer ${metadata.platform} update is already published. Publish again`);
      if (rollbackOf) {
        const source = updateById.get(appId, rollbackOf) as UpdateRow | undefined;
        if (!source) return problemOf(404, `Update ${rollbackOf} does not exist`);
        if (
          source.channel !== metadata.channel ||
          source.platform !== metadata.platform ||
          source.runtime_version !== runtimeVersion ||
          parse<OtaManifest>(source.manifest)?.launchAsset.hash !== manifest.launchAsset.hash
        )
          return problemOf(400, `Update ${rollbackOf} has another bundle, channel, platform or runtime version`);
      }
      const open = rollouts.open(...audience, signature.keyId);
      if (open && input.rollout)
        return problemOf(409, `${metadata.platform} already has an open rollout, ${open}. Finish or cancel it first`);
      if (open) {
        rollouts.supersede(appId, open);
        superseded.push(open);
      }
      add.run(
        appId,
        id,
        metadata.channel,
        metadata.platform,
        runtimeVersion,
        createdAt,
        now(),
        signature.keyId,
        signature.sig,
        text,
        input.message || null,
        rollbackOf ?? null,
      );
      if (input.rollout) rollouts.start(appId, id, input.rollout.percentage);
      for (const { hash } of [manifest.launchAsset, ...manifest.assets]) publishAsset.run(appId, hash);
    }
    return superseded;
  };

  /** A problem found halfway must undo the updates before it, and only a throw rolls the transaction back. */
  const insertAll = (...input: Parameters<typeof insert>) => {
    try {
      return tx(db, () => {
        const result = insert(...input);
        if (result instanceof OtaProblem) throw result;
        return result;
      });
    } catch (error) {
      if (error instanceof OtaProblem) return error;
      throw error;
    }
  };

  /** Makes every update of the request available at once, or none of them. */
  const publish = Effect.fn("ota.publish")(function* (appId: string, input: OtaPublish) {
    if (!enabled(appId)) return problemOf(409, "OTA updates are off for this app");
    if (input.rollout && input.updates.some((u) => u.rollbackOf))
      return problemOf(400, "A rollback is for everyone and cannot be gradual");
    const checked: { manifest: OtaManifest; createdAt: number }[] = [];
    for (const update of input.updates) {
      const result = readManifest(appId, update);
      if (result instanceof OtaProblem) return result;
      if (checked.some((c) => c.manifest.metadata.platform === result.manifest.metadata.platform))
        return problemOf(400, "Publish one update per platform");
      checked.push(result);
    }
    const hashes = checked.flatMap(({ manifest }) => [manifest.launchAsset, ...manifest.assets].map((a) => a.hash));
    const missing = yield* missingAssets(appId, hashes);
    if (missing.length > 0) return new OtaProblem({ status: 409, error: "Upload every asset before publishing", missing });
    const superseded = insertAll(appId, input, checked);
    if (superseded instanceof OtaProblem) return superseded;
    const updates = checked.map(({ manifest }) => summary(updateById.get(appId, manifest.id) as UpdateRow));
    return { updates, superseded };
  });

  const rolloutOf = (appId: string, id: string) => {
    const row = rollouts.find(appId, id);
    return row && describeRollout(row);
  };
  const summary = (u: UpdateRow) => ({
    id: u.id,
    channel: u.channel,
    platform: u.platform,
    runtimeVersion: u.runtime_version,
    createdAt: u.created_at,
    publishedAt: u.published_at,
    keyId: u.key_id,
    message: u.message,
    rollbackOf: u.rollback_of,
    /** Whether it is the newest update that everyone in its audience may get. */
    current: u.current === 1,
    /** Null when it was offered to everyone at once. */
    rollout: rolloutOf(u.app_id, u.id),
  });

  /** Published updates, newest first. */
  const list = (
    appId: string,
    filter: { [K in keyof Audience]?: Audience[K] | undefined } & { limit: number; before?: number | undefined },
  ) => {
    const { channel = null, platform = null, runtimeVersion = null, before = null, limit } = filter;
    const rows = db
      .prepare(
        `SELECT ${columns} FROM ota_updates u WHERE u.app_id = ?1 AND (?2 IS NULL OR u.channel = ?2)
         AND (?3 IS NULL OR u.platform = ?3) AND (?4 IS NULL OR u.runtime_version = ?4) AND (?5 IS NULL OR u.rowid < ?5)
         ORDER BY u.rowid DESC LIMIT ?6`,
      )
      .all(appId, channel, platform, runtimeVersion, before, limit + 1) as UpdateRow[];
    const page = rows.slice(0, limit);
    return { updates: page.map(summary), next: rows.length > limit ? page.at(-1)!.row : null };
  };

  /**
   * What installed builds receive now: the newest update for everyone of every audience, for each key it was signed with,
   * because a build only gets the ones its certificate verifies.
   */
  const active = (appId: string) =>
    (
      db
        .prepare(
          `SELECT ${columns} FROM ota_updates u WHERE u.app_id = ?1 AND ${releasedSql("u")} AND NOT EXISTS (
             SELECT 1 FROM ota_updates k WHERE ${sameAudience("k")} AND k.key_id = u.key_id AND k.created_at > u.created_at
               AND ${releasedSql("k")})
           ORDER BY u.rowid DESC`,
        )
        .all(appId) as UpdateRow[]
    ).map(summary);

  /**
   * Rollouts that are newer than what everyone receives: open ones, and the last cancelled one while part of the
   * installations may still run it.
   */
  const partial = (appId: string) =>
    (
      db
        .prepare(
          `SELECT ${columns} FROM ota_updates u JOIN ota_rollouts r ON r.app_id = u.app_id AND r.update_id = u.id
           WHERE u.app_id = ?1 AND r.status <> 'completed' AND NOT EXISTS (
             SELECT 1 FROM ota_updates k WHERE ${sameAudience("k")} AND k.key_id = u.key_id AND k.created_at > u.created_at)
           ORDER BY u.rowid DESC`,
        )
        .all(appId) as UpdateRow[]
    ).map(summary);

  /** Changes the rollout of a published update. It needs no new signature: the manifest stays the same. */
  const changeRollout = (appId: string, id: string, input: OtaRolloutChange) => {
    if (!updateById.get(appId, id)) return problemOf(404, `Update ${id} does not exist`);
    const result = rollouts.change(appId, id, input);
    if (result instanceof OtaProblem) return result;
    return { ...result, update: summary(updateById.get(appId, id) as UpdateRow) };
  };

  const get = (appId: string, id: string) => {
    const u = updateById.get(appId, id) as UpdateRow | undefined;
    return u ? { ...summary(u), manifest: u.manifest, signature: { keyId: u.key_id, sig: u.signature } } : null;
  };

  /**
   * The newest update for a build, skipping the rollouts that do not include it. With `keyId`, the newest that the
   * build's certificate can verify.
   */
  const resolve = (
    appId: string,
    { channel, platform, runtimeVersion }: Audience,
    keyId: string | undefined,
    clientId: string | undefined,
  ) => {
    type Row = Pick<UpdateRow, "id" | "manifest" | "key_id" | "signature" | "created_at"> & { percentage: number | null };
    for (let before = Number.MAX_SAFE_INTEGER; ;) {
      const row = offeredBefore.get(appId, channel, platform, runtimeVersion, keyId ?? null, before) as Row | undefined;
      if (!row) return null;
      if (row.percentage === null || isOffered(row.id, clientId, row.percentage))
        return { manifest: row.manifest, signature: { keyId: row.key_id, sig: row.signature } };
      before = row.created_at;
    }
  };

  const findAsset = Effect.fn("ota.asset")(function* (appId: string, name: string, acceptEncoding: string | undefined) {
    const asset = parseAssetName(name);
    if (!asset || !enabled(appId) || !publishedAsset.get(appId, asset.hash)) return null;
    const found = yield* files.find(appId, asset.hash, acceptEncoding);
    return found && { ...found, ...asset };
  });

  return {
    enabled,
    settings,
    configure,
    saveAsset,
    missingAssets,
    publish,
    list,
    active,
    partial,
    changeRollout,
    get,
    resolve,
    findAsset,
    removeFiles: files.removeApp,
  };
};
