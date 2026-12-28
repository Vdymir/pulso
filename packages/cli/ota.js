// pulso ota: publishes Expo exports to the app's own Pulso server for the stock expo-updates client.
import { join } from "node:path";
import { createApi, describeUpdate, uploadMissing } from "./ota-api.js";
import { manifestContents, newIdentity, openExport, openProject, openSigner, readExport } from "./ota-build.js";
import { promote } from "./ota-promote.js";
import { checkRollout, describeRollout, hasOneAction, rollout, rolloutBody } from "./ota-rollout.js";
import { validate } from "./ota-validate.js";

const COMMON = ["lang", "project"];
const REMOTE = ["endpoint", "app"];
/** The flags each command takes. The ones in `needs` are required, and so are REMOTE unless the command is `local`. */
const COMMANDS = {
  enable: { needs: [], takes: ["certificate", "key-id"] },
  disable: { needs: [], takes: [] },
  publish: {
    needs: ["channel", "private-key"],
    takes: ["dir", "platform", "runtime-version", "message", "certificate", "key-id", "dry-run", "rollout"],
  },
  rollout: { needs: ["update"], takes: ["percentage", "pause", "resume", "cancel"], isComplete: hasOneAction },
  list: { needs: [], takes: ["channel", "platform", "runtime-version"] },
  rollback: { needs: ["to", "private-key"], takes: ["message", "certificate", "key-id", "dry-run"] },
  validate: {
    needs: ["channel"],
    takes: [
      ...["dir", "platform", "runtime-version", "certificate", "key-id", "private-key"],
      ...["commit", "release", "evidence", "allow-missing", "json"],
    ],
  },
  promote: {
    needs: ["from", "channel", "report", "private-key"],
    takes: ["dir", "platform", "message", "certificate", "key-id", "deployment", "environment", "dry-run", "rollout"],
  },
  artifact: { local: true, needs: [], takes: ["dir"] },
};

/** Whether the command works without a server. */
export const isLocalOta = (positionals) => COMMANDS[positionals[1]]?.local === true;

export const otaUsage = (tr) =>
  [
    "pulso ota enable --endpoint URL --app ID [--certificate certs/certificate.pem --key-id main]",
    "pulso ota publish --endpoint URL --app ID --channel production --private-key ../keys/private-key.pem [--dir dist --project . --platform ios|android --runtime-version VERSION --message TEXT --rollout 5 --dry-run]",
    "pulso ota rollout --endpoint URL --app ID --update UPDATE_ID --percentage 25|--pause|--resume|--cancel",
    "pulso ota list --endpoint URL --app ID [--channel production --platform ios|android --runtime-version VERSION]",
    "pulso ota rollback --endpoint URL --app ID --to UPDATE_ID --private-key ../keys/private-key.pem [--message TEXT --dry-run]",
    "pulso ota disable --endpoint URL --app ID",
    "pulso ota validate --endpoint URL --app ID --channel production [--private-key ../keys/private-key.pem --release RELEASE_ID --commit SHA --evidence DIR --allow-missing CHECKS --json --dir dist --project . --platform ios|android --runtime-version VERSION]",
    "pulso ota promote --endpoint URL --app ID --from preview --channel production --report ota-report.json --private-key ../keys/private-key.pem [--deployment DEPLOYMENT_ID --environment production --message TEXT --rollout 5 --dry-run --dir dist --project . --platform ios|android]",
    "pulso ota artifact [--dir dist --project .]",
    "  " +
      tr(
        "Requires PULSO_API_TOKEN, limited to the app: the ota scope to publish, change rollouts, list, roll back and validate, releases too for validate and promote to use the registry, and manage to enable and disable. artifact needs no token. The private key never leaves this machine.",
        "Requiere PULSO_API_TOKEN, limitado a la app: el alcance ota para publicar, cambiar la distribución, listar, volver atrás y validar, también releases para que validate y promote usen el registro, y manage para activar y desactivar. artifact no necesita token. La clave privada nunca sale de esta máquina.",
      ),
  ].join("\n");

