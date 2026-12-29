// The logs that backends send with OpenTelemetry (protocol/backend-logs.md): which messages there are, and a search. The
// address of the page has the filters, so that a service, an incident or a trace can link to its own.
import { useEffect, useMemo, useState } from "react";
import type { BackendLogGroups, BackendLogTelemetry, BackendTelemetry, LogLevel } from "../../api.ts";
import { DataTable } from "../../charts.tsx";
import { ago, date, int } from "../../format.ts";
import { useApi } from "../../hooks.ts";
import { Level } from "../../level.tsx";
import { tr } from "../../locale.ts";
import { Loading, Section } from "../../section.tsx";
import { useAccess } from "../../session.tsx";
import { BackendCredentials } from "./BackendCredentials.tsx";
import { tracesLink } from "./backend-text.ts";
import { Choice, Failed, When } from "./controls.tsx";
import { LogList, titleOf } from "./LogList.tsx";
import { LogReception } from "./LogReception.tsx";
import {
  atLeast,
  LEVELS,
  levelName,
  LOG_HOURS,
  type LogFilters,
  logQuestions,
  logsLink,
  readLogFilters,
  urgencyOf,
} from "./log-text.ts";

const FilterBar = ({
  filters,
  telemetry,
  onChange,
}: {
  filters: LogFilters;
  telemetry: BackendLogTelemetry;
  onChange: (change: Partial<LogFilters>) => void;
}) => {
  const [text, setText] = useState(filters.text);
  useEffect(() => setText(filters.text), [filters.text]);
  const of = telemetry.sources.filter((s) => !filters.environment || s.environment === filters.environment);
  return (
    <form
      className="monitor-fields"
      role="search"
      aria-label={tr("Search logs", "Buscar registros")}
      onSubmit={(e) => {
        e.preventDefault();
        onChange({ text: text.trim() });
      }}
    >
      <label className="field">
        <span>{tr("Text", "Texto")}</span>
        <input type="search" maxLength={100} value={text} onChange={(e) => setText(e.target.value)} />
        <small>{tr("All the words, in any order. No patterns.", "Todas las palabras, en cualquier orden. Sin patrones.")}</small>
      </label>
      <label className="field">
        <span>{tr("Level", "Nivel")}</span>
        <select value={filters.level} onChange={(e) => onChange({ level: e.target.value })}>
          <option value="">{tr("All", "Todos")}</option>
          {LEVELS.map((level: LogLevel) => (
            <option key={level} value={level}>
              {atLeast(level)}
            </option>
          ))}
        </select>
      </label>
      <Choice
        label={tr("Environment", "Entorno")}
        all={tr("All", "Todos")}
        value={filters.environment}
        options={telemetry.sources.map((s) => s.environment)}
        onChange={(environment) => onChange({ environment, service: "", group: "" })}
      />
      <Choice
        label={tr("Service", "Servicio")}
        all={tr("All", "Todos")}
        value={filters.service}
        options={of.map((s) => s.service)}
        onChange={(service) => onChange({ service, group: "" })}
      />
      <When filters={filters} hours={LOG_HOURS} onChange={onChange} />
      <button type="submit" className="log-search">
        {tr("Search", "Buscar")}
      </button>
      {filters.trace && (
        <button type="button" onClick={() => onChange({ trace: "" })}>
          {tr(`Trace: ${filters.trace.slice(0, 8)}. Remove`, `Traza: ${filters.trace.slice(0, 8)}. Quitar`)}
        </button>
      )}
      {filters.group && (
        <button type="button" onClick={() => onChange({ group: "" })}>
          {tr("Only similar logs. Remove", "Solo registros parecidos. Quitar")}
        </button>
      )}
    </form>
  );
};

