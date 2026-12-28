// pulso ota promote: publishes in another channel the export that is already published and validated. It takes the
// content of the source update and only gives it a new identity, channel and signature, so nothing is exported again.
import { readFileSync } from "node:fs";
import { describeUpdate, uploadMissing } from "./ota-api.js";
import { newIdentity, openExport, openSigner, PLATFORMS, readExport } from "./ota-build.js";
import { checkBuild, checkRelease, COMMIT } from "./ota-evidence.js";
import { CHECKS, createCleaner, resultOf } from "./ota-report.js";
import { checkRollout, describeRollout, rolloutBody } from "./ota-rollout.js";
import { checkCertificate, checkTarget, LIMITS } from "./ota-validate.js";

/** How old a report may be. Validating again takes seconds, and the server may have changed since. */
export const MAX_REPORT_AGE_MS = 24 * 3_600_000;
const CLOCK_SKEW_MS = 5 * 60_000;
/** The registry's rule for IDs, from apps/server/src/execution-context.ts. A wrong one must fail before publishing. */
// eslint-disable-next-line no-control-regex -- control characters are what it rejects.
const IDENTIFIER = /^(?=\S)[^[\]\x00-\x1f\x7f]{1,80}(?<=\S)$/;
const STATUSES = ["pass", "warn", "fail", "missing"];

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

/** Reads the JSON report of `ota validate` and refuses one that is incomplete, old or about something else. */
const readReport = ({ path, app, channel, artifactId, platforms, tr }) => {
  let report;
  try {
    report = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw Error(tr(`There is no JSON report in ${path}`, `No hay un informe JSON en ${path}`));
  }
  const isReport =
    isObject(report) &&
    report.version === 1 &&
    [report.checks, report.platforms].every((list) => Array.isArray(list) && list.every(isObject)) &&
    report.checks.every((check) => STATUSES.includes(check.status));
  if (!isReport) throw Error(tr(`${path} is not a report of ota validate`, `${path} no es un informe de ota validate`));

  const about = (name, found, expected) => {
    if (found !== expected)
      throw Error(
        tr(`The report is of ${name} ${found}, not of ${expected}`, `El informe es de ${name} ${found}, no de ${expected}`),
      );
  };
  about("app", report.app, app);
  about(tr("channel", "canal"), report.channel, channel);
  about("export", report.artifactId, artifactId);

  for (const platform of platforms) {
    const isCovered = (name) =>
      report.checks.some((check) => check.check === name && (check.platform === undefined || check.platform === platform));
    if (!report.platforms.some((entry) => entry.platform === platform) || !CHECKS.every(isCovered))
      throw Error(
        tr(
          `The report does not cover ${platform}. Validate it, or pass the --platform that you validated`,
          `El informe no abarca ${platform}. Valídala, o pasa la --platform que validaste`,
        ),
      );
  }
  if (report.result !== "pass" || resultOf(report.checks) !== "pass")
    throw Error(
      tr("The report does not say that the export can be published", "El informe no dice que el export se pueda publicar"),
    );
  // Whoever validates may accept other missing evidence, but without these two nobody knows what code this is.
  const unproven = ["commit", "release"].find((name) => report.checks.some((c) => c.check === name && c.status !== "pass"));
  if (unproven || !COMMIT.test(report.commitSha) || typeof report.releaseId !== "string")
    throw Error(
      tr(
        `The report does not confirm the ${unproven ?? "release"}. Validate a clean checkout with --release`,
        `El informe no confirma ${unproven ?? "release"}. Valida un checkout sin cambios con --release`,
      ),
    );
  const age = Date.now() - Date.parse(report.checkedAt);
  if (!(age <= MAX_REPORT_AGE_MS && age >= -CLOCK_SKEW_MS))
    throw Error(
      tr(
        `The report is from ${report.checkedAt}. Validate again: it is only good for 24 hours`,
        `El informe es de ${report.checkedAt}. Valida otra vez: solo sirve durante 24 horas`,
      ),
    );
  return report;
};

/** What an app downloads and how it finds each file. URLs are left out because the server may have moved. */
const contentOf = ({ launchAsset, assets }) => {
  const describe = ({ key, hash, contentType, fileExtension = null }) => JSON.stringify([key, hash, contentType, fileExtension]);
  return [describe(launchAsset), ...assets.map(describe).sort()].join("\n");
};

