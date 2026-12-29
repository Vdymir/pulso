// The traces that backends send with OpenTelemetry (protocol/backend-traces.md): how long each operation takes, a list and
// the spans of one. The address of the page has the filters, so that a service or an incident can link to its own.
import { useEffect, useRef, useState } from "react";
import type { BackendOperations, BackendTelemetry, BackendTrace, BackendTraceList } from "../../api.ts";
import { DataTable } from "../../charts.tsx";
import { ago, counted, date, int, ms } from "../../format.ts";
import { useApi } from "../../hooks.ts";
import { tr } from "../../locale.ts";
import { Loading, Section } from "../../section.tsx";
import { useAccess } from "../../session.tsx";
import { Waterfall } from "../waterfall.tsx";
import { BackendCredentials } from "./BackendCredentials.tsx";
import { BackendReception } from "./BackendReception.tsx";
import {
  countText,
  type Filters,
  HOURS,
  kindText,
  questions,
  readFilters,
  spanDetail,
  spansText,
  tracesLink,
} from "./backend-text.ts";

const Failed = ({ error, retry }: { error: string; retry: () => void }) => (
  <div className="error-box" role="alert">
    {error}{" "}
    <button type="button" onClick={retry}>
      {tr("Retry", "Reintentar")}
    </button>
  </div>
);

const periodText = (hours: number) =>
  hours === 1
    ? tr("Last hour", "Última hora")
    : hours === 24
      ? tr("Last 24 hours", "Últimas 24 horas")
      : tr("Last 7 days", "Últimos 7 días");

/** Of one trace, under the list. Its title takes the focus, and the page moves there with it. */
const TraceOf = ({ base, traceId, onClose }: { base: string; traceId: string; onClose: () => void }) => {
  const { data: loaded, error, reload } = useApi<BackendTrace>(`${base}/backend-traces/${encodeURIComponent(traceId)}`);
  const data = loaded?.traceId === traceId ? loaded : null;
  useEffect(() => {
    document.querySelector<HTMLElement>("#backend-trace h2")?.focus();
  }, [traceId]);
  return (
    <Section
      id="backend-trace"
      label={tr("Trace detail", "Detalle de la traza")}
      title={
        <>
          {tr("Trace", "Traza")} <code>{traceId.slice(0, 8)}</code>
        </>
      }
      note={data && `${date(data.startedAt)}, ${ms(data.durationMs)}, ${spansText(data.spans.length + data.omittedSpans)}`}
      tools={
        <button type="button" onClick={onClose}>
          {tr("Close", "Cerrar")}
        </button>
      }
    >
      {error ? (
        <Failed error={error} retry={reload} />
      ) : !data ? (
        <Loading rows={4} height={32} />
      ) : (
        <>
          {data.omittedSpans > 0 && (
            <p className="notice">
              {tr(
                `It has ${int(data.omittedSpans)} more spans that are not shown.`,
                `Tiene ${int(data.omittedSpans)} spans más que no se muestran.`,
              )}
            </p>
          )}
          {data.missingParents > 0 && (
            <p className="muted">
              {tr(
                `${counted(data.missingParents, "span", "spans")} came without the one that started it. It may arrive later, or belong to an app or a service that does not send its spans here.`,
                `${counted(data.missingParents, "span llegó", "spans llegaron")} sin el que lo inició. Puede llegar más tarde, o ser de una app o un servicio que no envía sus spans aquí.`,
              )}
            </p>
          )}
          <Waterfall
            spans={data.spans}
            durationMs={data.durationMs}
            failed={(span) => span.status === "error"}
            label={(span) => span.name}
            detail={spanDetail}
          />
        </>
      )}
    </Section>
  );
};

const Choice = ({
  label,
  all,
  value,
  options,
  onChange,
}: {
  label: string;
  all: string;
  value: string;
  options: string[];
  onChange: (value: string) => void;
}) => (
  <label className="field">
    <span>{label}</span>
    <select value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">{all}</option>
      {/* A link may name one that has sent nothing. */}
      {[...new Set([...options, ...(value ? [value] : [])])].sort().map((option) => (
        <option key={option}>{option}</option>
      ))}
    </select>
  </label>
);

