import "../styles/explore.css";
import { useEffect, useState } from "react";
import { api, type PathNode, type PathResult, type PropertyFilter } from "../api.ts";
import type { Column } from "../charts.tsx";
import { CsvButton, ratioHeader } from "../CsvButton.tsx";
import { type DayRange, lastDays } from "../csv.ts";
import { counted, int, pct } from "../format.ts";
import { useStored } from "../hooks.ts";
import { locale, tr } from "../locale.ts";
import { Loading, Section } from "../section.tsx";
import { FilterEditor, filterBody, filterReady } from "./PropertyFilters.tsx";

type Direction = PathResult["direction"];
type SavedPaths = {
  event: string;
  direction: Direction;
  depth: number;
  branches: number;
  kind: "all" | "screen" | "track";
  where: PropertyFilter[];
};

const nodeLabel = (n: PathNode, direction: Direction) =>
  n.type === "event"
    ? (n.name ?? "")
    : n.type === "other"
      ? tr("Other events", "Otros eventos")
      : direction === "forward"
        ? tr("Session ended", "Fin de la sesión")
        : tr("Session started", "Inicio de la sesión");

/** One branch of the path tree, with its children under it. Names are indented and every bar starts at the same edge. */
const Branch = ({ node, byParent, direction }: { node: PathNode; byParent: Map<number, PathNode[]>; direction: Direction }) => {
  const children = byParent.get(node.id) ?? [];
  return (
    <li>
      <div className={`funnel-row path-${node.type}`}>
        <span className="name" style={{ paddingLeft: node.depth * 18 }}>
          {nodeLabel(node, direction)}
        </span>
        <span className="funnel-track">
          <span className="bar" style={{ width: `${Math.max((node.share ?? 0) * 100, 0.3)}%` }} />
        </span>
        <span className="funnel-users">{counted(node.sessions, tr("session", "sesión"), tr("sessions", "sesiones"))}</span>
        <span className="funnel-share">{pct(node.share)}</span>
      </div>
      {children.length > 0 && (
        <ul>
          {children.map((c) => (
            <Branch key={c.id} node={c} byParent={byParent} direction={direction} />
          ))}
        </ul>
      )}
    </li>
  );
};

/** Every node as a row, with the events that lead to it from the root. */
const pathRows = (result: PathResult) => {
  const byId = new Map(result.nodes.map((n) => [n.id, n]));
  return result.nodes.map((node) => {
    const path = [];
    for (let at: PathNode | undefined = node; at; at = at.parent === null ? undefined : byId.get(at.parent))
      path.unshift(nodeLabel(at, result.direction));
    return { node, path: path.join(" > ") };
  });
};

const pathColumns: Column<ReturnType<typeof pathRows>[number]>[] = [
  { key: "d", label: tr("Step", "Paso"), render: (r) => r.node.depth, value: (r) => r.node.depth },
  { key: "p", label: tr("Path", "Ruta"), render: (r) => r.path, value: (r) => r.path },
  { key: "s", label: tr("Sessions", "Sesiones"), render: (r) => int(r.node.sessions), value: (r) => r.node.sessions },
  {
    key: "r",
    label: ratioHeader(tr("Share", "Porcentaje")),
    render: (r) => pct(r.node.share),
    value: (r) => r.node.share,
  },
];

