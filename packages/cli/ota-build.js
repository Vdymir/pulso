// Turns an Expo export into signed Expo Updates manifests. Nothing here talks to the network, and the private key is
// only read to sign.
import { execFileSync } from "node:child_process";
import { createHash, createPrivateKey, randomUUID, sign, verify, X509Certificate } from "node:crypto";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve, sep } from "node:path";

const PLATFORMS = ["ios", "android"];

/** Runs a command of a package installed in the project and reads the JSON it prints. */
const runJson = (project, name, args, tr) => {
  let manifest;
  try {
    manifest = createRequire(join(project, "package.json")).resolve(name + "/package.json");
  } catch {
    throw Error(tr(`${name} is not installed in ${project}`, `${name} no está instalado en ${project}`));
  }
  const bin = join(dirname(manifest), JSON.parse(readFileSync(manifest, "utf8")).bin[name]);
  let output;
  try {
    output = execFileSync(process.execPath, [bin, ...args], {
      cwd: project,
      encoding: "utf8",
      maxBuffer: 50_000_000,
      stdio: ["ignore", "pipe", "pipe"],
      // `expo export` loads the production .env files. Without this, the config would come from the development ones.
      env: { ...process.env, NODE_ENV: process.env.NODE_ENV || "production" },
    });
  } catch (error) {
    const reason = String(error.stderr || error.message).trim();
    throw Error(tr(`${name} ${args[0]} failed: ${reason}`, `Falló ${name} ${args[0]}: ${reason}`), { cause: error });
  }
  const line = output.split("\n").findLast((text) => text.trimStart().startsWith("{"));
  if (!line) throw Error(tr(`${name} ${args[0]} printed no JSON`, `${name} ${args[0]} no devolvió JSON`));
  return JSON.parse(line);
};

/** What updates need from the app: its public config, its update settings and its runtime versions. */
export const openProject = (directory, tr) => {
  const project = resolve(directory ?? ".");
  let full;
  return {
    path: project,
    updates: () => (full ??= runJson(project, "expo", ["config", "--json"], tr)).updates ?? {},
    publicConfig: () => runJson(project, "expo", ["config", "--json", "--type", "public"], tr),
    runtimeVersion: (platform) => {
      const { runtimeVersion } = runJson(project, "expo-updates", ["runtimeversion:resolve", "--platform", platform], tr);
      if (typeof runtimeVersion !== "string" || !runtimeVersion)
        throw Error(tr("Set runtimeVersion in the app config", "Define runtimeVersion en la configuración de la app"));
      return runtimeVersion;
    },
  };
};

/**
 * The certificate that the app embeds and its key ID, from --certificate and --key-id or from the app config.
 * With `withKey` it also reads the private key and checks that it belongs to the certificate.
 */
export const openSigner = ({ values, project, withKey, tr }) => {
  const configured = values.certificate ? {} : project.updates();
  const path =
    values.certificate ?? (configured.codeSigningCertificate && resolve(project.path, configured.codeSigningCertificate));
  if (!path)
    throw Error(
      tr(
        "The app config has no updates.codeSigningCertificate. Configure code signing or pass --certificate",
        "La configuración de la app no tiene updates.codeSigningCertificate. Configura la firma o pasa --certificate",
      ),
    );
  const certificate = new X509Certificate(readFileSync(path));
  const keyId = values["key-id"] ?? configured.codeSigningMetadata?.keyid ?? "main";
  if (!withKey) return { certificate, keyId };
  const privateKey = createPrivateKey(readFileSync(values["private-key"]));
  if (!certificate.checkPrivateKey(privateKey))
    throw Error(
      tr(
        "The private key does not belong to the certificate, so apps would reject the update",
        "La clave privada no corresponde al certificado, así que las apps rechazarían la actualización",
      ),
    );
  return {
    certificate,
    keyId,
    /** Signs the manifest's exact text. It must reach the app without changing by a byte. */
    sign: (manifest) => ({ keyId, sig: sign("sha256", Buffer.from(manifest), privateKey).toString("base64") }),
    verify: (manifest, sig) => verify("sha256", Buffer.from(manifest), certificate.publicKey, Buffer.from(sig, "base64")),
  };
};

/** Reads one exported file. Paths come from metadata.json, so they must stay inside the export. */
const readExported = (root, path, tr) => {
  const real = realpathSync(join(root, path));
  if (!real.startsWith(root + sep) || !statSync(real).isFile())
    throw Error(tr(`The export refers to a file outside of it: ${path}`, `El export apunta a un archivo de fuera: ${path}`));
  return readFileSync(real);
};

/**
 * Reads the output of `expo export` for the requested platforms, or for both that it has. `settings` is what the server
 * answers: where assets live and the content type of each extension.
 */
export const readExport = ({ directory, platform, settings, tr }) => {
  let root;
  let metadata;
  try {
    root = realpathSync(directory);
    metadata = JSON.parse(readFileSync(join(root, "metadata.json"), "utf8"));
  } catch {
    throw Error(
      tr(
        `No Expo export in ${directory}. Run: npx expo export --platform ios --platform android`,
        `No hay un export de Expo en ${directory}. Ejecuta: npx expo export --platform ios --platform android`,
      ),
    );
  }
  if (metadata.version !== 0 || metadata.bundler !== "metro")
    throw Error(tr("Unsupported export format in metadata.json", "Formato de export no compatible en metadata.json"));
  const platforms = (platform ? [platform] : PLATFORMS).filter((name) => metadata.fileMetadata?.[name]);
  if (platforms.length === 0)
    throw Error(
      tr(
        `The export has no ${platform ?? "ios or android"} bundle`,
        `El export no tiene bundle de ${platform ?? "ios ni android"}`,
      ),
    );

  /** Files to upload, by SHA-256, so what both platforms share is sent once. */
  const files = new Map();
  const assetOf = (path, type) => {
    const bytes = readExported(root, path, tr);
    if (bytes.byteLength > settings.maxAssetBytes)
      throw Error(
        tr(
          `${path} is over the ${settings.maxAssetBytes} byte limit`,
          `${path} supera el límite de ${settings.maxAssetBytes} bytes`,
        ),
      );
    const hash = createHash("sha256").update(bytes).digest("base64url");
    files.set(hash, { path, bytes });
    const extension = Object.hasOwn(settings.assetTypes, type) ? type : "bin";
    return {
      hash,
      // Metro registers each asset under the MD5 of its content, and the app looks it up by that key.
      key: createHash("md5").update(bytes).digest("hex"),
      contentType: settings.assetTypes[extension],
      url: `${settings.assetBaseUrl}${hash}.${extension}`,
    };
  };
  const bundles = platforms.map((name) => {
    const { bundle, assets } = metadata.fileMetadata[name];
    const launchAsset = assetOf(bundle, "js");
    const byKey = new Map();
    for (const { path, ext } of assets) {
      const asset = { ...assetOf(path, String(ext).toLowerCase()), fileExtension: "." + ext };
      byKey.set(asset.key, byKey.get(asset.key) ?? asset);
    }
    return { platform: name, launchAsset, assets: [...byKey.values()] };
  });
  return { bundles, files };
};

/** A new update always gets its own ID and time: apps only install what is newer than what they run. */
export const newIdentity = () => ({ id: randomUUID(), createdAt: new Date().toISOString() });
