// pulso ota validate: checks an export as `ota publish` would send it, without publishing, uploading or changing
// anything. It uses the same code to read the export, build the manifests and sign them.
import { checkBuild, checkCommit, checkRelease, checkTests, COMMIT, readCommit, readEvidence } from "./ota-evidence.js";
import { manifestContents, newIdentity, openExport, openSigner, PLATFORMS, readExport } from "./ota-build.js";
import { checkAssets, checkBundle, checkSourceMap } from "./ota-files.js";
import { CHECKS, createCleaner, describeReport, EXIT_CODES, fail, missing, pass, resultOf, warn } from "./ota-report.js";

/** What the server accepts, like FILE_LIMITS, from apps/server/src/ota-schemas.ts. */
export const LIMITS = {
  channel: /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/,
  runtimeVersion: /^(?=.{1,128}$)[!-~](?:[ -~]*[!-~])?$/,
  manifestLength: 1_000_000,
};
const SIGNATURE_ALGORITHM = "rsa-v1_5-sha256";
const EXPIRY_WARNING_MS = 30 * 86_400_000;
/** How many earlier updates to try as a rollback. */
const ROLLBACK_CANDIDATES = 5;

/** An address of the app config without the parts that could hold a credential. */
const plainUrl = (value) => {
  const url = URL.canParse(value ?? "") ? new URL(value) : null;
  return url ? url.origin + url.pathname : "?";
};

export const checkTarget = ({ settings, updates, channel, tr }) => {
  if (!settings.enabled)
    return fail(tr("OTA updates are off for this app", "Las actualizaciones OTA de esta app están desactivadas"));
  if (updates.url !== settings.manifestUrl)
    return fail(
      tr(
        `updates.url is ${plainUrl(updates.url)}, but this app's updates are at ${settings.manifestUrl}`,
        `updates.url es ${plainUrl(updates.url)}, pero las actualizaciones de esta app están en ${settings.manifestUrl}`,
      ),
    );
  const configured = updates.requestHeaders?.["expo-channel-name"];
  if (configured !== channel)
    return warn(
      configured
        ? tr(
            `Builds of this config use the channel ${configured}`,
            `Las builds de esta configuración usan el canal ${configured}`,
          )
        : tr("The app config names no expo-channel-name", "La configuración de la app no indica expo-channel-name"),
    );
  return pass(settings.manifestUrl);
};

export const checkCertificate = ({ signer, settings, updates, tr }) => {
  const { certificate, keyId } = signer;
  const algorithm = updates.codeSigningMetadata?.alg;
  if (algorithm && algorithm !== SIGNATURE_ALGORITHM)
    return fail(
      tr(`codeSigningMetadata.alg must be ${SIGNATURE_ALGORITHM}`, `codeSigningMetadata.alg debe ser ${SIGNATURE_ALGORITHM}`),
    );
  // The server only registers certificates that expo-updates accepts, so being the same one also covers its key and use.
  if (settings.certificates.find((known) => known.keyId === keyId)?.fingerprint !== certificate.fingerprint256)
    return fail(
      tr(
        `The server does not have this certificate with key ID ${keyId}. Run pulso ota enable`,
        `El servidor no tiene este certificado con el ID de clave ${keyId}. Ejecuta pulso ota enable`,
      ),
    );
  const [from, to] = [Date.parse(certificate.validFrom), Date.parse(certificate.validTo)];
  const until = new Date(to).toISOString().slice(0, 10);
  if (Date.now() < from) return fail(tr("The certificate is not valid yet", "El certificado aún no es válido"));
  if (Date.now() > to) return fail(tr(`The certificate expired on ${until}`, `El certificado caducó el ${until}`));
  const detail = tr(`Key ID ${keyId}, valid until ${until}`, `ID de clave ${keyId}, válido hasta ${until}`);
  return to - Date.now() < EXPIRY_WARNING_MS ? warn(detail) : pass(detail);
};

/** The runtime version that the update will name, and what the project says about it. */
const readRuntime = ({ project, platform, given, tr }) => {
  let resolved;
  let problem;
  try {
    resolved = project.runtimeVersion(platform);
  } catch (error) {
    problem = error.message;
  }
  const version = given ?? resolved;
  if (version === undefined) return { check: fail(problem) };
  if (!LIMITS.runtimeVersion.test(version))
    return { check: fail(tr("Use up to 128 printable ASCII characters", "Usa hasta 128 caracteres ASCII imprimibles")) };
  if (resolved === undefined)
    return {
      version,
      check: missing(tr(`${version} cannot be compared: ${problem}`, `${version} no se puede comparar: ${problem}`)),
    };
  if (resolved !== version)
    return {
      version,
      check: warn(
        tr(
          `--runtime-version is ${version}, but the project resolves to ${resolved}`,
          `--runtime-version es ${version}, pero el proyecto da ${resolved}`,
        ),
      ),
    };
  const config = project.config();
  const isFingerprint = (config[platform]?.runtimeVersion ?? config.runtimeVersion)?.policy === "fingerprint";
  return {
    version,
    check: pass(
      isFingerprint
        ? tr(`${version}, the fingerprint of the native code`, `${version}, la huella del código nativo`)
        : tr(
            `${version}, declared by the project. It does not prove that the native code is the same`,
            `${version}, declarada por el proyecto. No demuestra que el código nativo sea el mismo`,
          ),
    ),
  };
};

