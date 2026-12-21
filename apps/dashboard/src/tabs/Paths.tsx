import { tr } from "../locale.ts";
import { useEffect, useState } from "react";
import { api, type PathNode, type PathResult, type PropertyFilter } from "../api.ts";
import { CsvButton, ratioHeader } from "../CsvButton.tsx";
import { type DayRange, lastDays } from "../csv.ts";
import { int, pct } from "../format.ts";
import { useStored } from "../hooks.ts";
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

/** One branch of the path tree, with its children indented below it. */
const Branch = ({ node, byParent, direction }: { node: PathNode; byParent: Map<number, PathNode[]>; direction: Direction }) => {
  const children = byParent.get(node.id) ?? [];
  const label = nodeLabel(node, direction);
  return (
    <li>
      <div
        className={`bar-row path-node path-${node.type}`}
        tabIndex={0}
        title={`${label}: ${int(node.sessions)} ${tr("sessions", "sesiones")}`}
      >
        <span className="name">{label}</span>
        <span className="bar-track">
          <span className="bar" style={{ width: `${Math.max((node.share ?? 0) * 70, 0.5)}%` }} />
          <span className="bar-value">
            {int(node.sessions)} · {pct(node.share)}
          </span>
        </span>
      </div>
      {children.length > 0 && (
        <ul className="path-tree">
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

const pathColumns = [
  {
    key: "d",
    label: tr("Step", "Paso"),
    render: (r: ReturnType<typeof pathRows>[number]) => r.node.depth,
    value: (r: ReturnType<typeof pathRows>[number]) => r.node.depth,
  },
  {
    key: "p",
    label: tr("Path", "Ruta"),
    render: (r: ReturnType<typeof pathRows>[number]) => r.path,
    value: (r: ReturnType<typeof pathRows>[number]) => r.path,
  },
  {
    key: "s",
    label: tr("Sessions", "Sesiones"),
    render: (r: ReturnType<typeof pathRows>[number]) => int(r.node.sessions),
    value: (r: ReturnType<typeof pathRows>[number]) => r.node.sessions,
  },
  {
    key: "r",
    label: ratioHeader(tr("Share", "Porcentaje")),
    render: (r: ReturnType<typeof pathRows>[number]) => pct(r.node.share),
    value: (r: ReturnType<typeof pathRows>[number]) => r.node.share,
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
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => void run(), [days, appId]);

  const byParent = new Map<number, PathNode[]>();
  for (const n of result?.nodes ?? []) {
    if (n.parent === null) continue;
    byParent.set(n.parent, [...(byParent.get(n.parent) ?? []), n]);
  }
  const root = result?.nodes.find((n) => n.parent === null);

  return (
    <section className="card stack" data-testid="paths">
      <div className="card-head">
        <h2>{tr("Paths", "Rutas")}</h2>
        <span className="sub">
          {tr(
            "what users do before or after an event in the same session",
            "qué hacen antes o después de un evento en la misma sesión",
          )}
        </span>
        <span className="spacer" />
        {result && result.sessions > 0 && (
          <CsvButton
            report="paths"
            title={tr("Paths", "Rutas")}
            columns={pathColumns}
            rows={pathRows(result)}
            range={range}
            disabled={loading}
          />
        )}
      </div>
      <div className="row">
        <select
          value={saved.direction}
          onChange={(e) => setSaved({ ...saved, direction: e.target.value as Direction })}
          aria-label={tr("Direction", "Dirección")}
        >
          <option value="forward">{tr("After", "Después de")}</option>
          <option value="backward">{tr("Before", "Antes de")}</option>
        </select>
        <select
          value={saved.event}
          onChange={(e) =>
            setSaved({ ...saved, event: e.target.value, where: e.target.value === saved.event ? saved.where : [] })
          }
          aria-label={tr("Path event", "Evento de la ruta")}
        >
          <option value="">{tr("Select an event…", "Elige un evento…")}</option>
          {names.map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </select>
        <label className="row">
          <span className="muted">{tr("Steps", "Pasos")}</span>
          <select value={saved.depth} onChange={(e) => setSaved({ ...saved, depth: Number(e.target.value) })}>
            {[1, 2, 3, 4, 5, 6].map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>
        </label>
        <label className="row">
          <span className="muted">{tr("Branches", "Ramas")}</span>
          <select value={saved.branches} onChange={(e) => setSaved({ ...saved, branches: Number(e.target.value) })}>
            {[3, 5, 8, 10].map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>
        </label>
        <label className="row">
          <span className="muted">{tr("Events", "Eventos")}</span>
          <select value={saved.kind} onChange={(e) => setSaved({ ...saved, kind: e.target.value as SavedPaths["kind"] })}>
            <option value="all">{tr("Screens and events", "Pantallas y eventos")}</option>
            <option value="screen">{tr("Screens", "Pantallas")}</option>
            <option value="track">{tr("Tracked events", "Eventos registrados")}</option>
          </select>
        </label>
        <button className="primary" disabled={!valid || loading} onClick={run}>
          {tr("Explore", "Explorar")}
        </button>
      </div>
      <FilterEditor
        appId={appId}
        event={saved.event}
        filters={saved.where}
        onChange={(where) => setSaved({ ...saved, where })}
        label={tr("Path event", "Evento de la ruta")}
      />
      {error && <div className="error-box">{error}</div>}
      {result && root && (
        <div className={loading ? "loading" : undefined}>
          {result.sessions === 0 ? (
            <div className="empty">
              {tr("No sessions with this event in the period", "No hay sesiones con este evento en el período")}
            </div>
          ) : (
            <>
              <ul className="path-tree path-root">
                <Branch node={root} byParent={byParent} direction={result.direction} />
              </ul>
              {result.sampled && (
                <p className="muted">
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
    </section>
  );
};
