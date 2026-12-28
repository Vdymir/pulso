// The answer of a release comparison: who was compared, what to keep in mind and each figure with its uncertainty.
import type { ReactNode } from "react";
import type { AppInfo, Compared, ComparisonSide, Estimate, ReleaseComparison, Sides } from "../../api.ts";
import { type Column, DataTable } from "../../charts.tsx";
import { CsvButton, ratioHeader } from "../../CsvButton.tsx";
import { type DayRange, isoDay, isoTime } from "../../csv.ts";
import { Definitions } from "../../definitions.tsx";
import { counted, date, int, pct } from "../../format.ts";
import { LevelIcon } from "../../level.tsx";
import { tr } from "../../locale.ts";
import { modulesOf } from "../../modules.ts";
import { Section } from "../../section.tsx";
import { SIDE_NAMES } from "./CompareForm.tsx";
import { FIELDS } from "./draft.ts";
import {
  behaviorLines,
  changeText,
  differenceText,
  type Line,
  noteTexts,
  purchaseLines,
  reasonText,
  RESULTS,
  speedLines,
  stabilityLines,
  valueText,
} from "./lines.ts";

type Side = ComparisonSide & { name: string };

const releaseName = ({ selector }: ComparisonSide) =>
  FIELDS.flatMap(({ id }) => (selector[id] === undefined ? [] : [selector[id]])).join(" · ");
const people = (n: number) => counted(n, tr("person", "persona"), tr("people", "personas"));

const Two = ({ children, sub }: { children: ReactNode; sub: ReactNode }) => (
  <span className="two compare-two">
    <span>{children}</span>
    {sub && <span className="sub">{sub}</span>}
  </span>
);

const offered = ({ offered: offer }: ComparisonSide) =>
  offer === null
    ? tr("Not known", "No se sabe")
    : offer.percentage >= 100
      ? tr("Everyone", "Todas")
      : tr(`${int(offer.percentage)}% of installs`, `${int(offer.percentage)} % de instalaciones`);

const sideColumns = (updates: boolean): Column<Side>[] => [
  {
    key: "r",
    label: tr("Release", "Versión"),
    render: (s) => (
      <Two sub={s.name}>
        <strong className="compare-release">{releaseName(s)}</strong>
      </Two>
    ),
    value: releaseName,
    extra: [{ label: tr("Side", "Lado"), value: (s) => s.name }],
  },
  {
    key: "w",
    label: tr("Compared dates", "Fechas comparadas"),
    render: (s) =>
      s.window ? <Two sub={tr(`to ${date(s.window.to)}`, `a ${date(s.window.to)}`)}>{date(s.window.from)}</Two> : "—",
    csvLabel: tr("Compared from", "Comparada desde"),
    value: (s) => isoTime(s.window?.from),
    extra: [
      { label: tr("Compared to", "Comparada hasta"), value: (s) => isoTime(s.window?.to) },
      { label: tr("First seen", "Vista por primera vez"), value: (s) => isoTime(s.firstSeen) },
      { label: tr("Last seen", "Vista por última vez"), value: (s) => isoTime(s.lastSeen) },
    ],
  },
  {
    key: "u",
    label: tr("People", "Personas"),
    num: true,
    render: (s) => <Two sub={tr(`${int(s.newUsers)} new`, `${int(s.newUsers)} nuevas`)}>{int(s.users)}</Two>,
    value: (s) => s.users,
    extra: [{ label: tr("New people", "Personas nuevas"), value: (s) => s.newUsers }],
  },
  {
    key: "s",
    label: tr("Sessions", "Sesiones"),
    num: true,
    render: (s) => int(s.sessions),
    value: (s) => s.sessions,
  },
  {
    key: "o",
    label: tr("Seen running it", "Vistas usándola"),
    num: true,
    render: (s) => pct(s.observedShare),
    csvLabel: ratioHeader(tr("Seen running it", "Vistas usándola")),
    value: (s) => s.observedShare,
  },
  ...(updates
    ? [
        {
          key: "f",
          label: tr("Offered to, now", "Ofrecida a, ahora"),
          num: true,
          render: offered,
          csvLabel: tr("Offered to, now (%)", "Ofrecida a, ahora (%)"),
          value: (s: Side) => s.offered?.percentage,
        },
      ]
    : []),
];