/** Reads a published update, and refuses what this key did not sign for that very audience. */
const openUpdate = async ({ api, signer, id, audience, tr }) => {
  const update = await api("GET", "/updates/" + encodeURIComponent(id));
  if (!signer.verify(update.manifest, update.signature.sig))
    throw Error(tr(`Update ${id} was not signed with this key`, `La actualización ${id} no se firmó con esta clave`));
  const manifest = JSON.parse(update.manifest);
  const { channel, platform } = manifest.metadata;
  if (
    manifest.id !== id ||
    channel !== audience.channel ||
    platform !== audience.platform ||
    manifest.runtimeVersion !== audience.runtimeVersion
  )
    throw Error(tr("The server answered with another update", "El servidor respondió con otra actualización"));
  return manifest;
};

/** An update with this content that the channel received after the source was published, and that was replaced since. */
const findReplaced = async ({ api, signer, audience, content, since, tr }) => {
  let before;
  do {
    const query = new URLSearchParams({ ...audience, limit: "50", ...(before ? { before } : {}) });
    const { updates, next } = await api("GET", "/updates?" + query);
    for (const { id, keyId, publishedAt } of updates) {
      if (publishedAt < since) return null;
      if (keyId === signer.keyId && contentOf(await openUpdate({ api, signer, id, audience, tr })) === content) return id;
    }
    before = next;
  } while (before);
  return null;
};

/** The tested app config travels with the update, so say when the project now has another one. Values are not shown. */
const warnOfConfig = ({ tested, project, platform, tr }) => {
  const current = project.publicConfig();
  const names = [...new Set([...Object.keys(tested ?? {}), ...Object.keys(current)])]
    .filter((name) => name !== "updates" && JSON.stringify(tested?.[name]) !== JSON.stringify(current[name]))
    .join(", ");
  if (names)
    console.error(
      tr(
        `Warning: ${platform} keeps the app config that was tested. In this project these fields are different: ${names}`,
        `Aviso: ${platform} conserva la configuración que se probó. En este proyecto son distintos estos campos: ${names}`,
      ),
    );
};

/** Compares one platform of the export with its source update, and finds what the destination already has. */
const planPlatform = async ({ api, signer, active, rollouts, bundle, runtimeVersion, values, project, tr }) => {
  const { platform } = bundle;
  const { from, channel } = values;
  const find = (name, updates = active) =>
    updates.find(
      (u) => u.channel === name && u.platform === platform && u.runtimeVersion === runtimeVersion && u.keyId === signer.keyId,
    );
  // Only what the whole source channel receives was tested as such.
  const unfinished = find(from, rollouts);
  if (unfinished && unfinished.rollout.status !== "cancelled")
    throw Error(
      tr(
        `Finish or cancel this rollout first: ${describeUpdate(unfinished)}`,
        `Completa o cancela antes esta distribución: ${describeUpdate(unfinished)}`,
      ),
    );
  const source = find(from);
  if (!source)
    throw Error(
      tr(
        `${from} has no ${platform} update for runtime ${runtimeVersion} with this key. Publish the export there first`,
        `${from} no tiene ninguna actualización de ${platform} para el runtime ${runtimeVersion} con esta clave. Publica antes ahí el export`,
      ),
    );
  const audience = { platform, runtimeVersion };
  const manifest = await openUpdate({ api, signer, id: source.id, audience: { ...audience, channel: from }, tr });
  const content = contentOf(bundle);
  if (contentOf(manifest) !== content)
    throw Error(
      tr(
        `${from} now has another ${platform} update, ${source.id}, whose files are not the ones of this export`,
        `${from} tiene ahora otra actualización de ${platform}, ${source.id}, cuyos archivos no son los de este export`,
      ),
    );
  const plan = { platform, runtimeVersion, source, manifest, bundle, updateId: null, rollout: null };
  const destination = { ...audience, channel };
  // An open rollout of this export is this promotion, repeated. Only pulso ota rollout moves it.
  const partial = find(channel, rollouts);
  if (partial && partial.rollout.status !== "cancelled") {
    const { id, rollout } = partial;
    if (contentOf(await openUpdate({ api, signer, id, audience: destination, tr })) === content)
      return { ...plan, updateId: id, rollout };
  }
  const current = find(channel);
  if (current && contentOf(await openUpdate({ api, signer, id: current.id, audience: destination, tr })) === content)
    return { ...plan, updateId: current.id };
  // Repeating an old job must not undo what came after it.
  const replaced = await findReplaced({ api, signer, audience: destination, content, since: source.publishedAt, tr });
  if (replaced)
    throw Error(
      tr(
        `${channel} already had this ${platform} export as ${replaced}, and it was replaced or cancelled. To return to it: pulso ota rollback --to ${replaced}`,
        `${channel} ya tuvo este export de ${platform} como ${replaced}, y se reemplazó o se canceló. Para volver a él: pulso ota rollback --to ${replaced}`,
      ),
    );
  if (current && current.publishedAt > source.publishedAt)
    console.error(
      tr(
        `Warning: this replaces ${platform} ${current.id}, published in ${channel} after the source update`,
        `Aviso: esto reemplaza ${platform} ${current.id}, publicada en ${channel} después de la actualización de origen`,
      ),
    );
  warnOfConfig({ tested: manifest.extra?.expoClient, project, platform, tr });
  return plan;
};

