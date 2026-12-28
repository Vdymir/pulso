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