const rangeText = (unit: Line["unit"], x: Estimate) =>
  tr(
    `${x.low === null ? "?" : valueText(unit, x.low)} to ${x.high === null ? "?" : valueText(unit, x.high)}`,
    `${x.low === null ? "?" : valueText(unit, x.low)} a ${x.high === null ? "?" : valueText(unit, x.high)}`,
  );

const sideColumn = (side: keyof Sides<unknown>): Column<Line> => {
  const label = SIDE_NAMES[side];
  const own = (line: Line) => line.compared[side];
  return {
    key: side,
    label,
    num: true,
    render: (line) => {
      const x = own(line);
      return (
        <Two
          sub={
            <>
              {x && <span className="compare-range">{rangeText(line.unit, x)}</span>}
              <span>{line.sample[side]}</span>
            </>
          }
        >
          {x ? valueText(line.unit, x.value) : "—"}
        </Two>
      );
    },
    value: (line) => own(line)?.value,
    extra: [
      { label: `${label}: ${tr("low", "mínimo")}`, value: (line) => own(line)?.low },
      { label: `${label}: ${tr("high", "máximo")}`, value: (line) => own(line)?.high },
      { label: `${label}: ${tr("people", "personas")}`, value: (line) => line.users[side] },
      { label: `${label}: ${tr("people who did it", "personas que lo hicieron")}`, value: (line) => line.count?.[side] },
      { label: `${label}: ${tr("measurements", "mediciones")}`, value: (line) => line.samples?.[side] },
      { label: `${label}: ${ratioHeader(tr("failed", "con fallo"))}`, value: (line) => line.failed?.[side] },
    ],
  };
};

const Verdict = ({ compared }: { compared: Compared }) =>
  compared.result === "worse" ? (
    <span className="status watch">
      <LevelIcon level="watch" size={12} />
      {RESULTS.worse}
    </span>
  ) : (
    RESULTS[compared.result]
  );

const lineColumns = (data: ReleaseComparison): Column<Line>[] => [
  {
    key: "n",
    label: tr("Measure", "Medida"),
    render: (line) => (
      <Two sub={line.detail}>
        <strong className="compare-release">{line.name}</strong>
      </Two>
    ),
    value: (line) => line.name,
    extra: [
      { label: tr("Detail", "Detalle"), value: (line) => line.detail },
      { label: tr("Unit", "Unidad"), value: (line) => (line.unit === "ms" ? "ms" : tr("ratio 0–1", "proporción 0–1")) },
    ],
  },
  sideColumn("baseline"),
  sideColumn("candidate"),
  {
    key: "d",
    label: tr("Difference", "Diferencia"),
    num: true,
    render: ({ unit, compared: { difference, change } }) =>
      difference ? (
        <Two
          sub={
            <>
              <span className="compare-range">
                {tr(
                  `${differenceText(unit, difference.low)} to ${differenceText(unit, difference.high)}`,
                  `${differenceText(unit, difference.low)} a ${differenceText(unit, difference.high)}`,
                )}
              </span>
              {change !== null && <span>{tr(`${changeText(change)} relative`, `${changeText(change)} relativo`)}</span>}
            </>
          }
        >
          {differenceText(unit, difference.value)}
        </Two>
      ) : (
        "—"
      ),
    value: (line) => line.compared.difference?.value,
    extra: [
      { label: tr("Difference: low", "Diferencia: mínimo"), value: (line) => line.compared.difference?.low },
      { label: tr("Difference: high", "Diferencia: máximo"), value: (line) => line.compared.difference?.high },
      { label: ratioHeader(tr("Relative change", "Cambio relativo")), value: (line) => line.compared.change },
    ],
  },
  {
    key: "e",
    label: tr("Observed", "Observado"),
    render: ({ unit, compared }) => (
      <Two sub={compared.reason && reasonText(compared.reason, data, unit)}>
        <Verdict compared={compared} />
      </Two>
    ),
    value: (line) => RESULTS[line.compared.result],
    extra: [
      {
        label: tr("Why there is not enough evidence", "Por qué falta evidencia"),
        value: ({ unit, compared }) => compared.reason && reasonText(compared.reason, data, unit),
      },
    ],
  },
];