/** Throws the usage unless the command and its flags are complete, before asking the server anything. */
export const checkOta = (positionals, values, tr) => {
  const command = Object.hasOwn(COMMANDS, positionals[1] ?? "") ? COMMANDS[positionals[1]] : null;
  const needs = command && [...(command.local ? [] : REMOTE), ...command.needs];
  if (!command || positionals.length !== 2 || needs.some((name) => !values[name]) || command.isComplete?.(values) === false)
    throw Error(otaUsage(tr));
  const extra = Object.keys(values).find((name) => ![...COMMON, ...needs, ...command.takes].includes(name));
  if (extra) throw Error(tr(`ota ${positionals[1]} does not take --${extra}`, `ota ${positionals[1]} no admite --${extra}`));
  if (values.platform && !["ios", "android"].includes(values.platform))
    throw Error(tr("Expected --platform ios or android", "Se espera --platform ios o android"));
};

const publish = async ({ api, values, project, directory, settings, tr }) => {
  const signer = openSigner({ values, project, withKey: true, tr });
  const updatesUrl = project.updates().url;
  if (updatesUrl !== settings.manifestUrl)
    console.error(
      tr(
        `Warning: updates.url is ${updatesUrl ?? "unset"}, but this app's updates are at ${settings.manifestUrl}. Builds made with this config will not see the update.`,
        `Aviso: updates.url es ${updatesUrl ?? "indefinida"}, pero las actualizaciones de esta app están en ${settings.manifestUrl}. Las builds hechas con esta configuración no la verán.`,
      ),
    );
  const { bundles, files } = readExport({ directory, platform: values.platform, settings, tr });
  const contents = manifestContents({ bundles, project, values });
  const body = rolloutBody(values, tr);
  const { rollouts } = await api("GET", "/active");
  const audiences = contents.map(({ metadata, runtimeVersion }) => ({ ...metadata, runtimeVersion, keyId: signer.keyId }));
  checkRollout({ settings, rollouts, body, audiences, tr });
  const { missing } = await api("POST", "/assets/missing", { hashes: [...files.keys()] });
  if (values["dry-run"]) {
    for (const { metadata, runtimeVersion } of contents)
      console.log(
        tr("Would publish ", "Se publicaría ") +
          `${metadata.platform} ${runtimeVersion} → ${metadata.channel}${body.rollout ? ` (${body.rollout.percentage}%)` : ""}`,
      );
    console.log(
      tr(`Files to upload: ${missing.length} of ${files.size}`, `Archivos por subir: ${missing.length} de ${files.size}`),
    );
    return;
  }
  await uploadMissing({ api, files, missing, tr });
  const { updates } = await api("POST", "/updates", {
    ...(values.message ? { message: values.message } : {}),
    ...body,
    // Signed after the uploads, so createdAt is the time of publication and not of the export.
    updates: contents.map((content) => {
      const manifest = JSON.stringify({ ...newIdentity(), ...content });
      return { manifest, signature: signer.sign(manifest) };
    }),
  });
  for (const update of updates)
    console.log(tr("Published ", "Publicada ") + describeUpdate(update) + describeRollout(update, tr));
};

