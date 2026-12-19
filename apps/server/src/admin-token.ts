// Resolves the dashboard admin token from the environment without ever putting it in an error message.

export interface AdminTokenSources {
  readonly env: Readonly<Record<string, string | undefined>>;
  /** Reads a file as UTF-8 text; throws when it cannot. */
  readonly readFile: (path: string) => string;
  /** Creates a temporary token when no source is configured outside production. */
  readonly generate: () => string;
}

export interface ResolvedAdminToken {
  readonly token: string;
  readonly source: "env" | "file" | "temporary";
}

/**
 * Picks the admin token from `ADMIN_TOKEN` or `ADMIN_TOKEN_FILE` (for Docker or Kubernetes secrets).
 * Setting both is rejected so a stale value never wins silently. A configured file must exist and hold a
 * nonblank token; trailing newlines are dropped. Without either source, production fails and other
 * environments get a temporary token.
 */
export const resolveAdminToken = ({ env, readFile, generate }: AdminTokenSources): ResolvedAdminToken => {
  const direct = env.ADMIN_TOKEN;
  const filePath = env.ADMIN_TOKEN_FILE?.trim();
  if (filePath) {
    if (direct) throw new Error("Set only one of ADMIN_TOKEN or ADMIN_TOKEN_FILE");
    let content: string;
    try {
      content = readFile(filePath);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      throw new Error(`Cannot read ADMIN_TOKEN_FILE at ${filePath}${code ? ` (${code})` : ""}`, { cause: error });
    }
    const token = content.replace(/[\r\n]+$/, "");
    if (!token.trim()) throw new Error(`ADMIN_TOKEN_FILE at ${filePath} is empty`);
    return { token, source: "file" };
  }
  if (direct && !direct.trim()) throw new Error("ADMIN_TOKEN is blank");
  if (direct) return { token: direct, source: "env" };
  if (env.NODE_ENV === "production") throw new Error("Missing ADMIN_TOKEN or ADMIN_TOKEN_FILE");
  return { token: generate(), source: "temporary" };
};
