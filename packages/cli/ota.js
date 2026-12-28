// pulso ota: publishes Expo exports to the app's own Pulso server for the stock expo-updates client.
import { join } from "node:path";
import { newIdentity, openProject, openSigner, readExport } from "./ota-build.js";

const COMMON = ["endpoint", "app", "lang", "project"];
/** The flags each command takes. The ones in `needs` are required. */
const COMMANDS = {
  enable: { needs: [], takes: ["certificate", "key-id"] },
  disable: { needs: [], takes: [] },
  publish: {
    needs: ["channel", "private-key"],
    takes: ["dir", "platform", "runtime-version", "message", "certificate", "key-id", "dry-run"],
  },
  list: { needs: [], takes: ["channel", "platform", "runtime-version"] },
  rollback: { needs: ["to", "private-key"], takes: ["message", "certificate", "key-id", "dry-run"] },
};

export const otaUsage = (tr) =>
  [
    "pulso ota enable --endpoint URL --app ID [--certificate certs/certificate.pem --key-id main]",
    "pulso ota publish --endpoint URL --app ID --channel production --private-key ../keys/private-key.pem [--dir dist --project . --platform ios|android --runtime-version VERSION --message TEXT --dry-run]",
    "pulso ota list --endpoint URL --app ID [--channel production --platform ios|android --runtime-version VERSION]",
    "pulso ota rollback --endpoint URL --app ID --to UPDATE_ID --private-key ../keys/private-key.pem [--message TEXT --dry-run]",
    "pulso ota disable --endpoint URL --app ID",
    "  " +
      tr(
        "Requires PULSO_API_TOKEN, limited to the app: the ota scope to publish, list and roll back, and manage to enable and disable. The private key never leaves this machine.",
        "Requiere PULSO_API_TOKEN, limitado a la app: el alcance ota para publicar, listar y volver atrás, y manage para activar y desactivar. La clave privada nunca sale de esta máquina.",
      ),
  ].join("\n");

/** Throws the usage unless the command and its flags are complete, before asking the server anything. */
export const checkOta = (positionals, values, tr) => {
  const command = Object.hasOwn(COMMANDS, positionals[1] ?? "") ? COMMANDS[positionals[1]] : null;
  if (!command || positionals.length !== 2 || ["endpoint", "app", ...command.needs].some((name) => !values[name]))
    throw Error(otaUsage(tr));
  const extra = Object.keys(values).find((name) => ![...COMMON, ...command.needs, ...command.takes].includes(name));
  if (extra) throw Error(tr(`ota ${positionals[1]} does not take --${extra}`, `ota ${positionals[1]} no admite --${extra}`));
  if (values.platform && !["ios", "android"].includes(values.platform))
    throw Error(tr("Expected --platform ios or android", "Se espera --platform ios o android"));
};

const createApi = ({ endpoint, app, command, tr }) => {
  const scope = ["enable", "disable"].includes(command) ? "manage" : "ota";
  const token = process.env.PULSO_API_TOKEN?.trim();
  if (!token) throw Error(tr("Set PULSO_API_TOKEN", "Define PULSO_API_TOKEN"));
  return async (method, path, body) => {
    const binary = body instanceof Uint8Array;
    const response = await fetch(`${endpoint}/api/apps/${encodeURIComponent(app)}/ota${path}`, {
      method,
      redirect: "error",
      headers: {
        authorization: "Bearer " + token,
        ...(body === undefined ? {} : { "content-type": binary ? "application/octet-stream" : "application/json" }),
      },
      ...(body === undefined ? {} : { body: binary ? body : JSON.stringify(body) }),
    });
    const answer = await response.json().catch(() => null);
    if (response.ok) return answer;
    const reason =
      {
        401: tr("PULSO_API_TOKEN is wrong, expired or revoked", "PULSO_API_TOKEN es incorrecto, caducó o fue revocado"),
        403: tr(`the token lacks the ${scope} scope`, `al token le falta el alcance ${scope}`),
        413: tr("the file is too large", "el archivo es demasiado grande"),
      }[response.status] ??
      answer?.error ??
      "";
    throw Error(
      tr("The server refused the request", "El servidor rechazó la petición") + ` (HTTP ${response.status}): ${reason}`,
    );
  };
};

