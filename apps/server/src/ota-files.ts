// OTA assets on disk. A file is named after its SHA-256 inside its app's directory and never changes.
import { Effect } from "effect";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Bun has no API to sync, rename or remove files.
import { mkdir, open, rename, rm } from "node:fs/promises";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- plain path helpers for the same code.
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { brotliCompress, constants, gzip } from "node:zlib";
import { ASSET_TYPES } from "./ota-schemas.ts";
import { shortId } from "./util.ts";

const brotli = promisify(brotliCompress);
const gzipped = promisify(gzip);

/** Encodings kept next to the original, best first. */
const ENCODINGS = [
  {
    name: "br",
    extension: ".br",
    compress: (bytes: Uint8Array) => brotli(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: 9 } }),
  },
  { name: "gzip", extension: ".gz", compress: (bytes: Uint8Array) => gzipped(bytes, { level: 9 }) },
];
/** A compressed copy is only worth keeping when it is clearly smaller. */
const WORTH_IT = 0.9;
/** Most files of an update are images and other compressed media, so a sample decides whether to try. */
const SAMPLE_BYTES = 64_000;

/** Where the files go unless PULSO_OTA_DIR says otherwise: next to the database, so they share its volume. */
export const defaultOtaDir = (dbPath: string) => join(dirname(dbPath), "ota");
export const otaDirectory = (env: Record<string, string | undefined>, dbPath: string) =>
  env.PULSO_OTA_DIR?.trim() || defaultOtaDir(dbPath);

/** Hexadecimal, because some file systems ignore the case that base64url depends on. */
export const assetPath = (root: string, appId: string, hash: string) => {
  const hex = Buffer.from(hash, "base64url").toString("hex");
  return join(root, appId, hex.slice(0, 2), hex);
};

export const hashOf = (bytes: Uint8Array) => Bun.CryptoHasher.hash("sha256", bytes, "base64url");

/** Splits the last segment of an asset URL, `<hash>.<extension>`. Returns null for anything else. */
export const parseAssetName = (name: string) => {
  const match = /^([A-Za-z0-9_-]{43})\.([a-z0-9]{1,8})$/.exec(name);
  if (!match || !Object.hasOwn(ASSET_TYPES, match[2]!)) return null;
  return { hash: match[1]!, contentType: ASSET_TYPES[match[2]!]! };
};

const accepts = (header: string | undefined, encoding: string) =>
  (header ?? "").split(",").some((part) => {
    const [name, ...params] = part.split(";").map((x) => x.trim().toLowerCase());
    return name === encoding && !params.some((x) => /^q=0(?:\.0*)?$/.test(x));
  });

export const createOtaFiles = (root: string | undefined) => {
  const pathOf = (appId: string, hash: string) => {
    if (!root) throw new Error("OTA updates need Config.otaDir");
    return assetPath(root, appId, hash);
  };

  /** Writes to a temporary name, syncs and renames, so a crash never leaves a partial file under a hash. */
  const write = async (path: string, bytes: Uint8Array) => {
    const partial = `${path}.${shortId()}.partial`;
    try {
      const file = await open(partial, "wx", 0o600);
      try {
        await file.writeFile(bytes);
        await file.sync();
      } finally {
        await file.close();
      }
      await rename(partial, path);
    } finally {
      await rm(partial, { force: true });
    }
  };

  const exists = (appId: string, hash: string) => Bun.file(pathOf(appId, hash)).exists();

  /** Stores the bytes under their hash. The original is written last, so its existence means all is in place. */
  const save = Effect.fn("ota.saveAsset")(function* (appId: string, hash: string, bytes: Uint8Array) {
    yield* Effect.promise(async () => {
      if (await exists(appId, hash)) return;
      const path = pathOf(appId, hash);
      await mkdir(join(path, ".."), { recursive: true, mode: 0o700 });
      const sample = bytes.subarray(0, SAMPLE_BYTES);
      if ((await gzipped(sample)).byteLength < sample.byteLength * WORTH_IT)
        for (const { extension, compress } of ENCODINGS) {
          const small = await compress(bytes);
          if (small.byteLength < bytes.byteLength * WORTH_IT) await write(path + extension, small);
        }
      await write(path, bytes);
    });
  });

  /** The hashes whose file is not on disk, each once. */
  const missing = Effect.fn("ota.missingAssets")(function* (appId: string, hashes: readonly string[]) {
    const unique = [...new Set(hashes)];
    const found = yield* Effect.forEach(unique, (hash) => Effect.promise(() => exists(appId, hash)), { concurrency: 32 });
    return unique.filter((_, i) => !found[i]);
  });

  /** The smallest copy the client can read, or null when the asset is not on disk. */
  const find = Effect.fn("ota.findAsset")(function* (appId: string, hash: string, acceptEncoding: string | undefined) {
    return yield* Effect.promise(async () => {
      const path = pathOf(appId, hash);
      for (const { name, extension } of ENCODINGS) {
        const file = Bun.file(path + extension);
        if (accepts(acceptEncoding, name) && (await file.exists())) return { file, encoding: name };
      }
      const file = Bun.file(path);
      return (await file.exists()) ? { file, encoding: null } : null;
    });
  });

  const removeApp = (appId: string) =>
    root ? Effect.promise(() => rm(join(root, appId), { recursive: true, force: true })) : Effect.void;

  return { save, missing, find, removeApp };
};
