import { tr } from "../locale.ts";
import type { TabProps } from "../AppView.tsx";
import type { Cohort } from "../api.ts";
import { type Column, DataTable, rampCell, TableViewport } from "../charts.tsx";
import { CsvButton, ratioHeader } from "../CsvButton.tsx";
import { int, pct, shortDay } from "../format.ts";
import { useApi, useStored } from "../hooks.ts";

export const RetentionTab = ({ app }: TabProps) => {
  const [weeks, setWeeks] = useStored("pulso:retention-weeks", 8);
  const [showTable, setShowTable] = useStored("pulso:retention-table", false);
  const { data, error, loading } = useApi<Cohort[]>(`/api/apps/${app.id}/retention?weeks=${weeks}`);
  if (error) return <div className="error-box">{error}</div>;
  if (!data) return <div className="empty">{tr("Loading…", "Cargando…")}</div>;
  const maxK = Math.max(0, ...data.map((c) => c.retention.length));
  const columns: Column<Cohort>[] = [
    { key: "w", label: tr("Cohort", "Cohorte"), render: (c) => c.week, value: (c) => c.week },
    { key: "s", label: tr("Users", "Usuarios"), num: true, render: (c) => int(c.size), value: (c) => c.size },
    ...Array.from({ length: maxK }, (_, k) => ({
      key: `k${k}`,
      label: `${tr("W", "S")}${k}`,
      num: true,
      render: (c: Cohort) => pct(c.retention[k] ?? null),
      csvLabel: ratioHeader(`${tr("W", "S")}${k}`),
      value: (c: Cohort) => c.retention[k],
    })),
  ];
  return (
    <section className={`card${loading ? " loading" : ""}`}>
      <div className="card-head">
        <h2>{tr("Weekly cohort retention", "Retención por cohortes semanales")}</h2>
        <span className="sub">
          {tr(
            "% of users in each cohort who return N weeks later",
            "% de usuarios de cada cohorte que vuelven N semanas después",
          )}
        </span>
        <span className="spacer" />
        <select value={weeks} onChange={(e) => setWeeks(Number(e.target.value))} aria-label={tr("Weeks", "Semanas")}>
          {[4, 8, 12, 26].map((w) => (
            <option key={w} value={w}>
              {w} {tr("weeks", "semanas")}
            </option>
          ))}
        </select>
        <button type="button" className="link-button" onClick={() => setShowTable(!showTable)}>
          {showTable ? tr("Show heatmap", "Ver mapa de calor") : tr("Show table", "Ver tabla")}
        </button>
        <CsvButton
          report="retention"
          title={tr("Weekly cohort retention", "Retención por cohortes semanales")}
          columns={columns}
          rows={data}
          disabled={loading}
        />
      </div>
      {data.length === 0 ? (
        <div className="empty">{tr("Not enough sessions yet", "Aún no hay sesiones suficientes")}</div>
      ) : showTable ? (
        <DataTable rows={data} columns={columns} />
      ) : (
        <TableViewport>
          <table className="cohort">
            <thead>
              <tr>
                <th>{tr("Cohort", "Cohorte")}</th>
                <th className="num">{tr("Users", "Usuarios")}</th>
                {Array.from({ length: maxK }, (_, k) => (
                  <th key={k} className="num">
                    {tr("W", "S")}
                    {k}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.map((c) => (
                <tr key={c.week}>
                  <td style={{ textAlign: "left" }}>
                    {tr("week of", "semana del")} {shortDay(c.week)}
                  </td>
                  <td className="num">{int(c.size)}</td>
                  {Array.from({ length: maxK }, (_, k) => {
                    const v = c.retention[k];
                    if (v === undefined) return <td key={k} />;
                    return (
                      <td key={k} style={v === null ? undefined : rampCell(v)} title={`${tr("W", "S")}${k}: ${pct(v)}`}>
                        {pct(v)}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </TableViewport>
      )}
    </section>
  );
};
