import type { Cohort, Ltv, LtvMark, LtvRow } from "../api.ts";
import { type Column, DataTable, LineChart, type Series, TableViewport, rampCell, slot } from "../charts.tsx";
import { CsvButton, ratioHeader, usdHeader } from "../CsvButton.tsx";
import { int, money, pct, shortDay } from "../format.ts";
import { useApi, useStored } from "../hooks.ts";
import { locale, tr } from "../locale.ts";

// Revenue and LTV by acquisition cohort, inside the Revenue tab. The server does all the counting; this view only
// labels groups, colors complete cells and hatches the ones not every user has reached yet.

const DAY = 86_400_000;
const WINDOWS = [90, 180, 365, 730];
/** Groups drawn in the chart, besides all users. The table always lists every group. */
const CHART_GROUPS = 5;

const groupLabel = (data: Ltv, key: string) => {
  if (key === "all") return tr("All users", "Todos los usuarios");
  if (data.group === "week") return `${tr("week of", "semana del")} ${shortDay(key)}`;
  if (data.group === "month")
    return new Date(`${key}-01T00:00:00Z`).toLocaleDateString(locale, { month: "short", year: "numeric", timeZone: "UTC" });
  return key === "unknown" ? tr("Unknown platform", "Plataforma desconocida") : key;
};

const markLabel = (day: number) => `D${day}`;

/** Tooltip text for one cell, with its denominator. */
const cellTitle = (row: LtvRow, m: LtvMark) =>
  m.users === 0
    ? `${markLabel(m.day)}: ${tr("no user has reached this day yet", "ningún usuario ha llegado aún a este día")}`
    : `${markLabel(m.day)}: ${money(m.revenuePerUser)} ${tr("per user", "por usuario")} · ${int(m.users)} / ${int(row.users)} ${tr(
        "users reached it",
        "usuarios llegaron",
      )} · ${money(m.netRevenue)} ${tr("net", "netos")} · ${int(m.payingUsers)} ${tr("paying", "pagadores")}${
        m.complete ? "" : ` · ${tr("incomplete", "incompleto")}`
      }`;