const Groups = ({ path, onChoose }: { path: string; onChoose: (group: string) => void }) => {
  const { data, error, loading, reload } = useApi<BackendLogGroups>(path);
  return (
    <Section
      title={tr("Most common messages", "Mensajes más comunes")}
      note={tr("Similar logs together. Select one to see them", "Registros parecidos juntos. Elige uno para verlos")}
      className={loading ? "loading" : undefined}
    >
      {error && <Failed error={error} retry={reload} />}
      {!data ? (
        !error && <Loading />
      ) : data.groups.length === 0 ? (
        <p className="empty">{tr("No messages match these filters.", "Ningún mensaje cumple estos filtros.")}</p>
      ) : (
        <>
          {data.onlyFrom !== null && (
            <p className="notice">
              {tr(
                `There are too many logs to count them all, so this counts only from ${date(data.onlyFrom)} on.`,
                `Hay demasiados registros para contarlos todos, así que esto cuenta solo desde el ${date(data.onlyFrom)}.`,
              )}
            </p>
          )}
          <DataTable
            rows={data.groups}
            limit={8}
            onRowClick={(g) => onChoose(g.group)}
            columns={[
              {
                key: "m",
                label: tr("Message", "Mensaje"),
                render: (g) => (
                  <>
                    <strong className="impact-link">{titleOf(g)}</strong>
                    <div className="sub">
                      {[g.service, g.environment, g.logger, g.message === null ? null : g.errorType].filter(Boolean).join(", ")}
                    </div>
                  </>
                ),
              },
              {
                key: "l",
                label: tr("Level", "Nivel"),
                render: (g) => <Level level={urgencyOf(g.level)}>{levelName(g.level)}</Level>,
              },
              { key: "n", label: tr("Logs", "Registros"), num: true, render: (g) => int(g.logs) },
              { key: "a", label: tr("Last", "Último"), render: (g) => <span title={date(g.lastAt)}>{ago(g.lastAt)}</span> },
            ]}
          />
          {data.omittedGroups > 0 && (
            <p className="muted">
              {tr(
                `${int(data.omittedGroups)} less common messages are not shown.`,
                `No se muestran ${int(data.omittedGroups)} mensajes menos comunes.`,
              )}
            </p>
          )}
        </>
      )}
    </Section>
  );
};

export const BackendLogs = ({ appId, base, query }: { appId: string; base: string; query: string }) => {
  const filters = readLogFilters(query);
  const { data, error, reload } = useApi<BackendTelemetry>(`${base}/backend-telemetry`);
  const [again, setAgain] = useState(0);
  // The moment of each question, or each render would ask another one.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- another question is another moment
  const asked = useMemo(() => Date.now(), [query, again]);
  const ask = logQuestions(filters, asked);
  const canManage = useAccess().can("manage");
  const telemetry = data?.logs;
  const change = (next: Partial<LogFilters>) => {
    const link = logsLink(appId, { ...filters, ...next });
    // The same question once more brings what came since.
    if (location.hash === link) setAgain(again + 1);
    else location.hash = link;
  };
  const similar = (group: string) => change({ group });
  return (
    <div className="stack">
      <p>
        <a href={`#/apps/${encodeURIComponent(appId)}/services`}>{tr("All services", "Todos los servicios")}</a>{" "}
        <a href={tracesLink(appId)}>{tr("Traces of your backends", "Trazas de tus backends")}</a>
      </p>
      {error && <Failed error={error} retry={reload} />}
      {!data && !error && <Loading />}
      {telemetry && telemetry.sources.length > 0 && (
        <>
          <FilterBar filters={filters} telemetry={telemetry} onChange={change} />
          {ask.groups && <Groups path={`${base}/${ask.groups}`} onChoose={similar} />}
          <LogList
            key={ask.logs}
            appId={appId}
            path={`${base}/${ask.logs}`}
            filters={filters}
            retentionDays={telemetry.retentionDays}
            onSimilar={similar}
          />
        </>
      )}
      {telemetry && <LogReception telemetry={telemetry} file={data} onRefresh={reload} />}
      {canManage && <BackendCredentials base={base} onChange={reload} />}
    </div>
  );
};