/** Builds the manifests of `ota publish` and signs them. They are discarded: anyone holding them could publish them. */
const checkSignature = ({ values, project, contents, tr }) => {
  if (contents.some((content) => content === null))
    return missing(tr("There is no valid manifest to sign", "No hay un manifiesto válido que firmar"));
  const manifests = manifestContents({ bundles: contents.map((content) => content.bundles[0]), project, values }).map((content) =>
    JSON.stringify({ ...newIdentity(), ...content }),
  );
  if (manifests.some((manifest) => manifest.length > LIMITS.manifestLength))
    return fail(tr("The manifest is over 1 MB", "El manifiesto supera 1 MB"));
  if (!values["private-key"]) return missing(tr("Pass --private-key to try it", "Pasa --private-key para probarla"));
  const signer = openSigner({ values, project, withKey: true, tr });
  if (!manifests.every((manifest) => signer.verify(manifest, signer.sign(manifest).sig)))
    return fail(tr("The certificate does not verify the signature", "El certificado no verifica la firma"));
  return pass(tr("The certificate verifies what the private key signs", "El certificado verifica lo que firma la clave privada"));
};

const hashesOf = ({ launchAsset, assets }) => [launchAsset.hash, ...assets.map((asset) => asset.hash)];

/** Finds what `ota rollback` could go back to once this export is published, with the same requirements. */
const findRollback = async ({ api, signer, platform, channel, runtimeVersion, content, tr }) => {
  if (!runtimeVersion) return { check: missing(tr("The runtime version is unknown", "No se conoce la versión de runtime")) };
  const { updates } = await api("GET", "/updates?" + new URLSearchParams({ channel, platform, runtimeVersion, limit: "50" }));
  // Whoever cancelled a rollout does not want to go back to that update.
  const candidates = updates
    .filter((update) => update.keyId === signer.keyId && update.rollout?.status !== "cancelled")
    .slice(0, ROLLBACK_CANDIDATES);
  const same = content && hashesOf(content.bundles[0]).sort().join();
  let problem;
  for (const { id, publishedAt } of candidates) {
    const source = await api("GET", "/updates/" + encodeURIComponent(id));
    if (!signer.verify(source.manifest, source.signature.sig)) {
      problem ??= tr(`${id} was not signed with this key`, `${id} no se firmó con esta clave`);
      continue;
    }
    const manifest = JSON.parse(source.manifest);
    const { metadata } = manifest;
    if (
      manifest.id !== id ||
      metadata.platform !== platform ||
      metadata.channel !== channel ||
      manifest.runtimeVersion !== runtimeVersion
    ) {
      problem ??= tr(`${id} is of another audience`, `${id} es de otra audiencia`);
      continue;
    }
    const hashes = [...new Set(hashesOf(manifest))];
    // Going back to the same content would undo nothing.
    if (hashesOf(manifest).sort().join() === same) continue;
    const lost = await api("POST", "/assets/missing", { hashes });
    if (lost.missing.length > 0) {
      problem ??= tr(
        `The server lost ${lost.missing.length} files of ${id}`,
        `El servidor perdió ${lost.missing.length} archivos de ${id}`,
      );
      continue;
    }
    const date = new Date(publishedAt).toISOString().slice(0, 10);
    return { updateId: id, check: pass(tr(`${id}, published on ${date}`, `${id}, publicada el ${date}`)) };
  }
  return {
    check: problem
      ? fail(problem)
      : missing(
          tr(
            "No earlier update with other content for this channel, runtime and key. ota rollback cannot return to the native build's bundle",
            "No hay una actualización anterior con otro contenido para este canal, runtime y clave. ota rollback no puede volver al bundle de la build nativa",
          ),
        ),
  };
};

const readAllowed = (list, tr) => {
  const names = (list ?? "").split(",").flatMap((name) => name.trim() || []);
  const unknown = names.find((name) => !CHECKS.includes(name));
  if (unknown !== undefined)
    throw Error(
      tr(
        `Unknown check: ${unknown}. Expected ${CHECKS.join(", ")}`,
        `Comprobación desconocida: ${unknown}. Se espera ${CHECKS.join(", ")}`,
      ),
    );
  return names;
};

