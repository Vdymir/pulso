// Requests to the admin API of one app, with the token of PULSO_API_TOKEN.

/**
 * `base` goes before every path. Errors carry `remote`, to tell them from what is wrong in the project, and the HTTP
 * `status` when the server answered.
 */
export const createApi = ({ endpoint, app, base, scope, tr }) => {
  const token = process.env.PULSO_API_TOKEN?.trim();
  if (!token) throw Error(tr("Set PULSO_API_TOKEN", "Define PULSO_API_TOKEN"));
  return async (method, path, body) => {
    const binary = body instanceof Uint8Array;
    const response = await fetch(`${endpoint}/api/apps/${encodeURIComponent(app)}${base}${path}`, {
      method,
      redirect: "error",
      headers: {
        authorization: "Bearer " + token,
        ...(body === undefined ? {} : { "content-type": binary ? "application/octet-stream" : "application/json" }),
      },
      ...(body === undefined ? {} : { body: binary ? body : JSON.stringify(body) }),
    }).catch((error) => {
      throw Object.assign(error, { remote: true });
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
    throw Object.assign(
      Error(tr("The server refused the request", "El servidor rechazó la petición") + ` (HTTP ${response.status}): ${reason}`),
      { remote: true, status: response.status },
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

/** Uploads the files that the server lacks. `missing` saves asking when the caller already knows them. */
export const uploadMissing = async ({ api, files, missing, tr }) => {
  const hashes = missing ?? (await api("POST", "/assets/missing", { hashes: [...files.keys()] })).missing;
  await eachInParallel(hashes, (hash) => api("PUT", "/assets/" + hash, files.get(hash).bytes));
  console.log(tr(`Files uploaded: ${hashes.length} of ${files.size}`, `Archivos subidos: ${hashes.length} de ${files.size}`));
};

export const describeUpdate = (u) => `${u.platform} ${u.runtimeVersion} → ${u.channel}: ${u.id}`;