/** Runs `work` over the items, four at a time, and stops starting new ones after a failure. */
const eachInParallel = async (items, work) => {
  const queue = [...items];
  const worker = async () => {
    for (let item = queue.shift(); item !== undefined; item = queue.shift()) {
      try {
        await work(item);
      } catch (error) {
        queue.length = 0;
        throw error;
      }
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
};

const describe = (u) => `${u.platform} ${u.runtimeVersion} → ${u.channel}: ${u.id}`;

const publish = async ({ api, values, project, settings, tr }) => {
  const signer = openSigner({ values, project, withKey: true, tr });
  const updatesUrl = project.updates().url;
  if (updatesUrl !== settings.manifestUrl)
    console.error(
      tr(
        `Warning: updates.url is ${updatesUrl ?? "unset"}, but this app's updates are at ${settings.manifestUrl}. Builds made with this config will not see the update.`,
        `Aviso: updates.url es ${updatesUrl ?? "indefinida"}, pero las actualizaciones de esta app están en ${settings.manifestUrl}. Las builds hechas con esta configuración no la verán.`,
      ),
    );
  const { bundles, files } = readExport({
    directory: values.dir ?? join(project.path, "dist"),
    platform: values.platform,
    settings,
    tr,
  });
  const expoClient = project.publicConfig();
  const contents = bundles.map(({ platform, launchAsset, assets }) => ({
    runtimeVersion: values["runtime-version"] ?? project.runtimeVersion(platform),
    launchAsset,
    assets,
    metadata: { channel: values.channel, platform },
    // expo-constants reads the app config from here once the update runs.
    extra: { expoClient },
  }));
  const { missing } = await api("POST", "/assets/missing", { hashes: [...files.keys()] });
  if (values["dry-run"]) {
    for (const { metadata, runtimeVersion } of contents)
      console.log(tr("Would publish ", "Se publicaría ") + `${metadata.platform} ${runtimeVersion} → ${metadata.channel}`);
    console.log(
      tr(`Files to upload: ${missing.length} of ${files.size}`, `Archivos por subir: ${missing.length} de ${files.size}`),
    );
    return;
  }
  await eachInParallel(missing, (hash) => api("PUT", "/assets/" + hash, files.get(hash).bytes));
  console.log(tr(`Files uploaded: ${missing.length} of ${files.size}`, `Archivos subidos: ${missing.length} de ${files.size}`));
  const { updates } = await api("POST", "/updates", {
    ...(values.message ? { message: values.message } : {}),
    // Signed after the uploads, so createdAt is the time of publication and not of the export.
    updates: contents.map((content) => {
      const manifest = JSON.stringify({ ...newIdentity(), ...content });
      return { manifest, signature: signer.sign(manifest) };
    }),
  });
  for (const update of updates) console.log(tr("Published ", "Publicada ") + describe(update));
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
  if (source.current)
    throw Error(tr(`Update ${values.to} is already the current one`, `La actualización ${values.to} ya es la actual`));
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
      tr("Published ", "Publicada ") + describe(update) + tr(` (rollback to ${values.to})`, ` (vuelve a ${values.to})`),
    );
};

export const ota = async ({ positionals, values, endpoint, tr }) => {
  const api = createApi({ endpoint, app: values.app, command: positionals[1], tr });
  const project = openProject(values.project, tr);
  const context = { api, values, project, tr };
  switch (positionals[1]) {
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
            describe(u),
            ...(u.rollbackOf ? [tr(`(rollback to ${u.rollbackOf})`, `(vuelve a ${u.rollbackOf})`)] : []),
            ...(u.message ? [JSON.stringify(u.message)] : []),
          ].join(" "),
        );
      break;
    }
    default: {
      const settings = await api("GET", "");
      if (!settings.enabled) throw Error(tr("Run pulso ota enable first", "Ejecuta antes pulso ota enable"));
      await (positionals[1] === "publish" ? publish : rollback)({ ...context, settings });
    }
  }
};
