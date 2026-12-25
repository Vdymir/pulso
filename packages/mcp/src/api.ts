import { z } from "zod";
import { errorMessage, text } from "./result.ts";

export const app = (appId: string) => `/apps/${encodeURIComponent(appId)}`;
export const appId = z.string().min(1).max(100).describe("App ID from pulso_list_apps");
export const id = (what: string) => z.string().min(1).max(100).describe(what);
export const surveyId = id("Survey ID from pulso_list_surveys");

/**
 * Client of the dashboard API. Read tools issue GET to a fixed allowlist of routes, plus one read-only POST: the
 * tracking plan check, whose plan travels in the body. Write tools exist only with an explicit opt-in (allowWrites +
 * an API token) and reach exactly two routes: create a draft survey and stop a survey.
 */
export const createApi = ({
  base,
  token,
  tokenEnv,
  redact,
  doFetch,
}: {
  base: string;
  token: string;
  tokenEnv: string;
  redact: (value: string) => string;
  doFetch: typeof fetch;
}) => {
  const hints: Record<number, string> = {
    401: ` (check ${tokenEnv}: the token is wrong, expired or revoked)`,
    404: " (unknown app or ID, or the token is limited to other apps)",
    413: " (the request body is too large)",
  };
  /** The scope a route needs, which is not the method: the plan check is a POST that only reads. */
  type Scope = "read" | "write";
  type Query = Record<string, string | number | undefined>;
  const call = async (
    scope: Scope,
    method: "GET" | "POST",
    path: string,
    query: Query = {},
    body?: unknown,
    map = (data: unknown) => data,
  ) => {
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) if (v !== undefined) params.set(k, String(v));
    const qs = params.size ? `?${params}` : "";
    try {
      const res = await doFetch(`${base}/api${path}${qs}`, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          accept: "application/json",
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        redirect: "error", // a redirect could forward the Authorization header to another host
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) {
        // Validation and conflict messages (400, 409, 422) say what to fix; they never contain the token.
        const detail = (await res.json().catch(() => null)) as { error?: unknown; detail?: unknown } | null;
        const reason = [detail?.error, detail?.detail].filter((x) => typeof x === "string" && x).join(": ");
        const hint = res.status === 403 ? ` (the token lacks the ${scope} scope)` : (hints[res.status] ?? "");
        return text(
          redact(`Pulso returned HTTP ${res.status} for ${method} /api${path}${hint}${reason ? `: ${reason}` : ""}`),
          true,
        );
      }
      return text(redact(JSON.stringify(map(await res.json()), null, 2)));
    } catch (error) {
      return text(redact(`Could not ${scope === "read" ? "read" : "call"} /api${path} on ${base}: ${errorMessage(error)}`), true);
    }
  };
  const get = (path: string, query: Query = {}, map?: (data: unknown) => unknown) =>
    call("read", "GET", path, query, undefined, map);
  return { call, get };
};

export type Api = ReturnType<typeof createApi>;