/** Forward and backward session paths around one event. */
export const PathsCard = ({ appId, days, names }: { appId: string; days: number; names: string[] }) => {
  const [saved, setSaved] = useStored<SavedPaths>(`pulso:paths:${appId}`, {
    event: "",
    direction: "forward",
    depth: 3,
    branches: 5,
    kind: "all",
    where: [],
  });
  const [result, setResult] = useState<PathResult | null>(null);
  const [range, setRange] = useState<DayRange>();
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const valid = saved.event !== "" && saved.where.every(filterReady);

  const run = async () => {
    if (!valid) return;
    setLoading(true);
    setError(null);
    try {
      setResult(
        await api<PathResult>(`/api/apps/${appId}/paths`, {
          method: "POST",
          body: { ...saved, where: saved.where.map(filterBody), days },
        }),
      );
      setRange(lastDays(days));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- only a new period or app runs it again; edits to the form wait for its button
  useEffect(() => void run(), [days, appId]);

  const byParent = new Map<number, PathNode[]>();
  for (const n of result?.nodes ?? []) {
    if (n.parent === null) continue;
    byParent.set(n.parent, [...(byParent.get(n.parent) ?? []), n]);
  }
  const root = result?.nodes.find((n) => n.parent === null);

  const direction = (
    <select
      value={saved.direction}
      onChange={(e) => setSaved({ ...saved, direction: e.target.value as Direction })}
      aria-label={tr("Direction", "Dirección")}
    >
      <option value="forward">{tr("after", "después de")}</option>
      <option value="backward">{tr("before", "antes de")}</option>
    </select>
  );
  const event = (
    <select
      value={saved.event}
      onChange={(e) => setSaved({ ...saved, event: e.target.value, where: e.target.value === saved.event ? saved.where : [] })}
      aria-label={tr("Path event", "Evento de la ruta")}
    >
      <option value="">{tr("Select an event…", "Elige un evento…")}</option>
      {[...(saved.event && !names.includes(saved.event) ? [saved.event] : []), ...names].map((n) => (
        <option key={n} value={n}>
          {n}
        </option>
      ))}
    </select>
  );
  const depth = (
    <select
      value={saved.depth}
      aria-label={tr("Steps", "Pasos")}
      onChange={(e) => setSaved({ ...saved, depth: Number(e.target.value) })}
    >
      {[1, 2, 3, 4, 5, 6].map((d) => (
        <option key={d} value={d}>
          {d}
        </option>
      ))}
    </select>
  );
  const branches = (
    <select
      value={saved.branches}
      aria-label={tr("Branches", "Ramas")}
      onChange={(e) => setSaved({ ...saved, branches: Number(e.target.value) })}
    >
      {[3, 5, 8, 10].map((d) => (
        <option key={d} value={d}>
          {d}
        </option>
      ))}
    </select>
  );
  const kind = (
    <select
      value={saved.kind}
      aria-label={tr("Events", "Eventos")}
      onChange={(e) => setSaved({ ...saved, kind: e.target.value as SavedPaths["kind"] })}
    >
      <option value="all">{tr("screens and events", "pantallas y eventos")}</option>
      <option value="screen">{tr("screens", "pantallas")}</option>
      <option value="track">{tr("tracked events", "eventos registrados")}</option>
    </select>
  );

  return (
    <div data-testid="paths">
      <Section
        title={tr("Paths", "Rutas")}
        note={tr(
          "what users do before or after an event in the same session",
          "qué hacen antes o después de un evento en la misma sesión",
        )}
        tools={
          result &&
          result.sessions > 0 && (
            <CsvButton
              report="paths"
              title={tr("Paths", "Rutas")}
              columns={pathColumns}
              rows={pathRows(result)}
              range={range}
              disabled={loading}
            />
          )
        }
      >
        <form
          className="card explore-panel explore-rules"
          onSubmit={(e) => {
            e.preventDefault();
            void run();
          }}
        >
          <div className="explore-rule">
            {locale === "es" ? (
              <div className="explore-sentence">
                <span>Muestra qué pasa</span> {direction} {event}
              </div>
            ) : (
              <div className="explore-sentence">
                <span>Show what happens</span> {direction} {event}
              </div>
            )}
            <FilterEditor
              appId={appId}
              event={saved.event}
              filters={saved.where}
              onChange={(where) => setSaved({ ...saved, where })}
              label={tr("Path event", "Evento de la ruta")}
            />
          </div>
          {locale === "es" ? (
            <div className="explore-sentence">
              <span>Sigue</span> {depth} <span>pasos de</span> {kind} <span>con un máximo de</span> {branches}{" "}
              <span>ramas en cada uno</span>
            </div>
          ) : (
            <div className="explore-sentence">
              <span>Follow</span> {depth} <span>steps of</span> {kind} <span>with up to</span> {branches}{" "}
              <span>branches at each one</span>
            </div>
          )}
          <div>
            <button type="submit" className="primary" disabled={!valid || loading}>
              {tr("Explore", "Explorar")}
            </button>
          </div>
        </form>
        {error && (
          <div className="error-box" role="alert">
            {error}
          </div>
        )}
        {!result && loading && <Loading rows={5} />}
        {result && root && (
          <div className={`path-result${loading ? " loading" : ""}`}>
            {result.sessions === 0 ? (
              <p className="empty">
                {tr("No sessions with this event in the period", "No hay sesiones con este evento en el período")}
              </p>
            ) : (
              <>
                <ul className="funnel">
                  <Branch node={root} byParent={byParent} direction={result.direction} />
                </ul>
                {result.sampled && (
                  <p className="muted small">
                    {tr(
                      "Based on the most recent 5,000 sessions with this event.",
                      "Basado en las 5.000 sesiones más recientes con este evento.",
                    )}
                  </p>
                )}
              </>
            )}
          </div>
        )}
      </Section>
    </div>
  );
};
