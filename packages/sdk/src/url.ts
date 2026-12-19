const ID_SEGMENT = /^(?:\d+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{16,}|[A-Za-z0-9_-]{24,})$/i;

/** Remove the query string and replace identifiers with `:id` to group routes. */
export const normalizeUrl = (raw: string): { host: string; path: string } => {
  try {
    const u = new URL(raw, "http://relative.invalid");
    const path = u.pathname
      .split("/")
      .map((s) => (ID_SEGMENT.test(s) ? ":id" : s))
      .join("/");
    return { host: u.host === "relative.invalid" ? "" : u.host, path: path.slice(0, 200) };
  } catch {
    return { host: "", path: "[invalid]" };
  }
};
