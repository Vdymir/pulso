// Checks of the files of an Expo export: the bundle, the assets and the source map of a platform.
import { createHash } from "node:crypto";
import { basename } from "node:path";
import { readExported } from "./ota-build.js";
import { fail, missing, pass, warn } from "./ota-report.js";

/** What the server accepts, from apps/server/src/ota-schemas.ts. */
export const FILE_LIMITS = { fileExtension: /^\.[A-Za-z0-9_-]{1,32}$/, assets: 5_000 };
/** Largest request that PUT /api/apps/:appId/maps takes. */
const MAX_MAP_BYTES = 25_000_000;

const hash = (algorithm, bytes) => createHash(algorithm).update(bytes).digest("hex");
const megabytes = (bytes) => `${(bytes / 1_000_000).toFixed(1)} MB`;

/** Why a Hermes bundle is damaged. Its header has the file length, and its last 20 bytes are the SHA-1 of the rest. */
const HERMES_MAGIC = Buffer.from("c61fbc03c103191f", "hex");
const hermesProblem = (bytes, tr) => {
  if (bytes.length < 128 || !bytes.subarray(0, 8).equals(HERMES_MAGIC))
    return tr("The .hbc file is not Hermes bytecode", "El archivo .hbc no es bytecode de Hermes");
  if (bytes.readUInt32LE(32) !== bytes.length || hash("sha1", bytes.subarray(0, -20)) !== bytes.subarray(-20).toString("hex"))
    return tr("The Hermes bundle is truncated or damaged", "El bundle de Hermes está cortado o dañado");
  return null;
};

export const checkBundle = ({ root, metadata, platform, tr }) => {
  const path = metadata.fileMetadata?.[platform]?.bundle;
  if (!path)
    return fail(
      tr(
        `The export has no ${platform} bundle. Pass --platform to validate only the other one`,
        `El export no tiene bundle de ${platform}. Pasa --platform para validar solo la otra plataforma`,
      ),
    );
  const bytes = readExported(root, path, tr);
  if (bytes.length === 0) return fail(tr(`${path} is empty`, `${path} está vacío`));
  const problem = path.endsWith(".hbc") ? hermesProblem(bytes, tr) : null;
  return problem ? fail(problem) : pass(`${path}, ${megabytes(bytes.length)}`);
};

/** `content` is what readExport returned for the platform. Its hashes are the ones that the manifest will carry. */
export const checkAssets = ({ root, metadata, platform, content, tr }) => {
  const { assets, launchAsset } = content.bundles[0];
  if (assets.length > FILE_LIMITS.assets)
    return fail(tr(`Over ${FILE_LIMITS.assets} assets`, `Más de ${FILE_LIMITS.assets} assets`));
  if (assets.some((asset) => asset.key === launchAsset.key))
    return fail(tr("The bundle is also listed as an asset", "El bundle también figura como asset"));
  const extension = assets.find((asset) => !FILE_LIMITS.fileExtension.test(asset.fileExtension))?.fileExtension;
  if (extension) return fail(tr(`Unsupported file extension: ${extension}`, `Extensión de archivo no admitida: ${extension}`));
  for (const { path } of metadata.fileMetadata[platform].assets) {
    const bytes = readExported(root, path, tr);
    if (bytes.length === 0) return fail(tr(`${path} is empty`, `${path} está vacío`));
    // Metro names each asset after the MD5 of its content.
    const name = /^[0-9a-f]{32}(?=$|\.)/.exec(basename(path))?.[0];
    if (name && name !== hash("md5", bytes))
      return fail(tr(`${path} changed after the export`, `${path} cambió después del export`));
  }
  const total = [...content.files.values()].reduce((sum, { bytes }) => sum + bytes.length, 0);
  return pass(
    tr(
      `${assets.length} assets, ${megabytes(total)} with the bundle`,
      `${assets.length} assets, ${megabytes(total)} con el bundle`,
    ),
  );
};

export const checkSourceMap = ({ root, metadata, platform, tr }) => {
  const bundle = metadata.fileMetadata?.[platform]?.bundle;
  if (!bundle) return missing(tr("There is no bundle", "No hay bundle"));
  let bytes;
  try {
    bytes = readExported(root, bundle + ".map", tr);
  } catch {
    return missing(
      tr("Not in the export. Add --source-maps to expo export", "No está en el export. Añade --source-maps a expo export"),
    );
  }
  let map;
  try {
    map = JSON.parse(bytes.toString());
  } catch {
    map = null;
  }
  const flat = map?.version === 3 && Array.isArray(map.sources) && map.sources.length > 0 && typeof map.mappings === "string";
  if (!flat || map.mappings === "")
    return fail(tr("It is not a flat v3 source map with mappings", "No es un source map v3 plano con mappings"));
  // Hermes bytecode keeps no debug ID, so there the file name is all that links the two.
  const inBundle = bundle.endsWith(".js")
    ? /\/\/# debugId=([0-9a-f-]{36})\s*$/.exec(readExported(root, bundle, tr).subarray(-500).toString())?.[1]
    : undefined;
  if (inBundle && map.debugId && inBundle !== map.debugId)
    return fail(tr("The source map is of another bundle", "El source map es de otro bundle"));
  if (bytes.length > MAX_MAP_BYTES)
    return warn(
      tr(
        `It has ${megabytes(bytes.length)}, over the ${megabytes(MAX_MAP_BYTES)} that upload-map can send`,
        `Tiene ${megabytes(bytes.length)}, más de los ${megabytes(MAX_MAP_BYTES)} que upload-map puede enviar`,
      ),
    );
  return pass(tr(`${map.sources.length} sources`, `${map.sources.length} fuentes`));
};