/** What a table leaves out or cannot say, one sentence each. */
const Notes = ({ items }: { items: (string | false)[] }) => {
  const shown = items.filter((x) => x !== false);
  return shown.length === 0 ? null : (
    <ul className="compare-notes sub">
      {shown.map((text) => (
        <li key={text}>{text}</li>
      ))}
    </ul>
  );
};
const total = ({ baseline, candidate }: Sides<number>) => baseline + candidate;
const versus = (sides: Sides<string>) =>
  tr(`${sides.baseline} vs ${sides.candidate}`, `${sides.baseline} frente a ${sides.candidate}`);

const SOURCES: Record<string, string> = {
  process: tr("the process start", "el inicio del proceso"),
  sdk_init: tr("the SDK start", "el inicio del SDK"),
  navigation: tr("the page navigation", "la navegación de la página"),
  custom: tr("a time the app set", "un momento que fijó la app"),
};

export const ComparisonResult = ({ app, data, loading }: { app: AppInfo; data: ReleaseComparison; loading: boolean }) => {
  const modules = modulesOf(app);
  const { metrics: m, coverage } = data;
  const sides: Side[] = (["baseline", "candidate"] as const).map((side) => ({ ...data.sides[side], name: SIDE_NAMES[side] }));
  const windows = sides.flatMap((s) => (s.window ? [s.window] : []));
  const range: DayRange | undefined = windows.length
    ? { from: isoDay(Math.min(...windows.map((w) => w.from))), to: isoDay(Math.max(...windows.map((w) => w.to))) }
    : undefined;
  const columns = lineColumns(data);
  const updates = sides.some((s) => s.selector.updateId !== undefined);
  const table = (report: string, title: string, lines: Line[], notes: (string | false)[], empty?: string) => (
    <Section
      title={title}
      tools={
        <CsvButton
          report={`release-comparison-${report}`}
          title={title}
          columns={columns}
          rows={lines}
          {...(range ? { range } : {})}
          disabled={loading}
        />
      }
    >
      {lines.length > 0 ? <DataTable rows={lines} columns={columns} /> : <p className="empty">{empty}</p>}
      <Notes items={notes} />
    </Section>
  );
  const waiting = m ? Math.max(total(m.purchases.waiting), total(m.conversion?.waiting ?? { baseline: 0, candidate: 0 })) : 0;
  const waitingText =
    waiting > 0 &&
    tr(
      `${people(waiting)} are not counted yet: their ${int(data.followUpHours)} hours have not passed.`,
      `${people(waiting)} aún sin contar: no han pasado sus ${int(data.followUpHours)} horas.`,
    );

  return (
    <>
      <Section
        title={tr("Who was compared", "A quién se comparó")}
        tools={
          <CsvButton
            report="release-comparison-sides"
            title={tr("Who was compared", "A quién se comparó")}
            columns={sideColumns(updates)}
            rows={sides}
            {...(range ? { range } : {})}
            disabled={loading}
          />
        }
      >
        <DataTable rows={sides} columns={sideColumns(updates)} />
        <Notes
          items={[
            ...noteTexts(data),
            updates &&
              tr(
                "A rollout says who may get an update. Only people seen running it are counted.",
                "Un despliegue gradual dice quién puede recibir una actualización. Solo se cuenta a quienes se vio usándola.",
              ),
            coverage.total > 0 &&
              tr(
                `Of ${int(coverage.total)} records on this platform, ${int(coverage.compared)} belong to one of the two releases, ${int(coverage.unknown)} do not say enough and ${int(coverage.withoutUser)} have no person.`,
                `De ${int(coverage.total)} registros de esta plataforma, ${int(coverage.compared)} son de una de las dos versiones, ${int(coverage.unknown)} no dicen lo suficiente y ${int(coverage.withoutUser)} no tienen persona.`,
              ),
          ]}
        />
      </Section>
      {m && (
        <>
          {modules.includes("errors") &&
            table("stability", tr("Stability", "Estabilidad"), stabilityLines(m), [
              tr(
                `Sessions with a crash: ${versus({ baseline: pct(m.crashes.sessions.baseline.rate), candidate: pct(m.crashes.sessions.candidate.rate) })}, without an interval.`,
                `Sesiones con un cierre: ${versus({ baseline: pct(m.crashes.sessions.baseline.rate), candidate: pct(m.crashes.sessions.candidate.rate) })}, sin intervalo.`,
              ),
              m.crashes.sessions.baseline.mixed + m.crashes.sessions.candidate.mixed > 0 &&
                tr(
                  `Sessions that also ran another release and are left out of that figure: ${int(m.crashes.sessions.baseline.mixed + m.crashes.sessions.candidate.mixed)}.`,
                  `Sesiones que también usaron otra versión y quedan fuera de esa cifra: ${int(m.crashes.sessions.baseline.mixed + m.crashes.sessions.candidate.mixed)}.`,
                ),
              m.crashes.detached.baseline.reports + m.crashes.detached.candidate.reports + m.crashes.unplaced > 0 &&
                tr(
                  `Crash reports without a session: ${versus({ baseline: int(m.crashes.detached.baseline.reports), candidate: int(m.crashes.detached.candidate.reports) })}, and ${int(m.crashes.unplaced)} that do not say their release.`,
                  `Informes de cierre sin sesión: ${versus({ baseline: int(m.crashes.detached.baseline.reports), candidate: int(m.crashes.detached.candidate.reports) })}, y ${int(m.crashes.unplaced)} que no dicen su versión.`,
                ),
              total(m.outside) > 0 &&
                tr(
                  `Error reports from people not seen on that release, such as those without analytics consent: ${int(total(m.outside))}.`,
                  `Informes de error de personas no vistas en esa versión, como las que no aceptaron la analítica: ${int(total(m.outside))}.`,
                ),
              tr(
                "People who do not share crash reports look the same as people without crashes.",
                "Quienes no comparten los informes de fallos parecen iguales a quienes no tuvieron ninguno.",
              ),
            ])}
          {modules.includes("performance") &&
            table("speed", tr("Speed", "Velocidad"), speedLines(m), [
              tr(
                "p50 is the middle value, and 5% of measurements are slower than p95.",
                "p50 es el valor central y el 5 % de las mediciones son más lentas que p95.",
              ),
              m.startup.source !== null &&
                tr(
                  `App start counts from ${SOURCES[m.startup.source] ?? m.startup.source}.`,
                  `El arranque cuenta desde ${SOURCES[m.startup.source] ?? m.startup.source}.`,
                ),
              m.startup.leftOut > 0 &&
                tr(
                  `App starts left out because they count from another moment: ${int(m.startup.leftOut)}.`,
                  `Arranques que quedan fuera porque cuentan desde otro momento: ${int(m.startup.leftOut)}.`,
                ),
              m.screens.omitted + m.http.omitted > 0 &&
                tr(
                  `Only the 10 screens and 10 requests with the most measurements are here. Not shown: ${int(m.screens.omitted + m.http.omitted)}.`,
                  `Solo aparecen las 10 pantallas y las 10 peticiones con más mediciones. Sin mostrar: ${int(m.screens.omitted + m.http.omitted)}.`,
                ),
            ])}
          {table(
            "behavior",
            tr("Conversion, activation and funnel", "Conversión, activación y embudo"),
            behaviorLines(m),
            [behaviorLines(m).length > 0 && waitingText],
            tr(
              "Choose the events in “Who and what to measure” and compare again.",
              "Elige los eventos en «A quién y qué medir» y vuelve a comparar.",
            ),
          )}
          {modules.includes("revenue") &&
            table("purchases", tr("Purchases", "Compras"), purchaseLines(m), [
              tr(
                "First payments in production. Stores do not say which release sold them, so each one goes to what its buyer was last seen running.",
                "Primeros pagos en producción. Las tiendas no dicen qué versión los vendió, así que cada uno va a la última versión con la que se vio a quien compró.",
              ),
              m.purchases.unattributed + m.purchases.withoutUser > 0 &&
                tr(
                  `Not counted: ${int(m.purchases.unattributed)} that cannot be placed and ${int(m.purchases.withoutUser)} without a known person.`,
                  `Sin contar: ${int(m.purchases.unattributed)} que no se pueden asignar y ${int(m.purchases.withoutUser)} sin persona conocida.`,
                ),
              waitingText,
            ])}
          <Definitions metrics={["comparisonSides", "comparisonEvidence", "comparisonFollowUp"]} />
        </>
      )}
    </>
  );
};
