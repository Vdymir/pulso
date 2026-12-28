import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { errorMessage, text } from "./result.ts";

export const app = (appId: string) => `/apps/${encodeURIComponent(appId)}`;
export const appId = z.string().min(1).max(100).describe("App ID from pulso_list_apps");
export const id = (what: string) => z.string().min(1).max(100).describe(what);
export const surveyId = id("Survey ID from pulso_list_surveys");
export const days = z.number().int().min(1).max(365).optional().describe("UTC days to include, default 30");
export const readOnly = { readOnlyHint: true, openWorldHint: true } as const;

/** The `max` items with the highest value in their original order, and how many were left out. */
export const largest = <T>(items: T[], max: number, value: (item: T) => number) => {
  const kept = new Set([...items].sort((a, b) => value(b) - value(a)).slice(0, max));
  return { kept: items.filter((item) => kept.has(item)), omitted: items.length - kept.size };
};

/**
 * Client of the dashboard API. Read tools issue GET to a fixed allowlist of routes, plus the POSTs that only read
 * because their definition travels in the body: the tracking plan check, funnels and paths. Write tools exist only with an explicit opt-in (allowWrites +
 * an API token) and reach exactly three routes: create a draft survey, stop a survey and report an attempt to fix an issue.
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
  /** The scope a route needs, which is not the method: a funnel is a POST that only reads. */
  type Scope = "read" | "write";
  type Query = Record<string, string | number | undefined>;
  type Options = { map?: (data: unknown) => unknown; timeoutMs?: number };
  /** What a route answered, or the result that tells the agent why it did not. */
  type Answer = { data?: unknown; failure?: CallToolResult };
  const request = async (
    scope: Scope,
    method: "GET" | "POST" | "PATCH",
    path: string,
    query: Query = {},
    body?: unknown,
    { map = (data) => data, timeoutMs = 15_000 }: Options = {},
  ): Promise<Answer> => {
    // URLs resolve these, so an ID could lead to a route outside the allowlist.
    if (path.split("/").some((segment) => segment === "." || segment === "..")) return { failure: text("Invalid ID", true) };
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
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) {
        // Validation and conflict messages (400, 409, 422) say what to fix; they never contain the token.
        const detail = (await res.json().catch(() => null)) as { error?: unknown; detail?: unknown } | null;
        const reason = [detail?.error, detail?.detail].filter((x) => typeof x === "string" && x).join(": ");
        const hint = res.status === 403 ? ` (the token lacks the ${scope} scope)` : (hints[res.status] ?? "");
        const message = `Pulso returned HTTP ${res.status} for ${method} /api${path}${hint}${reason ? `: ${reason}` : ""}`;
        return { failure: text(redact(message), true) };
      }
      return { data: map(await res.json()) };
    } catch (error) {
      const message = `Could not ${scope === "read" ? "read" : "call"} /api${path} on ${base}: ${errorMessage(error)}`;
      return { failure: text(redact(message), true) };
    }
  };
  /** Compact: indentation nearly doubles the tokens of a daily series and tells the agent nothing. */
  const compact = (value: unknown) => text(redact(JSON.stringify(value)));
  const call = async (...args: Parameters<typeof request>) => {
    const { failure, data } = await request(...args);
    return failure ?? compact(data);
  };
  const get = (path: string, query: Query = {}, options?: Options) => call("read", "GET", path, query, undefined, options);
  /** For tools that put together the answers of several routes, or cut them to size. */
  const read = (path: string, query: Query = {}, options?: Options) => request("read", "GET", path, query, undefined, options);
  return { call, get, read, compact };
};

export type Api = ReturnType<typeof createApi>;