const inspect = async ({ api, registry, values, project, directory, tr }) => {
  const { channel, commit: expected } = values;
  const allowed = readAllowed(values["allow-missing"], tr);
  if (!LIMITS.channel.test(channel)) throw Error(tr("Invalid --channel", "--channel no válido"));
  if (expected !== undefined && !COMMIT.test(expected))
    throw Error(tr("Expected --commit with the full SHA in lowercase", "Se espera --commit con el SHA completo en minúsculas"));
  const evidence = readEvidence(values.evidence, tr);
  const { root, metadata, id } = openExport(directory, tr);
  const updates = project.updates();
  const signer = openSigner({ values, project, withKey: false, tr });
  const settings = await api("GET", "");

  const checks = [];
  /** What is wrong with the project is a failed check. What is wrong with the connection ends the validation. */
  const failure = (error) => {
    if (!error.remote) return fail(error.message);
    if (error.status === 403) return missing(error.message);
    throw error;
  };
  const add = async (check, platform, run) => {
    let outcome;
    try {
      outcome = await run();
    } catch (error) {
      outcome = failure(error);
    }
    const isAllowed = outcome.status === "missing" && allowed.includes(check);
    checks.push({ check, ...(platform ? { platform } : {}), ...outcome, ...(isAllowed ? { allowed: true } : {}) });
    return outcome;
  };

  const wanted = project.config().platforms ?? [];
  const platforms = values.platform
    ? [values.platform]
    : PLATFORMS.filter((name) => wanted.includes(name) || metadata.fileMetadata?.[name]);
  const head = readCommit(project.path);
  const commitSha = expected ?? head?.sha ?? null;
  if (platforms.length === 0)
    throw Error(tr("The export has no ios or android bundle", "El export no tiene bundle de ios ni android"));
  let artifactId = null;
  try {
    artifactId = id();
  } catch {
    // An export that lacks files has no identity. The checks of its bundle and assets say which ones.
  }

  const found = platforms.map((platform) => {
    const runtime = readRuntime({ project, platform, given: values["runtime-version"], tr });
    return { platform, runtime, content: null, rollbackTo: null };
  });
  const runtimes = found.flatMap(({ runtime }) => runtime.version ?? []);
  await add("target", null, () => checkTarget({ settings, updates, channel, tr }));
  await add("certificate", null, () => checkCertificate({ signer, settings, updates, tr }));
  await add("commit", null, () => checkCommit({ head, expected, tr }));
  await add("release", null, () => checkRelease({ registry, releaseId: values.release, artifactId, commitSha, runtimes, tr }));
  for (const target of found) {
    const { platform, runtime } = target;
    const { version: runtimeVersion } = runtime;
    const bundle = await add("bundle", platform, () => checkBundle({ root, metadata, platform, tr }));
    await add("assets", platform, () => {
      if (bundle.status === "fail") return missing(tr("The bundle must be valid first", "Antes el bundle debe ser válido"));
      const content = readExport({ directory, platform, settings, tr });
      const outcome = checkAssets({ root, metadata, platform, content, tr });
      if (outcome.status === "pass") target.content = content;
      return outcome;
    });
    await add("source-map", platform, () => checkSourceMap({ root, metadata, platform, tr }));
    await add("runtime", platform, () => runtime.check);
    await add("build", platform, () => checkBuild({ registry, platform, runtimeVersion, channel, tr }));
    await add("rollback", platform, async () => {
      const rollback = await findRollback({ api, signer, platform, channel, runtimeVersion, content: target.content, tr });
      target.rollbackTo = rollback.updateId ?? null;
      return rollback.check;
    });
  }
  const contents = found.map(({ content, runtime }) => (runtime.version ? content : null));
  await add("signature", null, () => checkSignature({ values, project, contents, tr }));
  for (const kind of ["unit", "integration", "e2e"])
    await add(kind, null, () => checkTests({ kind, evidence, artifactId, commitSha, platforms, tr }));

  checks.sort((a, b) => CHECKS.indexOf(a.check) - CHECKS.indexOf(b.check));
  return {
    version: 1,
    result: resultOf(checks),
    checkedAt: new Date().toISOString(),
    app: values.app,
    channel,
    artifactId,
    commitSha,
    releaseId: values.release ?? null,
    platforms: found.map(({ platform, runtime, content, rollbackTo }) => ({
      platform,
      runtimeVersion: runtime.version ?? null,
      bundleSha256: content ? Buffer.from(content.bundles[0].launchAsset.hash, "base64url").toString("hex") : null,
      rollbackTo,
    })),
    checks,
  };
};

/** Prints the report and returns the exit code. With --json, stdout has only the JSON and stderr the readable report. */
export const validate = async ({ values, tr, ...context }) => {
  const clean = createCleaner(process.env);
  let report;
  try {
    report = await inspect({ values, tr, ...context });
  } catch (error) {
    throw Error(clean(error.message), { cause: error });
  }
  report = JSON.parse(JSON.stringify(report), (_key, value) => (typeof value === "string" ? clean(value) : value));
  const text = describeReport(report, tr);
  if (values.json) {
    console.error(text);
    console.log(JSON.stringify(report, null, 2));
  } else console.log(text);
  return EXIT_CODES[report.result];
};
