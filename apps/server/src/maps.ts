import { SourceMap } from "node:module";
import { parse, type DB } from "./db.ts";

export function symbolicate(db: DB, app: string, error: Record<string, unknown>) {
  if (typeof error.stack !== "string") return null;
  const release = parse<{ updateId?: string }>(error.tags)?.updateId || error.app_version;
  if (typeof release !== "string" || typeof error.platform !== "string") return error.stack;
  const platform = error.platform;
  const cache = new Map<string, SourceMap | null>();
  const lookup = db.prepare("SELECT payload FROM source_maps WHERE app_id=? AND release=? AND platform=? AND file=?");
  return error.stack.replace(/([^\s()@]+):(\d+):(\d+)/g, (frame, path: string, line: string, column: string) => {
    try {
      const file = path.split(/[?#]/)[0]!.split("/").pop()!;
      if (!cache.has(file)) {
        const row = lookup.get(app, release, platform, file);
        cache.set(file, row ? new SourceMap(JSON.parse(String(row.payload))) : null);
      }
      const entry = cache.get(file)?.findEntry(Number(line) - 1, Number(column) - 1);
      if (!entry || !("originalSource" in entry) || !entry.originalSource) return frame;
      return entry.originalSource + ":" + (entry.originalLine + 1) + ":" + (entry.originalColumn + 1);
    } catch {
      return frame;
    }
  });
}