export const RevenueLtv = ({ appId }: { appId: string }) => {
  const [group, setGroup] = useStored<Ltv["group"]>("pulso:ltv-group", "week");
  const [windowDays, setWindowDays] = useStored("pulso:ltv-days", 180);
  const [cohortId, setCohortId] = useStored<string>(`pulso:ltv-cohort:${appId}`, "");
  const [showTable, setShowTable] = useStored("pulso:ltv-table", false);
  const cohorts = useApi<Cohort[]>(`/api/apps/${appId}/cohorts`);
  // A deleted cohort falls back to all users instead of a 404.
  const cohort = cohorts.data?.some((c) => c.id === cohortId) ? cohortId : "";
  const from = new Date(Date.now() - (windowDays - 1) * DAY).toISOString().slice(0, 10);
  const path = cohorts.data
    ? `/api/apps/${appId}/revenue/ltv?group=${group}&from=${from}${cohort ? `&cohort=${encodeURIComponent(cohort)}` : ""}`
    : null;
  const { data, error, loading } = useApi<Ltv>(path);

  const controls = (
    <>
      <select value={group} onChange={(e) => setGroup(e.target.value as Ltv["group"])} aria-label={tr("Group by", "Agrupar por")}>
        <option value="week">{tr("By first-seen week", "Por semana de alta")}</option>
        <option value="month">{tr("By first-seen month", "Por mes de alta")}</option>
        <option value="platform">{tr("By first platform", "Por plataforma inicial")}</option>
      </select>
      <select
        value={windowDays}
        onChange={(e) => setWindowDays(Number(e.target.value))}
        aria-label={tr("First seen in", "Alta en")}
      >
        {WINDOWS.map((d) => (
          <option key={d} value={d}>
            {d === 365
              ? tr("First seen in the last year", "Alta en el último año")
              : `${tr("First seen in the last", "Alta en los últimos")} ${d > 365 ? `${d / 365} ${tr("years", "años")}` : `${d} ${tr("days", "días")}`}`}
          </option>
        ))}
      </select>
      <select value={cohort} onChange={(e) => setCohortId(e.target.value)} aria-label={tr("Cohort", "Cohorte")}>
        <option value="">{tr("All users", "Todos los usuarios")}</option>
        {(cohorts.data ?? []).map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </select>
      <button type="button" className="link-button" onClick={() => setShowTable(!showTable)}>
        {showTable ? tr("Show heatmap", "Ver mapa de calor") : tr("Show table", "Ver tabla")}
      </button>
    </>
  );

  const head = (
    <div className="card-head">
      <h2>{tr("LTV by cohort", "LTV por cohorte")}</h2>
      <span className="sub">
        {tr(
          "cumulative net revenue per user by days since first seen · production only",
          "ingresos netos acumulados por usuario según los días desde el alta · solo producción",
        )}
      </span>
      <span className="spacer" />
      {controls}
    </div>
  );

  const failure = error ?? cohorts.error;
  if (failure)
    return (
      <section className="card">
        {head}
        <div className="error-box">{failure}</div>
      </section>
    );
  if (!data)
    return (
      <section className="card">
        {head}
        <div className="empty">{tr("Loading…", "Cargando…")}</div>
      </section>
    );

  const rows = [data.total, ...data.groups];
  // Hide day marks that no user of any group has reached.
  const marks = data.marks.filter((_, i) => data.total.marks[i]?.users);
  const markIndex = (day: number) => data.marks.indexOf(day);
  const max = Math.max(0, ...rows.flatMap((r) => r.marks.map((m) => m.revenuePerUser ?? 0)));

  const notice = !data.revenueData.connected ? (
    <p className="muted small" style={{ margin: 0 }}>
      {tr(
        "No RevenueCat events have reached this app, so revenue is unknown (—), not zero. Cohort sizes are still shown.",
        "No ha llegado ningún evento de RevenueCat a esta app: los ingresos son desconocidos (—), no cero. Los tamaños de las cohortes sí se muestran.",
      )}
    </p>
  ) : data.revenueData.productionEvents === 0 ? (
    <p className="muted small" style={{ margin: 0 }}>
      {tr(
        "Only sandbox events so far. LTV counts production revenue, so every value is zero.",
        "Por ahora solo hay eventos de sandbox. El LTV cuenta ingresos de producción, así que todos los valores son cero.",
      )}
    </p>
  ) : null;

  const columns: Column<LtvRow>[] = [
    {
      key: "g",
      label: tr("Group", "Grupo"),
      render: (r) => groupLabel(data, r.key),
      // Weeks and months stay ISO dates in the file; only the total needs a name.
      value: (r) => (r.key === "all" ? groupLabel(data, r.key) : r.key),
    },
    { key: "u", label: tr("Users", "Usuarios"), num: true, render: (r) => int(r.users), value: (r) => r.users },
    { key: "p", label: tr("Paying", "Pagadores"), num: true, render: (r) => int(r.payingUsers), value: (r) => r.payingUsers },
    {
      key: "c",
      label: tr("Conversion", "Conversión"),
      num: true,
      render: (r) => pct(r.payingConversion),
      csvLabel: ratioHeader(tr("Conversion", "Conversión")),
      value: (r) => r.payingConversion,
    },
    {
      key: "n",
      label: tr("Net revenue", "Ingresos netos"),
      num: true,
      render: (r) => money(r.netRevenue),
      csvLabel: usdHeader(tr("Net revenue", "Ingresos netos")),
      value: (r) => r.netRevenue,
    },
    { key: "a", label: "ARPU", num: true, render: (r) => money(r.arpu), csvLabel: usdHeader("ARPU"), value: (r) => r.arpu },
    { key: "pp", label: "ARPPU", num: true, render: (r) => money(r.arppu), csvLabel: usdHeader("ARPPU"), value: (r) => r.arppu },
    ...marks.map((day): Column<LtvRow> => {
      const at = (r: LtvRow) => r.marks[markIndex(day)];
      const reached = (r: LtvRow) => (at(r)?.users ? at(r) : undefined);
      return {
        key: `d${day}`,
        label: markLabel(day),
        num: true,
        render: (r) => {
          const m = reached(r);
          if (!m) return "—";
          return `${money(m.revenuePerUser)} (${int(m.users)}/${int(r.users)})${m.complete ? "" : " *"}`;
        },
        csvLabel: usdHeader(`${markLabel(day)} ${tr("per user", "por usuario")}`),
        value: (r) => reached(r)?.revenuePerUser,
        extra: [
          { label: `${markLabel(day)} ${tr("users reached", "usuarios que llegaron")}`, value: (r) => at(r)?.users },
          { label: `${markLabel(day)} ${tr("complete", "completo")}`, value: (r) => reached(r)?.complete },
        ],
      };
    }),
  ];

  // Chart: all users plus the largest groups, each line ending at its last complete mark.
  const charted = [
    data.total,
    ...[...data.groups]
      .sort((a, b) => b.users - a.users)
      .slice(0, CHART_GROUPS)
      .sort((a, b) => data.groups.indexOf(a) - data.groups.indexOf(b)),
  ];
  const series: Series[] = charted.map((r, i) => ({ key: `s${i}`, label: groupLabel(data, r.key), color: slot(i) }));
  const points = marks.map((day) => {
    const point: Record<string, string | number | null> = { day: markLabel(day) };
    charted.forEach((r, i) => {
      const m = r.marks[markIndex(day)];
      point[`s${i}`] = m?.complete ? m.revenuePerUser : null;
    });
    return point as { day: string } & Record<string, number | null>;
  });
  const hasLines = points.some((p) => series.some((s) => typeof p[s.key] === "number"));

  const cell = (row: LtvRow, day: number) => {
    const m = row.marks[markIndex(day)];
    if (!m || m.users === 0) return <td key={day} className="ltv-none" title={m ? cellTitle(row, m) : undefined} />;
    const value = money(m.revenuePerUser);
    if (!m.complete)
      return (
        <td key={day} className="ltv-immature" title={cellTitle(row, m)}>
          {value}
          <span className="ltv-denominator">
            {int(m.users)}/{int(row.users)}
          </span>
        </td>
      );
    return (
      <td
        key={day}
        style={m.revenuePerUser === null ? undefined : rampCell(max > 0 ? m.revenuePerUser / max : 0)}
        title={cellTitle(row, m)}
      >
        {value}
      </td>
    );
  };

  return (
    <section className={`card stack${loading ? " loading" : ""}`}>
      {head}
      {data.total.users > 0 && (
        <div className="row">
          <span className="spacer" />
          <CsvButton
            report="ltv"
            title={tr("LTV by cohort", "LTV por cohorte")}
            columns={columns}
            rows={rows}
            range={{ from: data.from.slice(0, 10), to: data.to.slice(0, 10) }}
            disabled={loading}
          />
        </div>
      )}
      {notice}
      {data.cohort && (
        <p className="muted small" style={{ margin: 0 }}>
          {tr("Only current members of", "Solo los miembros actuales de")} <strong>{data.cohort.name}</strong>.
        </p>
      )}
      {data.total.users === 0 ? (
        <div className="empty">
          {tr("No users were first seen in this period", "Ningún usuario se vio por primera vez en este periodo")}
        </div>
      ) : showTable ? (
        <DataTable rows={rows} columns={columns} />
      ) : (
        <TableViewport>
          <table className="cohort ltv">
            <thead>
              <tr>
                <th>{tr("Group", "Grupo")}</th>
                <th className="num">{tr("Users", "Usuarios")}</th>
                <th className="num">{tr("Paying", "Pagadores")}</th>
                <th className="num">ARPU</th>
                {marks.map((day) => (
                  <th key={day} className="num">
                    {markLabel(day)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.key} className={r.key === "all" ? "ltv-total" : undefined}>
                  <td style={{ textAlign: "left" }}>{groupLabel(data, r.key)}</td>
                  <td className="num">{int(r.users)}</td>
                  <td className="num" title={pct(r.payingConversion)}>
                    {int(r.payingUsers)}
                  </td>
                  <td className="num">{money(r.arpu)}</td>
                  {marks.map((day) => cell(r, day))}
                </tr>
              ))}
            </tbody>
          </table>
        </TableViewport>
      )}
      {data.total.users > 0 && (
        <p className="muted small" style={{ margin: 0 }}>
          <span className="ltv-key" aria-hidden />{" "}
          {tr(
            "Hatched: not every user in the group has reached that day yet. The value covers only the users who have (reached / total). Nothing is extrapolated.",
            "Rayado: no todos los usuarios del grupo han llegado aún a ese día. El valor solo cubre a quienes sí (llegaron / total). No se extrapola nada.",
          )}
        </p>
      )}
      {data.total.users > 0 && hasLines && (
        <p className="muted small" style={{ margin: 0 }}>
          {tr(
            `Revenue per user at each day mark, for all users and the ${CHART_GROUPS} largest groups; the table lists every group. Each line ends at the last mark every user in its group reached. Marks are evenly spaced, not to scale.`,
            `Ingresos por usuario en cada día, para todos los usuarios y los ${CHART_GROUPS} grupos más grandes; la tabla muestra todos los grupos. Cada línea termina en el último día al que llegaron todos los usuarios de su grupo. Los días están equiespaciados, no a escala.`,
          )}
        </p>
      )}
      {data.total.users > 0 &&
        (hasLines ? (
          <LineChart data={points} series={series} format={money} height={260} xLabel={(d) => d} />
        ) : (
          <div className="empty">
            {tr(
              "No group has completed a day mark yet. Lines appear once every user in a group reaches D0.",
              "Ningún grupo ha completado aún un día. Las líneas aparecen cuando todos los usuarios de un grupo llegan a D0.",
            )}
          </div>
        ))}
      {data.revenueData.excludedBeforeFirstSeen > 0 && (
        <p className="muted small" style={{ margin: 0 }}>
          {int(data.revenueData.excludedBeforeFirstSeen)}{" "}
          {tr(
            "production revenue events predate their user's first session by more than a day and are left out.",
            "eventos de ingresos de producción son anteriores en más de un día a la primera sesión de su usuario y quedan fuera.",
          )}
        </p>
      )}
    </section>
  );
};
