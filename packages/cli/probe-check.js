// What one look at Pulso says. A failure only counts when something else answers at that moment: without it, the probe
// cannot tell an outage of Pulso from one of its own network.
import { parseJson, send } from "./probe-http.js";

/** Why Pulso is not well. The server knows the same list (apps/server/src/probe-schemas.ts). */
export const REASONS = ["timeout", "connection", "dns", "tls", "http_error", "redirect", "not_pulso", "database", "background"];

const HEADERS = { "user-agent": "Pulso-Probe/1", accept: "application/json", "cache-control": "no-cache" };

/** Whether any of the controls answers. Any status is enough: a verified certificate already proves who answered. */
const hasNetwork = async (controls, timeoutMs) => {
  const answers = controls.map(async (url) => {
    const answer = await send({ url, headers: { "user-agent": HEADERS["user-agent"] }, timeoutMs, maxBytes: 0 });
    if (answer.failed) throw Error(answer.failed);
  });
  return Promise.any(answers).then(
    () => true,
    () => false,
  );
};

const read = (answer) => {
  if (answer.failed) return { type: "down", reason: answer.failed, status: null };
  const { status } = answer;
  const said = answer.body === null ? null : parseJson(answer.body);
  if (status === 200 && said?.ok === true)
    return said.background === "stalled"
      ? { type: "stalled", reason: "background", status, own: true }
      : { type: "ok", reason: null, status, own: true };
  if (status === 503 && said?.ok === false) return { type: "down", reason: "database", status, own: true };
  if (status >= 300 && status < 400) return { type: "down", reason: "redirect", status };
  return { type: "down", reason: status >= 500 ? "http_error" : "not_pulso", status };
};

/**
 * Looks once. `type` is `ok`, `down`, `stalled` (Pulso answers, but its alerts or monitors stopped) or `unknown` (the
 * probe has no network).
 */
export const look = async ({ endpoint, controls, timeoutMs }) => {
  const { own, ...result } = read(await send({ url: `${endpoint}/health?background=1`, headers: HEADERS, timeoutMs }));
  // Only Pulso gives those answers, so the network works.
  if (own || (await hasNetwork(controls, timeoutMs))) return result;
  return { type: "unknown", reason: result.reason, status: result.status };
};
