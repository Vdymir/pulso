// Loads the audit log page by page.
import { useCallback, useEffect, useRef, useState } from "react";
import { api, type AuditEntry, type AuditPage, UnauthorizedError } from "../api.ts";
import { tr } from "../locale.ts";
import { count } from "./text.ts";

export const CATEGORIES: { id: string; label: string; actions: (string | undefined)[] }[] = [
  { id: "all", label: tr("All activity", "Toda la actividad"), actions: [undefined] },
  { id: "auth", label: tr("Sign-in", "Inicio de sesión"), actions: ["auth"] },
  { id: "access", label: tr("Access", "Acceso"), actions: ["member"] },
  { id: "tokens", label: tr("API tokens", "Tokens de API"), actions: ["token"] },
  { id: "apps", label: "Apps", actions: ["app", "ota", "release", "deployment"] },
  { id: "flags", label: "Flags", actions: ["flag"] },
  { id: "issues", label: tr("Issues & feedback", "Incidencias y feedback"), actions: ["issue", "feedback"] },
  { id: "privacy", label: tr("Privacy & user data", "Privacidad y datos de usuarios"), actions: ["privacy", "user"] },
  {
    id: "sourcemaps",
    label: tr("Source maps & debug files", "Source maps y archivos de depuración"),
    actions: ["sourcemap", "debugfile"],
  },
  { id: "denied", label: tr("Denied requests", "Peticiones denegadas"), actions: ["access.denied"] },
];

const PAGE = 50;

/** One action filter of the server. A category with several prefixes merges several of them. */
interface Stream {
  action: string | undefined;
  /** Fetched entries not shown yet. */
  buffer: AuditEntry[];
  before: number | undefined;
  done: boolean;
}

const auditPath = (action: string | undefined, appId: string, before: number | undefined) => {
  const query = new URLSearchParams({ limit: String(PAGE) });
  if (action) query.set("action", action);
  if (appId) query.set("appId", appId);
  if (before !== undefined) query.set("before", String(before));
  return `/api/audit?${query}`;
};

/**
 * Takes up to `n` entries, newest first, across the streams. An entry is only taken once every stream
 * that could hold a newer one has a page loaded, so merged categories stay in order across pages.
 * Entries taken before a failure are returned with the error.
 */
const takeEntries = async (streams: Stream[], appId: string, n: number) => {
  const entries: AuditEntry[] = [];
  try {
    while (entries.length < n) {
      const results = await Promise.allSettled(
        streams
          .filter((s) => !s.buffer.length && !s.done)
          .map(async (s) => {
            const page = await api<AuditPage>(auditPath(s.action, appId, s.before));
            s.buffer.push(...page.entries);
            s.before = page.next ?? undefined;
            s.done = page.next === null;
          }),
      );
      const failed = results.find((r) => r.status === "rejected");
      if (failed) throw failed.reason;
      let newest: Stream | undefined;
      for (const s of streams) {
        const head = s.buffer[0];
        if (head && (!newest || head.at > newest.buffer[0]!.at)) newest = s;
      }
      const entry = newest?.buffer.shift();
      if (!entry) break;
      entries.push(entry);
    }
    return { entries, error: null };
  } catch (error) {
    return { entries, error };
  }
};

interface Feed {
  entries: AuditEntry[];
  more: boolean;
  loading: boolean;
  error: string | null;
  /** Index of the first entry the last "Load more" added, to move focus there. */
  firstNew: number | null;
  announcement: string;
}

export const useAuditFeed = (category: string, appId: string) => {
  const [feed, setFeed] = useState<Feed>({
    entries: [],
    more: false,
    loading: true,
    error: null,
    firstNew: null,
    announcement: "",
  });
  const streams = useRef<Stream[]>([]);
  const generation = useRef(0);
  const busy = useRef(false);

  const load = useCallback(
    async (reset: boolean) => {
      if (busy.current && !reset) return;
      const id = reset ? ++generation.current : generation.current;
      if (reset) {
        const actions = (CATEGORIES.find((c) => c.id === category) ?? CATEGORIES[0]!).actions;
        streams.current = actions.map((action) => ({ action, buffer: [], before: undefined, done: false }));
      }
      busy.current = true;
      setFeed((f) => ({ ...f, loading: true, error: null }));
      const result = await takeEntries(streams.current, appId, PAGE);
      if (id !== generation.current) return;
      busy.current = false;
      const more = streams.current.some((s) => s.buffer.length > 0 || !s.done);
      const error =
        result.error === null || result.error instanceof UnauthorizedError
          ? null
          : result.error instanceof Error
            ? result.error.message
            : tr("Could not load the activity log.", "No se pudo cargar el registro de actividad.");
      setFeed((f) => {
        const entries = reset ? result.entries : [...f.entries, ...result.entries];
        const announcement = reset
          ? entries.length
            ? count(entries.length, ["entry shown", "entries shown"], ["entrada mostrada", "entradas mostradas"])
            : tr("No activity matches these filters", "Ninguna actividad coincide con estos filtros")
          : count(
              result.entries.length,
              ["more entry loaded", "more entries loaded"],
              ["entrada más cargada", "entradas más cargadas"],
            );
        return {
          entries,
          more,
          loading: false,
          error,
          firstNew: !reset && result.entries.length ? f.entries.length : null,
          announcement: error ? "" : announcement,
        };
      });
    },
    [category, appId],
  );

  useEffect(() => {
    void load(true);
  }, [load]);

  return { ...feed, refresh: () => void load(true), loadMore: () => void load(false) };
};
