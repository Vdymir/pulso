import { useState } from "react";
import { tr } from "../locale.ts";
import type { AppInfo, TraceDetail, TraceSpan, TraceSummary } from "../api.ts";
import { DataTable } from "../charts.tsx";
import { ago, int, ms } from "../format.ts";
import { useApi } from "../hooks.ts";

/** Readable names for the spans the SDKs record on their own. */
export const spanLabel = (name: string) =>
  ({
    "app.start": tr("App startup", "Arranque de la app"),
    "screen.load": tr("Screen load", "Carga de pantalla"),
    "http.request": tr("HTTP request", "Petición HTTP"),
  })[name] ?? name;

/** Short description of a span from its safe attributes: screen, route or startup type. */
const spanDetail = (s: TraceSpan) => {
  const a = s.attrs;
  if (s.name === "http.request")
    return `${String(a.method ?? "")} ${String(a.host ?? "")}${String(a.path ?? "")} → ${a.status || "—"}`;
  if (s.name === "screen.load" && a.screen) return String(a.screen);
  if (s.name === "app.start" && a.type) return String(a.type);
  return "";
};

const failed = (s: TraceSpan) =>
  s.status === "error" || (s.name === "http.request" && (Number(s.attrs.status) === 0 || Number(s.attrs.status) >= 500));

/** Orders spans depth-first so every child follows its parent; spans whose parent is missing become roots. */
export const spanTree = (spans: TraceSpan[]): { span: TraceSpan; depth: number }[] => {
  const ids = new Set(spans.map((s) => s.spanId));
  const children = new Map<string | null, TraceSpan[]>();
  for (const s of spans) {
    const parent = s.parentSpanId && ids.has(s.parentSpanId) && s.parentSpanId !== s.spanId ? s.parentSpanId : null;
    children.set(parent, [...(children.get(parent) ?? []), s]);
  }
  const out: { span: TraceSpan; depth: number }[] = [];
  const seen = new Set<string>();
  const visit = (parent: string | null, depth: number) => {
    for (const span of (children.get(parent) ?? []).sort((a, b) => a.offsetMs - b.offsetMs)) {
      if (seen.has(span.spanId)) continue;
      seen.add(span.spanId);
      out.push({ span, depth });
      visit(span.spanId, depth + 1);
    }
  };
  visit(null, 0);
  return out;
};

const Waterfall = ({ appId, traceId, onClose }: { appId: string; traceId: string; onClose: () => void }) => {
  const { data, error } = useApi<TraceDetail>(`/api/apps/${appId}/traces/${traceId}`);
  if (error) return <div className="error-box">{error}</div>;
  if (!data) return <div className="empty">{tr("Loading…", "Cargando…")}</div>;
  const total = Math.max(data.durationMs, 1);
  return (
    <section className="card" aria-label={tr("Trace detail", "Detalle de la traza")}>
      <div className="card-head">
        <h2>
          {tr("Trace", "Traza")} <code>{data.traceId.slice(0, 8)}</code>
        </h2>
        <span className="sub">
          {ms(data.durationMs)} · {int(data.spans.length)} {tr("spans", "spans")}
        </span>
        <button type="button" className="link-button" onClick={onClose}>
          {tr("Close", "Cerrar")}
        </button>
      </div>
      <ol className="waterfall">
        {spanTree(data.spans).map(({ span, depth }) => (
          <li key={span.spanId} className={failed(span) ? "failed" : undefined}>
            <span className="waterfall-name" style={{ paddingLeft: depth * 16 }}>
              <strong>{spanLabel(span.name)}</strong> <span className="sub">{spanDetail(span)}</span>
            </span>
            <span className="waterfall-track">
              <span
                className="waterfall-bar"
                style={{
                  left: `${(span.offsetMs / total) * 100}%`,
                  width: `max(2px, ${(span.durationMs / total) * 100}%)`,
                }}
              />
            </span>
            <span className="waterfall-ms">{ms(span.durationMs)}</span>
          </li>
        ))}
      </ol>
    </section>
  );
};

export const TracesSection = ({ app, days }: { app: AppInfo; days: number }) => {
  const [sort, setSort] = useState<"recent" | "slow">("recent");
  const [selected, setSelected] = useState<string | null>(null);
  const { data, error } = useApi<{ traces: TraceSummary[] }>(
    `/api/apps/${app.id}/traces?days=${days}${sort === "slow" ? "&sort=slow" : ""}`,
  );
  return (
    <>
      <section className="card">
        <div className="card-head">
          <h2>{tr("Traces", "Trazas")}</h2>
          <span className="sub">{tr("spans grouped by W3C trace, up to 50", "spans agrupados por traza W3C, hasta 50")}</span>
          <div className="seg" role="group" aria-label={tr("Order", "Orden")}>
            {(["recent", "slow"] as const).map((value) => (
              <button
                key={value}
                type="button"
                className={sort === value ? "on" : undefined}
                aria-pressed={sort === value}
                onClick={() => setSort(value)}
              >
                {value === "recent" ? tr("Recent", "Recientes") : tr("Slowest", "Más lentas")}
              </button>
            ))}
          </div>
        </div>
        {error ? (
          <div className="error-box">{error}</div>
        ) : !data ? (
          <div className="empty">{tr("Loading…", "Cargando…")}</div>
        ) : data.traces.length === 0 ? (
          <div className="empty">
            {tr(
              "No traces yet. Spans from beginSpan, screenLoad, startRequest and markAppReady carry trace context.",
              "Aún no hay trazas. Los spans de beginSpan, screenLoad, startRequest y markAppReady llevan contexto de traza.",
            )}
          </div>
        ) : (
          <DataTable
            rows={data.traces}
            onRowClick={(t) => setSelected(t.traceId)}
            columns={[
              { key: "n", label: tr("Root span", "Span raíz"), render: (t) => spanLabel(t.name) },
              { key: "d", label: tr("Duration", "Duración"), num: true, render: (t) => ms(t.durationMs) },
              { key: "s", label: "Spans", num: true, render: (t) => int(t.spans) },
              { key: "e", label: tr("Errors", "Errores"), num: true, render: (t) => int(t.errors) },
              { key: "p", label: tr("Platform", "Plataforma"), render: (t) => t.platform ?? "—" },
              { key: "v", label: tr("Version", "Versión"), render: (t) => t.appVersion ?? "—" },
              { key: "a", label: tr("When", "Cuándo"), render: (t) => ago(t.startedAt) },
            ]}
          />
        )}
      </section>
      {selected && <Waterfall appId={app.id} traceId={selected} onClose={() => setSelected(null)} />}
    </>
  );
};
