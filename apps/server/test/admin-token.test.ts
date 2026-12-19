import { describe, expect, it } from "bun:test";
import { resolveAdminToken } from "../src/admin-token.ts";

const SECRET = "adm_s3cret-value";
const missing = Object.assign(new Error("ENOENT: no such file or directory"), { code: "ENOENT" });

const resolve = (env: Record<string, string | undefined>, files: Record<string, string> = {}) =>
  resolveAdminToken({
    env,
    readFile: (path) => {
      const content = files[path];
      if (content === undefined) throw missing;
      return content;
    },
    generate: () => "adm_generated",
  });

const errorOf = (run: () => unknown): Error => {
  try {
    run();
  } catch (error) {
    return error as Error;
  }
  throw new Error("expected an error");
};

describe("resolveAdminToken", () => {
  it("uses ADMIN_TOKEN", () => {
    expect(resolve({ ADMIN_TOKEN: SECRET, NODE_ENV: "production" })).toEqual({ token: SECRET, source: "env" });
  });

  it("reads ADMIN_TOKEN_FILE and drops trailing newlines", () => {
    expect(resolve({ ADMIN_TOKEN_FILE: "/run/secrets/admin" }, { "/run/secrets/admin": `${SECRET}\n` })).toEqual({
      token: SECRET,
      source: "file",
    });
    expect(resolve({ ADMIN_TOKEN_FILE: "/s" }, { "/s": `${SECRET}\r\n` }).token).toBe(SECRET);
  });

  it("treats an empty ADMIN_TOKEN as unset when a file is configured", () => {
    expect(resolve({ ADMIN_TOKEN: "", ADMIN_TOKEN_FILE: "/s" }, { "/s": SECRET }).token).toBe(SECRET);
  });

  it("rejects both sources without leaking either value", () => {
    const error = errorOf(() => resolve({ ADMIN_TOKEN: SECRET, ADMIN_TOKEN_FILE: "/s" }, { "/s": "adm_other" }));
    expect(error.message).toBe("Set only one of ADMIN_TOKEN or ADMIN_TOKEN_FILE");
    expect(error.message).not.toContain(SECRET);
    expect(error.message).not.toContain("adm_other");
  });

  it("rejects a missing file", () => {
    expect(errorOf(() => resolve({ ADMIN_TOKEN_FILE: "/nope" })).message).toBe("Cannot read ADMIN_TOKEN_FILE at /nope (ENOENT)");
  });

  it("rejects a blank file without echoing its content", () => {
    for (const content of ["", "\n", "  \r\n"]) {
      expect(errorOf(() => resolve({ ADMIN_TOKEN_FILE: "/s" }, { "/s": content })).message).toBe(
        "ADMIN_TOKEN_FILE at /s is empty",
      );
    }
  });

  it("falls back to a temporary token outside production", () => {
    expect(resolve({})).toEqual({ token: "adm_generated", source: "temporary" });
    expect(resolve({ ADMIN_TOKEN: "", ADMIN_TOKEN_FILE: "  " })).toEqual({ token: "adm_generated", source: "temporary" });
  });

  it("rejects whitespace-only credentials", () => {
    expect(errorOf(() => resolve({ ADMIN_TOKEN: "   " })).message).toBe("ADMIN_TOKEN is blank");
  });

  it("requires a source in production", () => {
    expect(errorOf(() => resolve({ NODE_ENV: "production" })).message).toBe("Missing ADMIN_TOKEN or ADMIN_TOKEN_FILE");
  });
});