/** Checks now what may have changed since the report. Only a missing build that the report accepted can go on. */
const checkDestination = async ({ registry, values, project, settings, signer, report, runtimes, tr }) => {
  const { channel } = values;
  const updates = project.updates();
  const require = (name, { status, detail }, isAccepted = false) => {
    if (status === "fail" || (status === "missing" && !isAccepted)) throw Error(`${name}: ${detail}`);
    if (status !== "pass") console.error(tr("Warning: ", "Aviso: ") + `${name}: ${detail}`);
  };
  require("target", checkTarget({ settings, updates, channel, tr }));
  require("certificate", checkCertificate({ signer, settings, updates, tr }));
  const { releaseId, artifactId, commitSha } = report;
  const versions = [...runtimes.values()];
  require("release", await checkRelease({ registry, releaseId, artifactId, commitSha, runtimes: versions, tr }));
  for (const [platform, runtimeVersion] of runtimes) {
    const isAccepted = report.checks.some((c) => c.check === "build" && c.platform === platform && c.allowed === true);
    require(`build ${platform}`, await checkBuild({ registry, platform, runtimeVersion, channel, tr }), isAccepted);
  }
};

/** Finds out before publishing whether the registry would refuse the deployment. */
const checkDeployment = async ({ registry, values, releaseId, plans, tr }) => {
  let known;
  try {
    known = await registry("GET", "/deployments/" + encodeURIComponent(values.deployment));
  } catch (error) {
    if (error.status === 404) return;
    throw error;
  }
  const isOther =
    known.releaseId !== releaseId ||
    known.environment !== values.environment ||
    plans.some(({ platform, updateId }) => known.targets.some((t) => t.platform === platform && t.updateId !== updateId));
  if (isOther)
    throw Error(
      tr(
        `Deployment ${values.deployment} is already registered for something else. Use another ID`,
        `El despliegue ${values.deployment} ya está registrado para otra cosa. Usa otro ID`,
      ),
    );
};

