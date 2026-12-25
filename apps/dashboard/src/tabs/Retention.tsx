import "../styles/explore.css";
import type { RetentionCohort } from "../api.ts";
import type { TabProps } from "../AppView.tsx";
import { type Column, DataTable, rampCell, TableViewport } from "../charts.tsx";
import { CsvButton, ratioHeader } from "../CsvButton.tsx";
import { counted, int, pct, shortDay } from "../format.ts";
import { useApi, useStored } from "../hooks.ts";
import { tr } from "../locale.ts";
import { Loading, Readings, Section } from "../section.tsx";

const weekName = (k: number) => `${tr("W", "S")}${k}`;

/** The last week of every cohort is the current one, so its figure can still grow. */
export const inProgress = (cohort: RetentionCohort, week: number) => week === cohort.retention.length - 1;

/**
 * How many people came back in a given week, over every cohort that has already finished it. Each cohort weighs as much
 * as its users: a plain average would let a cohort of 3 people count as much as one of 3,000.
 */
export const averageRetention = (cohorts: readonly RetentionCohort[], week: number) => {
  let users = 0;
  let back = 0;
  let count = 0;
  for (const cohort of cohorts) {
    const ratio = cohort.retention[week];
    if (ratio === null || ratio === undefined || inProgress(cohort, week)) continue;
    users += cohort.size;
    back += ratio * cohort.size;
    count++;
  }
  return users > 0 ? { ratio: back / users, users, cohorts: count } : null;
};

const Averages = ({ cohorts }: { cohorts: RetentionCohort[] }) => {
  const items = [1, 2, 4, 8].flatMap((week) => {
    const average = averageRetention(cohorts, week);
    if (!average) return [];
    return {
      label: tr(`Back in week ${week}`, `Vuelven en la semana ${week}`),
      value: pct(average.ratio),
      note: tr(
        `average of ${counted(average.cohorts, "cohort", "cohorts")}, ${counted(average.users, "user", "users")}`,
        `media de ${counted(average.cohorts, "cohorte", "cohortes")}, ${counted(average.users, "usuario", "usuarios")}`,
      ),
    };
  });
  return items.length > 0 ? (
    <Readings lead items={items} />
  ) : (
    <p className="empty">
      {tr(
        "The first average appears when a cohort completes its first week after the one it arrived in.",
        "La primera media aparece cuando una cohorte completa la semana siguiente a la de su llegada.",
      )}
    </p>
  );
};

const Heatmap = ({ cohorts, weeks }: { cohorts: RetentionCohort[]; weeks: number[] }) => (
  <>
    <TableViewport>
      <table className="cohort">
        <thead>
          <tr>
            <th>{tr("Week of", "Semana del")}</th>
            <th>{tr("Users", "Usuarios")}</th>
            {weeks.map((k) => (
              <th key={k}>{weekName(k)}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {cohorts.map((c) => (
            <tr key={c.week}>
              <th scope="row">{shortDay(c.week)}</th>
              <td>{int(c.size)}</td>
              {weeks.map((k) => {
                const v = c.retention[k];
                // An empty cell is a week that has not happened yet.
                if (v === undefined) return <td key={k} />;
                const open = inProgress(c, k);
                return (
                  <td
                    key={k}
                    className={open ? "open" : undefined}
                    style={v === null || open ? undefined : rampCell(v)}
                    title={`${weekName(k)}: ${pct(v)}${open ? tr(", still in progress", ", todavía en curso") : ""}`}
                  >
                    {pct(v)}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </TableViewport>
    <p className="retention-key">
      <span className="open" aria-hidden="true" />
      {tr(
        "Dashed: the current week, still in progress. It has no color and is not in the averages.",
        "Con línea discontinua: la semana actual, todavía en curso. No lleva color ni cuenta en las medias.",
      )}
    </p>
  </>
);

export const RetentionTab = ({ app }: TabProps) => {
  const [weeks, setWeeks] = useStored("pulso:retention-weeks", 8);
  const [showTable, setShowTable] = useStored("pulso:retention-table", false);
  const { data, error, loading, reload } = useApi<RetentionCohort[]>(`/api/apps/${app.id}/retention?weeks=${weeks}`);
  if (error)
    return (
      <div className="error-box" role="alert">
        {error}{" "}
        <button type="button" onClick={reload}>
          {tr("Retry", "Reintentar")}
        </button>
      </div>
    );
  const title = tr("Weekly cohort retention", "Retención por cohortes semanales");
  const maxK = Math.max(0, ...(data ?? []).map((c) => c.retention.length));
  const weekNumbers = Array.from({ length: maxK }, (_, k) => k);
  const columns: Column<RetentionCohort>[] = [
    { key: "w", label: tr("Cohort", "Cohorte"), render: (c) => c.week, value: (c) => c.week },
    { key: "s", label: tr("Users", "Usuarios"), num: true, render: (c) => int(c.size), value: (c) => c.size },
    ...weekNumbers.map((k) => ({
      key: `k${k}`,
      label: weekName(k),
      num: true,
      render: (c: RetentionCohort) => pct(c.retention[k] ?? null),
      csvLabel: ratioHeader(weekName(k)),
      value: (c: RetentionCohort) => c.retention[k],
    })),
  ];
  const range = (
    <select
      className="explore-tool-select"
      value={weeks}
      onChange={(e) => setWeeks(Number(e.target.value))}
      aria-label={tr("Weeks", "Semanas")}
    >
      {[4, 8, 12, 26].map((w) => (
        <option key={w} value={w}>
          {tr(`Last ${w} weeks`, `Últimas ${w} semanas`)}
        </option>
      ))}
    </select>
  );
  return (
    <div className={`stack${loading && data ? " loading" : ""}`}>
      <Section
        title={tr("People who come back", "Personas que vuelven")}
        note={tr("Only complete weeks count", "Solo cuentan las semanas completas")}
        tools={range}
      >
        {!data ? (
          <Loading rows={1} height={80} />
        ) : data.length === 0 ? (
          <div className="empty">
            <p>{tr("Not enough sessions yet", "Aún no hay sesiones suficientes")}</p>
            <p>
              {tr(
                "Retention needs sessions from identified users. The first cohort appears with the first one.",
                "La retención necesita sesiones de usuarios con ID. La primera cohorte aparece con la primera de ellas.",
              )}
            </p>
          </div>
        ) : (
          <Averages cohorts={data} />
        )}
      </Section>
      {data && data.length > 0 && (
        <Section
          title={title}
          note={tr(
            "% of the users who arrived each week that had a session N weeks later",
            "% de los usuarios llegados cada semana que tuvo una sesión N semanas después",
          )}
          tools={
            <>
              <button type="button" onClick={() => setShowTable(!showTable)}>
                {showTable ? tr("Show heatmap", "Ver mapa de calor") : tr("Show table", "Ver tabla")}
              </button>
              <CsvButton report="retention" title={title} columns={columns} rows={data} disabled={loading} />
            </>
          }
        >
          {showTable ? <DataTable rows={data} columns={columns} /> : <Heatmap cohorts={data} weeks={weekNumbers} />}
        </Section>
      )}
    </div>
  );
};
