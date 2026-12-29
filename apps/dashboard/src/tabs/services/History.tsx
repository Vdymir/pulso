// How a monitor did over a period: how long it was up, how long its answers took and why they failed.
import { useId, useState } from "react";
import type { Monitor, MonitorBucket, MonitorChange, MonitorHistory } from "../../api.ts";
import { type Column, DataTable, LineChart, slot } from "../../charts.tsx";
import { CsvButton } from "../../CsvButton.tsx";
import { isoDay } from "../../csv.ts";
import { date, hourOfDay, int, ms, shortDay } from "../../format.ts";
import { useApi } from "../../hooks.ts";
import { tr } from "../../locale.ts";
import { Facts, Loading, Readings } from "../../section.tsx";
import { certificateDates, certificateText, changeText, reasonText, shareText, spanText } from "./text.ts";

const PERIODS = [
  [1, tr("24 hours", "24 horas")],
  [7, tr("7 days", "7 días")],
  [30, tr("30 days", "30 días")],
  [90, tr("90 days", "90 días")],
  [365, tr("1 year", "1 año")],
] as const;
/** As many as there are colors. The table has them all. */
const MAX_REASONS = 8;

/** What each hour or day is called in the charts: the day alone, or with its hour of UTC. */
const keyOf = (b: MonitorBucket, hourly: boolean) => (hourly ? new Date(b.start).toISOString().slice(0, 13) : isoDay(b.start));
const hourText = (key: string) => hourOfDay(Number(key.slice(11)));
const hourTitle = (key: string) => `${shortDay(key.slice(0, 10))}, ${hourText(key)} UTC`;
const unknownMs = (b: MonitorBucket) => b.unobservedMs + b.inconclusiveMs;
const lengthOf = (b: MonitorBucket) => b.upMs + b.downMs + b.pausedMs + unknownMs(b);
const reasonsText = (b: MonitorBucket) =>
  Object.entries(b.reasons)
    .map(([reason, n]) => `${reasonText(reason)}: ${int(n)}`)
    .join(", ");

const Charts = ({ history }: { history: MonitorHistory }) => {
  const { buckets, totals } = history;
  const hourly = history.bucketHours === 1;
  const labels = hourly ? { xLabel: history.days > 1 ? hourTitle : hourText, xTitle: hourTitle } : {};
  /** From 0 to 100, which leaves room to see a short outage: the axis goes at least up to 1%. */
  const share = (part: number, b: MonitorBucket) => (lengthOf(b) > 0 ? (part / lengthOf(b)) * 100 : null);
  const reasons = Object.entries(totals.reasons)
    .toSorted((a, b) => b[1] - a[1])
    .slice(0, MAX_REASONS)
    .map(([reason]) => reason);
  const rows = buckets.map((b) => ({
    ...Object.fromEntries(reasons.map((reason) => [reason, b.reasons[reason] ?? 0])),
    day: keyOf(b, hourly),
    down: share(b.downMs, b),
    unknown: share(unknownMs(b), b),
    paused: share(b.pausedMs, b),
    p50: b.p50,
    p95: b.p95,
  }));
  return (
    <>
      <h4>{tr("Time down and unknown, in %", "Tiempo caído y desconocido, en %")}</h4>
      <LineChart
        data={rows}
        series={[
          { key: "down", label: tr("Down", "Caído"), color: slot(0) },
          { key: "unknown", label: tr("Unknown", "Desconocido"), color: slot(1) },
          ...(totals.pausedMs > 0 ? [{ key: "paused", label: tr("Paused", "En pausa"), color: slot(2) }] : []),
        ]}
        format={(v) => shareText(v === null ? null : v / 100, 1)}
        {...labels}
      />
      <h4>{tr("Time to answer", "Tiempo de respuesta")}</h4>
      <p className="muted">
        {tr(
          "Of the checks that went well, from this server and with a new connection each time: DNS, connection, TLS, redirects and answer.",
          "De las comprobaciones que fueron bien, desde este servidor y con una conexión nueva cada vez: DNS, conexión, TLS, redirecciones y respuesta.",
        )}
      </p>
      {totals.p50 === null ? (
        <p className="empty">{tr("No check went well in this period.", "Ninguna comprobación fue bien en este periodo.")}</p>
      ) : (
        <LineChart
          data={rows}
          series={[
            { key: "p50", label: "p50", color: slot(0) },
            { key: "p95", label: "p95", color: slot(1) },
          ]}
          format={(v) => ms(v)}
          {...labels}
        />
      )}
      <h4>
        {tr("Checks that failed or could not look, by reason", "Comprobaciones que fallaron o no pudieron mirar, por motivo")}
      </h4>
      {reasons.length === 0 ? (
        <p className="empty">{tr("None in this period.", "Ninguna en este periodo.")}</p>
      ) : (
        <>
          <Facts items={reasons.map((reason) => ({ label: reasonText(reason), value: int(totals.reasons[reason]) }))} />
          <LineChart
            data={rows}
            series={reasons.map((reason, i) => ({ key: reason, label: reasonText(reason), color: slot(i) }))}
            format={int}
            {...labels}
          />
        </>
      )}
    </>
  );
};

