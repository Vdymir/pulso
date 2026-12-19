const ID_SEGMENT = /^(?:\d+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{16,}|[A-Za-z0-9_-]{24,})$/i;

/** Quita la query y sustituye ids por `:id` para agrupar rutas (`/users/123` → `/users/:id`). */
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
