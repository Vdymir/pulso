// The logs that match, the newest first, and the older ones when somebody asks for them.
import { useEffect, useRef, useState } from "react";
import { api, type BackendLog, type BackendLogList } from "../../api.ts";
import { counted, date } from "../../format.ts";
import { useApi } from "../../hooks.ts";
import { Level } from "../../level.tsx";
import { locale, tr } from "../../locale.ts";
import { clock } from "../../preferences.ts";
import { Facts, Loading, Section } from "../../section.tsx";
import { traceLink } from "./backend-text.ts";
import { Failed } from "./controls.tsx";
import { levelName, type LogFilters, logsLink, urgencyOf } from "./log-text.ts";

/** With seconds, because many logs come in the same minute. */
const timeOf = (at: number) =>
  new Date(at).toLocaleString(locale, {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    ...clock(),
  });
const TIME_SOURCES: Record<BackendLog["timeSource"], string | null> = {
  log: null,
  observed: tr("When it was collected: it had no valid time", "Cuando se recogió: no traía una hora válida"),
  received: tr("When it arrived: it had no valid time", "Cuando llegó: no traía una hora válida"),
};
/** What to call a log without a text. */
export const titleOf = ({ message, event, errorType }: Pick<BackendLog, "message" | "event" | "errorType">) =>
  message ?? event ?? errorType ?? tr("(without text)", "(sin texto)");

const Log = ({ appId, log, onSimilar }: { appId: string; log: BackendLog; onSimilar: ((group: string) => void) | null }) => {
  const source = TIME_SOURCES[log.timeSource];
  const facts: [string, string | null][] = [
    [tr("Date", "Fecha"), date(log.at)],
    [tr("About the time", "Sobre la hora"), source],
    [tr("Environment", "Entorno"), log.environment],
    [tr("Version", "Versión"), log.version],
    ["Logger", log.logger],
    [tr("Event", "Evento"), log.event],
    [tr("Type of error", "Tipo de error"), log.errorType],
  ];
  return (
    <li>
      <details>
        <summary>
          <time dateTime={new Date(log.at).toISOString()}>{timeOf(log.at)}</time>{" "}
          <Level level={urgencyOf(log.level)}>{levelName(log.level)}</Level> <span className="sub">{log.service}</span>{" "}
          <span className="log-message">{titleOf(log)}</span>
        </summary>
        <Facts items={facts.flatMap(([label, value]) => (value === null ? [] : [{ label, value }]))} />
        {log.messageKind === "template" && (
          <p className="muted">
            {tr("Its numbers, IDs and values were not stored.", "Sus números, identificadores y valores no se guardaron.")}
          </p>
        )}
        <p className="log-links">
          {log.traceId !== null && (
            <a href={traceLink(appId, log.traceId)} aria-label={tr("Trace of this log", "Traza de este registro")}>
              {tr("Its trace", "Su traza")}
            </a>
          )}
          {log.traceId !== null && (
            <a href={logsLink(appId, { trace: log.traceId })}>{tr("Logs of the same trace", "Registros de la misma traza")}</a>
          )}
          {onSimilar && (
            <button type="button" onClick={() => onSimilar(log.group)}>
              {tr("Similar logs", "Registros parecidos")}
            </button>
          )}
        </p>
      </details>
    </li>
  );
};

/** Give it the question as its `key`, so that another one begins again. */
export const LogList = ({
  appId,
  path,
  filters,
  retentionDays,
  onSimilar,
}: {
  appId: string;
  path: string;
  filters: LogFilters;
  retentionDays: number;
  onSimilar: (group: string) => void;
}) => {
  const first = useApi<BackendLogList>(path);
  const [older, setOlder] = useState<BackendLogList[]>([]);
  const [asking, setAsking] = useState<"no" | "yes" | "failed">("no");
  const list = useRef<HTMLOListElement>(null);
  const shown = useRef(true);
  useEffect(() => {
    shown.current = true;
    return () => void (shown.current = false);
  }, []);
  const pages = first.data ? [first.data, ...older] : [];
  const last = pages.at(-1);
  const logs = pages.flatMap((page) => page.logs);
  const more = async () => {
    if (!last?.next || asking === "yes") return;
    setAsking("yes");
    try {
      const next = await api<BackendLogList>(`${path}${path.includes("?") ? "&" : "?"}cursor=${last.next}`);
      if (!shown.current) return;
      setOlder((pages) => [...pages, next]);
      setAsking("no");
      // The button may go away, and whoever uses the keyboard goes on from the first of the new ones.
      if (next.logs.length > 0)
        requestAnimationFrame(() => list.current?.querySelectorAll<HTMLElement>("summary")[logs.length]?.focus());
    } catch {
      if (shown.current) setAsking("failed");
    }
  };
  return (
    <Section
      title={tr("Logs", "Registros")}
      note={tr("The newest first. Open one to see the rest of it", "Los más recientes primero. Abre uno para ver el resto")}
      className={first.loading ? "loading" : undefined}
    >
      {first.error && <Failed error={first.error} retry={first.reload} />}
      {!last ? (
        !first.error && <Loading rows={5} />
      ) : (
        <>
          <ol className="log-list" ref={list}>
            {logs.map((log) => (
              <Log key={log.id} appId={appId} log={log} onSimilar={filters.group ? null : onSimilar} />
            ))}
          </ol>
          {last.next === null && logs.length === 0 && (
            <p className="empty">
              {tr("No logs match these filters.", "Ningún registro cumple estos filtros.")}{" "}
              {tr(
                `They are kept for ${counted(retentionDays, "day", "days")}, and only from the level that each credential stores.`,
                `Se conservan ${counted(retentionDays, "día", "días")}, y solo desde el nivel que guarda cada credencial.`,
              )}
            </p>
          )}
          {last.searchedFrom !== null && (
            <p className="notice" role="status">
              {tr(
                `There are too many logs to read them all at once. This looked at the ones from ${timeOf(last.searchedFrom)} on.`,
                `Hay demasiados registros para leerlos todos de una vez. Se han mirado los posteriores al ${timeOf(last.searchedFrom)}.`,
              )}
            </p>
          )}
          {asking === "failed" && (
            <p role="alert">{tr("The older logs could not be loaded.", "No se pudieron cargar los registros anteriores.")}</p>
          )}
          {last.next !== null && (
            <button type="button" disabled={asking === "yes"} onClick={() => void more()}>
              {last.searchedFrom === null
                ? tr("Older logs", "Registros anteriores")
                : tr("Go on looking further back", "Seguir buscando más atrás")}
            </button>
          )}
        </>
      )}
    </Section>
  );
};