const bucketColumns = (hourly: boolean): Column<MonitorBucket>[] => {
  const time = (key: string, label: string, pick: (b: MonitorBucket) => number): Column<MonitorBucket> => ({
    key,
    label,
    num: true,
    render: (b) => spanText(pick(b)),
    value: (b) => Math.round(pick(b) / 1000),
    csvLabel: `${label} (s)`,
  });
  return [
    {
      key: "start",
      label: hourly ? tr("Hour (UTC)", "Hora (UTC)") : tr("Day (UTC)", "Día (UTC)"),
      render: (b) => (hourly ? hourTitle(keyOf(b, true)) : shortDay(isoDay(b.start))),
      value: (b) => new Date(b.start).toISOString(),
    },
    time("up", tr("Up", "Activo"), (b) => b.upMs),
    time("down", tr("Down", "Caído"), (b) => b.downMs),
    time("inconclusive", tr("Could not look", "No pudo mirar"), (b) => b.inconclusiveMs),
    time("unobserved", tr("Not observed", "Sin observar"), (b) => b.unobservedMs),
    time("paused", tr("Paused", "En pausa"), (b) => b.pausedMs),
    { key: "p50", label: "p50", num: true, render: (b) => ms(b.p50), value: (b) => b.p50, csvLabel: "p50 (ms)" },
    { key: "p95", label: "p95", num: true, render: (b) => ms(b.p95), value: (b) => b.p95, csvLabel: "p95 (ms)" },
    {
      key: "checks",
      label: tr("Checks", "Comprobaciones"),
      num: true,
      render: (b) => int(b.checks.ok + b.checks.failed + b.checks.inconclusive),
      value: (b) => b.checks.ok + b.checks.failed + b.checks.inconclusive,
    },
    { key: "reasons", label: tr("Not well", "Con problemas"), render: (b) => reasonsText(b) || "—", value: reasonsText },
  ];
};
const CHANGES: Column<MonitorChange>[] = [
  { key: "at", label: tr("When (your time)", "Cuándo (tu hora)"), render: (c) => date(c.at) },
  { key: "what", label: tr("What changed", "Qué cambió"), render: changeText },
];

const Totals = ({ history: { totals, from, to } }: { history: MonitorHistory }) => {
  const { checks } = totals;
  const missing =
    totals.availabilityMissing === "few_checks"
      ? tr("Too few checks to say it", "Muy pocas comprobaciones para decirlo")
      : tr("Too little time observed to say it", "Muy poco tiempo observado para decirlo");
  const seen = tr(
    `${shareText(totals.coverage, 1)} of the time observed`,
    `${shareText(totals.coverage, 1)} del tiempo observado`,
  );
  return (
    <>
      <Readings
        items={[
          {
            label: tr("Availability", "Disponibilidad"),
            value: shareText(totals.availability),
            note: totals.availability === null ? `${missing}. ${seen}` : seen,
          },
          {
            label: tr("Time down", "Tiempo caído"),
            value: spanText(totals.downMs),
            note: tr(
              `${int(checks.failed)} of ${int(checks.ok + checks.failed)} checks failed`,
              `Fallaron ${int(checks.failed)} de ${int(checks.ok + checks.failed)} comprobaciones`,
            ),
          },
          { label: tr("Answer, p50", "Respuesta, p50"), value: ms(totals.p50) },
          { label: tr("Answer, p95", "Respuesta, p95"), value: ms(totals.p95) },
        ]}
      />
      <p className="muted">
        {tr(
          `From ${date(from)} to ${date(to)}, your time. Availability is the time up out of the time that checks observed. Each check stands for the time until the next one. Unknown time counts neither as up nor as down:`,
          `Del ${date(from)} al ${date(to)}, en tu hora. La disponibilidad es el tiempo activo entre el tiempo que observaron las comprobaciones. Cada una representa el tiempo hasta la siguiente. El tiempo desconocido no cuenta ni como activo ni como caído:`,
        )}{" "}
        {[
          tr(`${spanText(totals.unobservedMs)} not observed`, `${spanText(totals.unobservedMs)} sin observar`),
          tr(
            `${spanText(totals.inconclusiveMs)} when Pulso could not look`,
            `${spanText(totals.inconclusiveMs)} en que Pulso no pudo mirar`,
          ),
          tr(`${spanText(totals.pausedMs)} paused`, `${spanText(totals.pausedMs)} en pausa`),
        ].join(", ")}
        .
      </p>
    </>
  );
};

