// One HTTP request of the probe. It opens a new connection each time, so that an old one never answers for a server that
// is gone, never follows a redirect, always verifies certificates and never lets the text of an error out.
import { request as requestHttp } from "node:http";
import { request as requestHttps } from "node:https";

const LOOPBACK = ["localhost", "127.0.0.1", "[::1]"];
export const isLoopback = (url) => LOOPBACK.includes(url.hostname);

/** Why a request got no answer: timeout, dns, tls or connection. */
const reasonOf = (error) => {
  const code = String(error?.code ?? "");
  if (/^(ENOTFOUND|EAI_|ENODATA|EDNS|ESERVFAIL)/.test(code)) return "dns";
  if (/CERT|SSL|TLS|SIGNATURE|ISSUER|EPROTO/.test(code)) return "tls";
  return "connection";
};

/**
 * Answers `{ status, headers, body }`, with a null body when it is longer than `maxBytes`, or `{ failed }` with a reason.
 * `timeoutMs` is for everything, from the name to the last byte.
 */
export const send = ({ url, method = "GET", headers = {}, body, timeoutMs, maxBytes = 65_536 }) =>
  new Promise((resolve) => {
    const target = new URL(url);
    let done = false;
    let request;
    const finish = (result) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(result);
      request?.destroy();
    };
    const timer = setTimeout(() => finish({ failed: "timeout" }), timeoutMs);
    try {
      request = (target.protocol === "https:" ? requestHttps : requestHttp)(
        target,
        {
          method,
          agent: false,
          // Whatever NODE_TLS_REJECT_UNAUTHORIZED says.
          rejectUnauthorized: true,
          headers: { ...headers, ...(body === undefined ? {} : { "content-length": Buffer.byteLength(body) }) },
        },
        (response) => {
          const chunks = [];
          let size = 0;
          const answer = (text) => finish({ status: response.statusCode, headers: response.headers, body: text });
          response.on("data", (chunk) => {
            size += chunk.length;
            if (size > maxBytes) answer(null);
            else chunks.push(chunk);
          });
          response.on("end", () => answer(Buffer.concat(chunks).toString("utf8")));
          response.on("error", (error) => finish({ failed: reasonOf(error) }));
          response.on("aborted", () => finish({ failed: "connection" }));
        },
      );
      request.on("error", (error) => finish({ failed: reasonOf(error) }));
      request.end(body);
    } catch (error) {
      finish({ failed: reasonOf(error) });
    }
  });

export const parseJson = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};
