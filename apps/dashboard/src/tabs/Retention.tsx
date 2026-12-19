import type { TabProps } from "../AppView.tsx";
import type { Cohort } from "../api.ts";
import { DataTable, rampCell } from "../charts.tsx";
import { int, pct, shortDay } from "../format.ts";
import { useApi, useStored } from "../hooks.ts";

export const RetentionTab = ({ app }: TabProps) => {
  const [weeks, setWeeks] = useStored("pulso:retention-weeks", 8);
  const [showTable, setShowTable] = useStored("pulso:retention-table", false);
  const { data, error, loading } = useApi<Cohort[]>(`/api/apps/${app.id}/retention?weeks=${weeks}`);
  if (error) return <div className="error-box">{error}</div>;
  if (!data) return <div className="empty">Cargando…</div>;
  const maxK = Math.max(0, ...data.map((c) => c.retention.length));
  return (
    <section className={`card${loading ? " loading" : ""}`}>
      <div className="card-head">
        <h2>Retención por cohortes semanales</h2>
        <span className="sub">% de usuarios de cada cohorte que vuelven N semanas después</span>
        <span className="spacer" />
        <select value={weeks} onChange={(e) => setWeeks(Number(e.target.value))} aria-label="Semanas">
          {[4, 8, 12, 26].map((w) => (
            <option key={w} value={w}>
              {w} semanas
            </option>
          ))}
        </select>
        <button type="button" className="link-button" onClick={() => setShowTable(!showTable)}>
          {showTable ? "Ver mapa de calor" : "Ver tabla"}
        </button>
      </div>
      {data.length === 0 ? (
        <div className="empty">Aún no hay sesiones suficientes</div>
      ) : showTable ? (
        <DataTable
          rows={data}
          columns={[
            { key: "w", label: "Cohorte", render: (c) => c.week },
            { key: "s", label: "Usuarios", num: true, render: (c) => int(c.size) },
            ...Array.from({ length: maxK }, (_, k) => ({ key: `k${k}`, label: `S${k}`, num: true, render: (c: Cohort) => pct(c.retention[k] ?? null) })),
          ]}
        />
      ) : (
        <div className="table-wrap">
          <table className="cohort">
            <thead>
              <tr>
                <th>Cohorte</th>
                <th className="num">Usuarios</th>
                {Array.from({ length: maxK }, (_, k) => (
                  <th key={k} className="num">
                    S{k}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.map((c) => (
                <tr key={c.week}>
                  <td style={{ textAlign: "left" }}>semana del {shortDay(c.week)}</td>
                  <td className="num">{int(c.size)}</td>
                  {Array.from({ length: maxK }, (_, k) => {
                    const v = c.retention[k];
                    if (v === undefined) return <td key={k} />;
                    return (
                      <td key={k} style={v === null ? undefined : rampCell(v)} title={`S${k}: ${pct(v)}`}>
                        {pct(v)}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
};