const run = async ({ api, registry, values, project, directory, tr }) => {
  const { app, from, channel } = values;
  for (const name of [from, channel])
    if (!LIMITS.channel.test(name)) throw Error(tr(`Invalid channel: ${name}`, `Canal no válido: ${name}`));
  if (from === channel) throw Error(tr("--from and --channel must be different", "--from y --channel deben ser distintos"));
  const deployment = [values.deployment, values.environment].filter((value) => value !== undefined);
  if (deployment.length === 1 || !deployment.every((value) => IDENTIFIER.test(value)))
    throw Error(
      tr(
        "Pass --deployment and --environment together, up to 80 characters each",
        "Pasa --deployment y --environment juntos, con hasta 80 caracteres cada uno",
      ),
    );

  const rolloutOf = rolloutBody(values, tr);
  const { metadata, id } = openExport(directory, tr);
  const platforms = values.platform ? [values.platform] : PLATFORMS.filter((name) => metadata.fileMetadata?.[name]);
  const artifactId = id();
  const report = readReport({ path: values.report, app, channel, artifactId, platforms, tr });
  const signer = openSigner({ values, project, withKey: true, tr });
  const settings = await api("GET", "");
  const { bundles, files } = readExport({ directory, platform: values.platform, settings, tr });
  const runtimes = new Map();
  for (const { platform, launchAsset } of bundles) {
    const { bundleSha256, runtimeVersion } = report.platforms.find((entry) => entry.platform === platform);
    if (bundleSha256 !== Buffer.from(launchAsset.hash, "base64url").toString("hex") || typeof runtimeVersion !== "string")
      throw Error(tr(`The report is of another ${platform} bundle`, `El informe es de otro bundle de ${platform}`));
    runtimes.set(platform, runtimeVersion);
  }
  await checkDestination({ registry, values, project, settings, signer, report, runtimes, tr });

  const { updates: active, rollouts = [] } = await api("GET", "/active");
  const plans = [];
  for (const bundle of bundles) {
    const runtimeVersion = runtimes.get(bundle.platform);
    plans.push(await planPlatform({ api, signer, active, rollouts, bundle, runtimeVersion, values, project, tr }));
  }
  const pending = plans.filter((plan) => !plan.updateId);
  const audiences = pending.map(({ platform, runtimeVersion }) => ({ channel, platform, runtimeVersion, keyId: signer.keyId }));
  checkRollout({ settings, rollouts, body: rolloutOf, audiences, tr });
  const { releaseId, commitSha } = report;
  if (values.deployment) await checkDeployment({ registry, values, releaseId, plans, tr });

  console.log(`Export ${artifactId}\nCommit ${commitSha} · ${releaseId}`);
  for (const { platform, runtimeVersion, source, updateId, rollout } of plans)
    console.log(
      updateId
        ? tr("Already published ", "Ya publicada ") +
            describeUpdate({ platform, runtimeVersion, channel, id: updateId }) +
            describeRollout({ rollout }, tr)
        : tr("Verified ", "Verificada ") + describeUpdate(source),
    );
  if (values["dry-run"]) {
    for (const { platform, runtimeVersion } of pending)
      console.log(
        tr("Would publish ", "Se publicaría ") +
          `${platform} ${runtimeVersion} → ${channel}${rolloutOf.rollout ? ` (${rolloutOf.rollout.percentage}%)` : ""}`,
      );
    return;
  }

  if (pending.length > 0) {
    // The server has them since the source was published. This only repairs files that it lost.
    await uploadMissing({ api, files, tr });
    const { updates } = await api("POST", "/updates", {
      message:
        values.message ?? tr(`Promoted from ${from} · ${releaseId}`, `Promovida desde ${from} · ${releaseId}`).slice(0, 500),
      ...rolloutOf,
      updates: pending.map((plan) => {
        const { launchAsset, assets } = plan.bundle;
        const metadata = { ...plan.manifest.metadata, channel };
        const manifest = JSON.stringify({ ...plan.manifest, ...newIdentity(), launchAsset, assets, metadata });
        const signature = signer.sign(manifest);
        if (!signer.verify(manifest, signature.sig))
          throw Error(tr("The certificate does not verify the signature", "El certificado no verifica la firma"));
        return { manifest, signature };
      }),
    });
    for (const update of updates) {
      pending.find((plan) => plan.platform === update.platform).updateId = update.id;
      console.log(tr("Published ", "Publicada ") + describeUpdate(update) + describeRollout(update, tr));
    }
  }
  if (!values.deployment) return;
  try {
    await registry("POST", "/deployments", {
      deploymentId: values.deployment,
      releaseId,
      environment: values.environment,
      targets: plans.map(({ platform, runtimeVersion, updateId }) => ({
        platform,
        artifactId,
        runtimeVersion,
        channel,
        updateId,
      })),
    });
  } catch (error) {
    throw Error(
      tr(
        `The update is published, but its deployment was not registered. Run the same command again. ${error.message}`,
        `La actualización está publicada, pero no se registró su despliegue. Ejecuta otra vez el mismo comando. ${error.message}`,
      ),
      { cause: error },
    );
  }
  console.log(tr("Registered deployment ", "Despliegue registrado: ") + values.deployment);
};

export const promote = async (context) => {
  try {
    await run(context);
  } catch (error) {
    // Expo, the server and the report write part of these messages.
    throw Error(createCleaner(process.env)(error.message), { cause: error });
  }
};