export const History = ({ base, monitor }: { base: string; monitor: Monitor }) => {
  const [days, setDays] = useState(7);
  const [target, setTarget] = useState<number | null>(null);
  const [asTable, setAsTable] = useState(false);
  const targetId = useId();
  // Asked again when there is a newer result, a pause or an edit, which moves the next check.
  const query = `days=${days}${target === null ? "" : `&target=${target}`}&at=${monitor.checkedAt ?? 0}.${monitor.nextCheckAt ?? 0}`;
  const { data, error } = useApi<MonitorHistory>(`${base}/monitors/${encodeURIComponent(monitor.id)}/history?${query}`);
  const history = Array.isArray(data?.buckets) ? data : null;
  const columns = bucketColumns(history?.bucketHours === 1);
  const newest = history?.targets[0]?.target;
  return (
    <div className="monitor-history">
      <h3>{tr(`History of ${monitor.name}`, `Historial de ${monitor.name}`)}</h3>
      {monitor.certificate && (
        <p>
          <strong>
            {tr("Certificate", "Certificado")}: {certificateText(monitor.certificate)}.
          </strong>{" "}
          <span className="muted">{certificateDates(monitor.certificate)}</span>
        </p>
      )}
      <div className="monitor-history-tools">
        <div className="seg" role="group" aria-label={tr("Period of the history", "Periodo del historial")}>
          {PERIODS.filter(([n]) => !history || n <= history.keptDays).map(([n, label]) => (
            <button key={n} type="button" aria-pressed={days === n} onClick={() => setDays(n)}>
              {label}
            </button>
          ))}
        </div>
        {history && history.targets.length > 1 && (
          <span className="field">
            <label htmlFor={targetId}>{tr("What it asked for", "Qué consultaba")}</label>
            <select
              id={targetId}
              value={history.target}
              onChange={(e) => setTarget(Number(e.target.value) === newest ? null : Number(e.target.value))}
            >
              {history.targets.map((t) => (
                <option key={t.target} value={t.target}>
                  {t.target === newest
                    ? tr(`What it asks now, since ${date(t.from)}`, `Lo que consulta ahora, desde ${date(t.from)}`)
                    : tr(`Before, until ${date(t.to)}`, `Antes, hasta ${date(t.to)}`)}
                </option>
              ))}
            </select>
          </span>
        )}
        {history && (
          <>
            <button type="button" onClick={() => setAsTable(!asTable)}>
              {asTable ? tr("Show charts", "Ver gráficos") : tr("Show table", "Ver tabla")}
            </button>
            <CsvButton
              report="monitor-history"
              title={tr(`History of ${monitor.name}`, `Historial de ${monitor.name}`)}
              columns={columns}
              rows={history.buckets}
            />
          </>
        )}
      </div>
      {error && (
        <div className="error-box" role="alert">
          {error}
        </div>
      )}
      {!history ? (
        !error && <Loading />
      ) : (
        <>
          {history.targets.length > 1 && (
            <p className="muted">
              {tr(
                "What this monitor asks for changed in this period. Each part is told apart, because it is about something else.",
                "Lo que consulta este monitor cambió en este periodo. Cada parte se cuenta aparte, porque trata de otra cosa.",
              )}
            </p>
          )}
          <Totals history={history} />
          {asTable ? (
            <DataTable rows={history.buckets.toReversed()} columns={columns} limit={24} />
          ) : (
            <Charts history={history} />
          )}
          {history.changes.length > 0 && (
            <>
              <h4>{tr("What changed", "Qué cambió")}</h4>
              <DataTable rows={history.changes} columns={CHANGES} limit={10} />
              {history.omittedChanges > 0 && (
                <p className="muted">
                  {tr(
                    `${int(history.omittedChanges)} older changes are not shown.`,
                    `No se muestran ${int(history.omittedChanges)} cambios anteriores.`,
                  )}
                </p>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
};