const FilterBar = ({
  filters,
  telemetry,
  onChange,
}: {
  filters: Filters;
  telemetry: BackendTelemetry;
  onChange: (change: Partial<Filters>) => void;
}) => {
  const [minMs, setMinMs] = useState(filters.minMs);
  useEffect(() => setMinMs(filters.minMs), [filters.minMs]);
  const fixed = filters.from !== null || filters.to !== null;
  const of = telemetry.sources.filter((s) => !filters.environment || s.environment === filters.environment);
  return (
    <form
      className="monitor-fields"
      aria-label={tr("Filters", "Filtros")}
      onSubmit={(e) => {
        e.preventDefault();
        onChange({ minMs });
      }}
    >
      <Choice
        label={tr("Environment", "Entorno")}
        all={tr("All", "Todos")}
        value={filters.environment}
        options={telemetry.sources.map((s) => s.environment)}
        onChange={(environment) => onChange({ environment, service: "", operation: "" })}
      />
      <Choice
        label={tr("Service", "Servicio")}
        all={tr("All", "Todos")}
        value={filters.service}
        options={of.map((s) => s.service)}
        onChange={(service) => onChange({ service, operation: "" })}
      />
      <label className="field">
        <span>{tr("When", "Cuándo")}</span>
        <select
          value={fixed ? "fixed" : String(filters.hours)}
          onChange={(e) => onChange({ hours: Number(e.target.value), from: null, to: null })}
        >
          {fixed && (
            <option value="fixed">
              {tr(
                `From ${filters.from === null ? "the start" : date(filters.from)} to ${filters.to === null ? "now" : date(filters.to)}`,
                `De ${filters.from === null ? "el principio" : date(filters.from)} a ${filters.to === null ? "ahora" : date(filters.to)}`,
              )}
            </option>
          )}
          {HOURS.map((h) => (
            <option key={h} value={h}>
              {periodText(h)}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        <span>{tr("At least (ms)", "Al menos (ms)")}</span>
        <input
          type="number"
          min={0}
          max={86_400_000}
          inputMode="numeric"
          value={minMs}
          onChange={(e) => setMinMs(e.target.value)}
          onBlur={() => minMs !== filters.minMs && onChange({ minMs })}
        />
      </label>
      <label className="choice">
        <input type="checkbox" checked={filters.errors} onChange={(e) => onChange({ errors: e.target.checked })} />
        <span>{tr("Only errors", "Solo errores")}</span>
      </label>
      {filters.operation && (
        <button type="button" onClick={() => onChange({ operation: "" })}>
          {tr(`Operation: ${filters.operation}. Remove`, `Operación: ${filters.operation}. Quitar`)}
        </button>
      )}
    </form>
  );
};

const Only = ({ from }: { from: number | null }) =>
  from === null ? null : (
    <p className="notice">
      {tr(
        `There are too many spans to read them all, so this counts only from ${date(from)} on.`,
        `Hay demasiados spans para leerlos todos, así que esto cuenta solo desde el ${date(from)}.`,
      )}
    </p>
  );

const Operations = ({ data, onChoose }: { data: BackendOperations; onChoose: (change: Partial<Filters>) => void }) => (
  <>
    <Only from={data.onlyFrom} />
    <DataTable
      rows={data.operations}
      limit={10}
      onRowClick={({ service, environment, operation }) => onChoose({ service, environment, operation })}
      columns={[
        {
          key: "o",
          label: tr("Operation", "Operación"),
          render: (o) => (
            <>
              <strong className="impact-link">{o.operation}</strong>
              <div className="sub">{`${o.service}, ${o.environment}, ${kindText(o.kind)}`}</div>
            </>
          ),
        },
        { key: "n", label: tr("How many", "Cuántas"), num: true, render: countText },
        { key: "e", label: tr("Errors that arrived", "Errores que llegaron"), num: true, render: (o) => int(o.errors) },
        { key: "p50", label: "p50", num: true, render: (o) => ms(o.p50) },
        { key: "p95", label: "p95", num: true, render: (o) => ms(o.p95) },
        { key: "p99", label: "p99", num: true, render: (o) => ms(o.p99) },
      ]}
    />
    {data.operations.some((o) => o.sampling === "unknown") && (
      <p className="muted">
        {tr(
          "“Arrived” means that the backend does not say whether it sends all of them or a sample. The times are of what arrived, and a sample that prefers errors or slow requests makes them look worse.",
          "«Llegaron» quiere decir que el backend no dice si las envía todas o una muestra. Los tiempos son de lo que llegó, y una muestra que prefiere errores o peticiones lentas los empeora.",
        )}
      </p>
    )}
    {data.omittedOperations > 0 && (
      <p className="muted">
        {tr(
          `${int(data.omittedOperations)} less common operations are not shown.`,
          `No se muestran ${int(data.omittedOperations)} operaciones menos comunes.`,
        )}
      </p>
    )}
  </>
);

export const BackendTraces = ({ appId, base, query }: { appId: string; base: string; query: string }) => {
  const filters = readFilters(query);
  const telemetry = useApi<BackendTelemetry>(`${base}/backend-telemetry`);
  // The moment of the question, or each render would ask another one.
  const [asked, setAsked] = useState(() => Date.now());
  const ask = questions(filters, asked);
  const some = (telemetry.data?.sources.length ?? 0) > 0;
  const operations = useApi<BackendOperations>(some ? `${base}/${ask.operations}` : null);
  const list = useApi<BackendTraceList>(some ? `${base}/${ask.traces}` : null);
  const [selected, setSelected] = useState<string | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const canManage = useAccess().can("manage");
  const change = (next: Partial<Filters>) => {
    setAsked(Date.now());
    setSelected(null);
    location.hash = tracesLink(appId, { ...filters, ...next });
  };

  return (
    <div className="stack">
      <p>
        <a href={`#/apps/${encodeURIComponent(appId)}/services`}>{tr("All services", "Todos los servicios")}</a>
      </p>
      {telemetry.error && <Failed error={telemetry.error} retry={telemetry.reload} />}
      {!telemetry.data && !telemetry.error && <Loading />}
      {telemetry.data && some && (
        <>
          <FilterBar filters={filters} telemetry={telemetry.data} onChange={change} />
          <Section
            title={tr("Operations of your backends", "Operaciones de tus backends")}
            note={tr(
              "Where a trace enters a service. Select one to see its traces",
              "Donde una traza entra en un servicio. Elige una para ver sus trazas",
            )}
            className={operations.loading ? "loading" : undefined}
          >
            {operations.error && <Failed error={operations.error} retry={operations.reload} />}
            {operations.data ? <Operations data={operations.data} onChoose={change} /> : !operations.error && <Loading />}
          </Section>
          <Section
            title={tr("Traces of your backends", "Trazas de tus backends")}
            note={tr("Up to 50. Select one to see its spans", "Hasta 50. Elige una para ver sus spans")}
            className={list.loading ? "loading" : undefined}
            tools={(["recent", "slow"] as const).map((sort) => (
              <button key={sort} type="button" aria-pressed={filters.sort === sort} onClick={() => change({ sort })}>
                {sort === "recent" ? tr("Recent", "Recientes") : tr("Slowest", "Más lentas")}
              </button>
            ))}
          >
            {list.error && <Failed error={list.error} retry={list.reload} />}
            {!list.data ? (
              !list.error && <Loading rows={5} />
            ) : list.data.traces.length === 0 ? (
              <p className="empty">
                {tr("No traces match these filters.", "Ninguna traza cumple estos filtros.")}{" "}
                {tr(
                  `They are kept for ${counted(telemetry.data.retentionDays, "day", "days")}.`,
                  `Se conservan ${counted(telemetry.data.retentionDays, "día", "días")}.`,
                )}
              </p>
            ) : (
              <>
                <Only from={list.data.onlyFrom} />
                <DataTable
                  rows={list.data.traces}
                  limit={10}
                  onRowClick={(t) => {
                    opener.current = document.activeElement as HTMLElement | null;
                    setSelected(t.traceId);
                  }}
                  columns={[
                    {
                      key: "o",
                      label: tr("Operation", "Operación"),
                      render: (t) => (
                        <>
                          <strong className="impact-link">{t.operation}</strong>
                          <div className="sub">{`${t.service}, ${t.environment}`}</div>
                        </>
                      ),
                    },
                    { key: "d", label: tr("Duration", "Duración"), num: true, render: (t) => ms(t.durationMs) },
                    { key: "s", label: "Spans", num: true, render: (t) => int(t.spans) },
                    { key: "e", label: tr("Errors", "Errores"), num: true, render: (t) => int(t.errors) },
                    { key: "v", label: tr("Services", "Servicios"), render: (t) => t.services.join(", ") },
                    {
                      key: "a",
                      label: tr("When", "Cuándo"),
                      render: (t) => <span title={date(t.startedAt)}>{ago(t.startedAt)}</span>,
                    },
                  ]}
                />
              </>
            )}
          </Section>
          {selected && (
            <TraceOf
              base={base}
              traceId={selected}
              onClose={() => {
                setSelected(null);
                if (opener.current?.isConnected) opener.current.focus();
              }}
            />
          )}
        </>
      )}
      {telemetry.data && <BackendReception telemetry={telemetry.data} onRefresh={telemetry.reload} />}
      {canManage && <BackendCredentials base={base} onChange={telemetry.reload} />}
    </div>
  );
};
