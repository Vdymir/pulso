import "../styles/decide.css";
import { useEffect, useRef, useState } from "react";
import type { AppInfo, TraceDetail, TraceSpan, TraceSummary } from "../api.ts";
import { DataTable } from "../charts.tsx";
import { ago, counted, int, ms, platformName } from "../format.ts";
import { useApi } from "../hooks.ts";
import { tr } from "../locale.ts";
import { Loading, Section } from "../section.tsx";
import { JoinedTrace } from "./JoinedTrace.tsx";
import { Waterfall } from "./waterfall.tsx";

/** Readable names for the spans the SDKs record on their own. */
export const spanLabel = (name: string) =>
  ({
    "app.start": tr("App startup", "Arranque de la app"),
    "screen.load": tr("Screen load", "Carga de pantalla"),
    "http.request": tr("HTTP request", "Petición HTTP"),
  })[name] ?? name;

/** Short description of a span from its safe attributes: screen, route or startup type. */
export const spanDetail = (s: Pick<TraceSpan, "name" | "attrs">) => {
  const a = s.attrs;
  if (s.name === "http.request")
    return `${String(a.method ?? "")} ${String(a.host ?? "")}${String(a.path ?? "")} → ${a.status || "—"}`;
  if (s.name === "screen.load" && a.screen) return String(a.screen);
  if (s.name === "app.start" && a.type) return String(a.type);
  return "";
};

export const failed = (s: Pick<TraceSpan, "name" | "attrs" | "status">) =>
  s.status === "error" || (s.name === "http.request" && (Number(s.attrs.status) === 0 || Number(s.attrs.status) >= 500));

const Failed = ({ error, retry }: { error: string; retry: () => void }) => (
  <div className="error-box" role="alert">
    {error}{" "}
    <button type="button" onClick={retry}>
      {tr("Retry", "Reintentar")}
    </button>
  </div>
);

const TraceOf = ({ appId, traceId, onClose }: { appId: string; traceId: string; onClose: () => void }) => {
  const { data: loaded, error, reload } = useApi<TraceDetail>(`/api/apps/${appId}/traces/${traceId}`);
  const data = loaded?.traceId === traceId ? loaded : null;
  // It opens under the table, so its title takes the focus, and the page moves there with it.
  useEffect(() => {
    document.querySelector<HTMLElement>("#trace-detail h2")?.focus();
  }, [traceId]);
  if (data?.joined) return <JoinedTrace appId={appId} traceId={traceId} onClose={onClose} />;
  return (
    <Section
      id="trace-detail"
      label={tr("Trace detail", "Detalle de la traza")}
      title={
        <>
          {tr("Trace", "Traza")} <code>{traceId.slice(0, 8)}</code>
        </>
      }
      note={data && `${ms(data.durationMs)}, ${counted(data.spans.length, "span", "spans")}`}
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
        <Waterfall
          spans={data.spans}
          durationMs={data.durationMs}
          failed={failed}
          label={(span) => spanLabel(span.name)}
          detail={spanDetail}
        />
      )}
    </Section>
  );
};

export const TracesSection = ({ app, days }: { app: AppInfo; days: number }) => {
  const [sort, setSort] = useState<"recent" | "slow">("recent");
  const [selected, setSelected] = useState<string | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const { data, error, loading, reload } = useApi<{ traces: TraceSummary[] }>(
    `/api/apps/${app.id}/traces?days=${days}${sort === "slow" ? "&sort=slow" : ""}`,
  );
  return (
    <>
      <Section
        title={tr("Traces", "Trazas")}
        note={tr("Up to 50. Select one to see its spans", "Hasta 50. Elige una para ver sus spans")}
        tools={(["recent", "slow"] as const).map((value) => (
          <button key={value} type="button" aria-pressed={sort === value} onClick={() => setSort(value)}>
            {value === "recent" ? tr("Recent", "Recientes") : tr("Slowest", "Más lentas")}
          </button>
        ))}
      >
        {error && <Failed error={error} retry={reload} />}
        {!data ? (
          !error && <Loading rows={5} />
        ) : data.traces.length === 0 ? (
          <p className="empty">
            {tr(
              "No traces yet. Spans from beginSpan, screenLoad, startRequest and markAppReady carry trace context.",
              "Aún no hay trazas. Los spans de beginSpan, screenLoad, startRequest y markAppReady llevan contexto de traza.",
            )}
          </p>
        ) : (
          <div className={loading ? "loading" : undefined}>
            <DataTable
              rows={data.traces}
              limit={10}
              onRowClick={(t) => {
                opener.current = document.activeElement as HTMLElement | null;
                setSelected(t.traceId);
              }}
              columns={[
                { key: "n", label: tr("Root span", "Span raíz"), render: (t) => spanLabel(t.name) },
                { key: "d", label: tr("Duration", "Duración"), num: true, render: (t) => ms(t.durationMs) },
                { key: "s", label: "Spans", num: true, render: (t) => int(t.spans) },
                { key: "e", label: tr("Errors", "Errores"), num: true, render: (t) => int(t.errors) },
                { key: "p", label: tr("Platform", "Plataforma"), render: (t) => (t.platform ? platformName(t.platform) : "—") },
                { key: "v", label: tr("Version", "Versión"), render: (t) => t.appVersion ?? "—" },
                { key: "a", label: tr("When", "Cuándo"), render: (t) => ago(t.startedAt) },
              ]}
            />
          </div>
        )}
      </Section>
      {selected && (
        <TraceOf
          appId={app.id}
          traceId={selected}
          onClose={() => {
            setSelected(null);
            if (opener.current?.isConnected) opener.current.focus();
          }}
        />
      )}
    </>
  );
};