const rollback = async ({ api, values, project, settings, tr }) => {
  const signer = openSigner({ values, project, withKey: true, tr });
  const source = await api("GET", "/updates/" + encodeURIComponent(values.to));
  // Never sign what the server says without checking it: only content this key already signed can be published again.
  if (!signer.verify(source.manifest, source.signature.sig))
    throw Error(
      tr(
        `Update ${values.to} was not signed with this key, so it cannot be published again. Publish its export instead`,
        `La actualización ${values.to} no se firmó con esta clave, así que no se puede volver a publicar. Publica su export`,
      ),
    );
  const previous = JSON.parse(source.manifest);
  if (previous.id !== values.to)
    throw Error(tr("The server answered with another update", "El servidor respondió con otra actualización"));
  if (["active", "paused"].includes(source.rollout?.status))
    throw Error(
      tr(
        `Update ${values.to} has an open rollout. To offer it to everyone: pulso ota rollout --update ${values.to} --percentage 100`,
        `La actualización ${values.to} tiene una distribución abierta. Para ofrecerla a todos: pulso ota rollout --update ${values.to} --percentage 100`,
      ),
    );
  if (source.current) {
    // Part of the apps may run a newer update, from a rollout that did not end. They only come back with a new one.
    const { channel, platform, runtimeVersion } = source;
    const newest = await api("GET", "/updates?" + new URLSearchParams({ channel, platform, runtimeVersion, limit: "1" }));
    if (newest.updates[0]?.id === values.to)
      throw Error(tr(`Update ${values.to} is already the current one`, `La actualización ${values.to} ya es la actual`));
  }
  // The server may have moved to another public URL since then.
  const moved = (asset) => ({ ...asset, url: settings.assetBaseUrl + asset.url.split("/").at(-1) });
  const manifest = JSON.stringify({
    ...previous,
    ...newIdentity(),
    launchAsset: moved(previous.launchAsset),
    assets: previous.assets.map(moved),
  });
  if (values["dry-run"]) {
    const { metadata, runtimeVersion } = previous;
    console.log(
      tr("Would publish again ", "Se volvería a publicar ") +
        `${metadata.platform} ${runtimeVersion} → ${metadata.channel}: ${values.to}`,
    );
    return;
  }
  const { updates } = await api("POST", "/updates", {
    ...(values.message ? { message: values.message } : {}),
    updates: [{ manifest, signature: signer.sign(manifest), rollbackOf: values.to }],
  });
  for (const update of updates)
    console.log(
      tr("Published ", "Publicada ") + describeUpdate(update) + tr(` (rollback to ${values.to})`, ` (vuelve a ${values.to})`),
    );
};

export const ota = async ({ positionals, values, endpoint, tr }) => {
  const command = positionals[1];
  const project = openProject(values.project, tr);
  const directory = values.dir ?? join(project.path, "dist");
  if (command === "artifact") {
    console.log(openExport(directory, tr).id());
    return;
  }
  const scope = ["enable", "disable"].includes(command) ? "manage" : "ota";
  const api = createApi({ endpoint, app: values.app, base: "/ota", scope, tr });
  if (command === "validate" || command === "promote") {
    const registry = createApi({ endpoint, app: values.app, base: "", scope: "releases", tr });
    const run = { api, registry, values, project, directory, tr };
    if (command === "promote") await promote(run);
    else process.exitCode = await validate(run);
    return;
  }
  const context = { api, values, project, directory, tr };
  switch (command) {
    case "enable": {
      const { certificate, keyId } = openSigner({ values, project, withKey: false, tr });
      // toString() is the certificate alone, even if the file also held a key.
      const { manifestUrl } = await api("PUT", "", { enabled: true, certificate: { keyId, pem: certificate.toString() } });
      console.log(
        tr("OTA updates are on. Build the app with updates.url: ", "OTA activado. Compila la app con updates.url: ") +
          manifestUrl,
      );
      break;
    }
    case "disable":
      await api("PUT", "", { enabled: false });
      console.log(
        tr(
          "OTA updates are off. Apps keep the update they already have.",
          "OTA desactivado. Las apps conservan la actualización que ya tienen.",
        ),
      );
      break;
    case "rollout":
      await rollout(context);
      break;
    case "list": {
      const query = new URLSearchParams();
      for (const [flag, name] of [
        ["channel", "channel"],
        ["platform", "platform"],
        ["runtime-version", "runtimeVersion"],
      ])
        if (values[flag]) query.set(name, values[flag]);
      const { updates } = await api("GET", "/updates?" + query);
      if (updates.length === 0) console.log(tr("No updates", "No hay actualizaciones"));
      for (const u of updates)
        console.log(
          [
            u.current ? "*" : " ",
            new Date(u.createdAt).toISOString(),
            describeUpdate(u) + describeRollout(u, tr),
            ...(u.rollbackOf ? [tr(`(rollback to ${u.rollbackOf})`, `(vuelve a ${u.rollbackOf})`)] : []),
            ...(u.message ? [JSON.stringify(u.message)] : []),
          ].join(" "),
        );
      break;
    }
    default: {
      const settings = await api("GET", "");
      if (!settings.enabled) throw Error(tr("Run pulso ota enable first", "Ejecuta antes pulso ota enable"));
      await (command === "publish" ? publish : rollback)({ ...context, settings });
    }
  }
};
