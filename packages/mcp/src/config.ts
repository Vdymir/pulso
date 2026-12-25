export const DEFAULT_URL = "http://localhost:4318";

export interface ServerOptions {
  /** Pulso server base URL. https, or http for localhost only. Defaults to http://localhost:4318. */
  url?: string;
  /** Optional API token (pat_…) with the read scope. When set, the read-only data tools are registered. */
  apiToken?: string;
  /** @deprecated Use apiToken with a read-scoped token. ADMIN_TOKEN still works but grants full access. */
  adminToken?: string;
  /**
   * Registers the write tools (create a draft survey, stop a survey). Off by default. Needs apiToken with the write
   * scope: writes are never offered with the deprecated admin token.
   */
  allowWrites?: boolean;
  /** Injected for tests. Defaults to the global fetch. */
  fetch?: typeof fetch;
}

export const TOKEN_ENV = "PULSO_API_TOKEN";
export const LEGACY_TOKEN_ENV = "PULSO_ADMIN_TOKEN";
export const WRITES_ENV = "PULSO_MCP_WRITES";

/**
 * Picks the credential from the environment: PULSO_API_TOKEN, or the deprecated PULSO_ADMIN_TOKEN, and whether
 * PULSO_MCP_WRITES=1 opts in to the write tools. Returns a warning for stderr when the deprecated variable is used
 * or ignored, or when writes are requested without an API token.
 */
export function credentialsFromEnv(
  env: Record<string, string | undefined>,
): Pick<ServerOptions, "apiToken" | "adminToken" | "allowWrites"> & { warning?: string } {
  const apiToken = env[TOKEN_ENV]?.trim() || undefined;
  const adminToken = env[LEGACY_TOKEN_ENV]?.trim() || undefined;
  const writes = ["1", "true"].includes(env[WRITES_ENV]?.trim().toLowerCase() ?? "");
  const warnings: string[] = [];
  let credentials: Pick<ServerOptions, "apiToken" | "adminToken"> = {};
  if (apiToken) {
    credentials = { apiToken };
    if (adminToken) warnings.push(`${LEGACY_TOKEN_ENV} is ignored because ${TOKEN_ENV} is set. Remove it.`);
  } else if (adminToken) {
    credentials = { adminToken };
    warnings.push(
      `${LEGACY_TOKEN_ENV} is deprecated and grants full access. Create an API token with only the read scope ` +
        `(dashboard → Access) and set it as ${TOKEN_ENV}.`,
    );
  }
  if (writes && !apiToken) warnings.push(`${WRITES_ENV} is ignored: write tools need ${TOKEN_ENV} with the write scope.`);
  return {
    ...credentials,
    ...(writes && apiToken ? { allowWrites: true } : {}),
    ...(warnings.length ? { warning: warnings.join(" ") } : {}),
  };
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Returns the normalized base URL or throws if it is not https (or http on localhost). */
export function resolveBaseUrl(raw: string = DEFAULT_URL): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("PULSO_URL is not a valid URL");
  }
  if (url.username || url.password) throw new Error("PULSO_URL must not contain credentials");
  if (url.protocol !== "https:" && !(url.protocol === "http:" && LOCAL_HOSTS.has(url.hostname)))
    throw new Error("PULSO_URL must use https (http is only allowed for localhost)");
  return (url.origin + url.pathname).replace(/\/+$/, "");
}
