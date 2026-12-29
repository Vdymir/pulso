// What happened in the apps during an incident: how strong the evidence is, what is against it and the numbers behind.
import { useId } from "react";
import type { ImpactMeasure, ImpactSegment, IncidentImpact } from "../../api.ts";
import { type Column, DataTable } from "../../charts.tsx";
import { date, int, ms, pct, platformName } from "../../format.ts";
import { useApi } from "../../hooks.ts";
import { Level } from "../../level.tsx";
import { tr } from "../../locale.ts";
import { Facts, Loading, Section } from "../../section.tsx";
import { traceLink } from "./backend-text.ts";
import {
  activityText,
  againstText,
  daysText,
  flowText,
  levelText,
  limitText,
  measureText,
  reachText,
  releaseKind,
  requestText,
  resultText,
  seenText,
  shareOfPeople,
} from "./impact-text.ts";

const comparison = <T extends ImpactMeasure | ImpactSegment>(): Column<T>[] => [
  { key: "outage", label: tr("In the outage", "En la caída"), num: true, render: (x) => shareOfPeople(x.outage) },
  { key: "usual", label: tr("Usually", "Normalmente"), num: true, render: (x) => (x.usual ? pct(x.usual.share) : "—") },
  {
    key: "difference",
    label: tr("Difference and range, in points", "Diferencia y rango, en puntos"),
    num: true,
    render: ({ difference: d }) =>
      d
        ? tr(
            `${points(d.value)} (${points(d.low)} to ${points(d.high)})`,
            `${points(d.value)} (de ${points(d.low)} a ${points(d.high)})`,
          )
        : "—",
  },
  {
    key: "result",
    label: tr("Result", "Resultado"),
    render: ({ result }) => (result === "worse" ? <Level level="watch">{resultText(result)}</Level> : resultText(result)),
  },
];
const points = (x: number) => `${x > 0 ? "+" : ""}${pct(x).replace(/\s?%$/, "")}`;

const measureColumns: Column<ImpactMeasure>[] = [
  {
    key: "measure",
    label: tr("People with", "Personas con"),
    render: (x) => (
      <>
        <strong>{measureText(x.measure)}</strong>
        {x.flow && <div className="sub">{flowText(x.flow)}</div>}
      </>
    ),
  },
  ...comparison<ImpactMeasure>(),
];
const segmentColumns: Column<ImpactSegment>[] = [
  {
    key: "segment",
    label: tr("Platform and version", "Plataforma y versión"),
    render: (x) => `${platformName(x.platform)}${x.version === null ? "" : ` ${x.version}`}`,
  },
  ...comparison<ImpactSegment>(),
];

const List = ({ title, items }: { title: string; items: string[] }) => {
  const id = useId();
  if (items.length === 0) return null;
  return (
    <>
      <h3 id={id}>{title}</h3>
      <ul className="impact-reasons" aria-labelledby={id}>
        {items.map((text) => (
          <li key={text}>{text}</li>
        ))}
      </ul>
    </>
  );
};

const Found = ({ appId, impact: x }: { appId: string; impact: IncidentImpact }) => {
  const app = `#/apps/${encodeURIComponent(appId)}`;
  const { label, level, text } = levelText(x.evidence.level);
  const issueColumns: Column<IncidentImpact["issues"][number]>[] = [
    {
      key: "issue",
      label: tr("Issue", "Incidencia"),
      render: (i) => (
        <a className="go" href={`${app}/errors/${encodeURIComponent(i.id)}`}>
          {`${i.type}: ${i.message}`}
        </a>
      ),
    },
    {
      key: "new",
      label: tr("First seen", "Vista por primera vez"),
      render: (i) => (i.isNew ? tr("In the outage", "En la caída") : tr("Before", "Antes")),
    },
    { key: "people", label: tr("People", "Personas"), num: true, render: (i) => `${int(i.people)} (${pct(i.share)})` },
    { key: "usual", label: tr("Usually", "Normalmente"), num: true, render: (i) => pct(i.usualShare) },
  ];
  const { latency, purchases } = x;
  return (
    <>
      <p>
        <Level level={level}>{label}</Level>
      </p>
      <p>{text}</p>
      <List title={tr("What was seen", "Qué se vio")} items={x.evidence.supports.map(seenText)} />
      <List
        title={tr("What makes it doubtful", "Qué lo hace dudoso")}
        items={x.evidence.against.map((a) => againstText(a.code))}
      />
      <List title={tr("What cannot be said", "Qué no se puede decir")} items={x.evidence.limits.map(limitText)} />
      {x.measures.length > 0 && (
        <>
          <h3>{tr("Compared with the days before", "Comparado con los días anteriores")}</h3>
          <DataTable rows={x.measures} columns={measureColumns} />
          <p className="muted">
            {daysText(x.days)}{" "}
            {tr(
              "Each person counts once a day. The ranges are wider than usual ones, because many things are compared.",
              "Cada persona cuenta una vez al día. Los rangos son más anchos de lo normal, porque se comparan muchas cosas.",
            )}
          </p>
        </>
      )}
      {x.issues.length > 0 && (
        <>
          <h3>{tr("Issues that reached more people than usual", "Incidencias que llegaron a más personas de lo normal")}</h3>
          <DataTable rows={x.issues} columns={issueColumns} />
        </>
      )}
      {x.segments.rows.length > 0 && (
        <>
          <h3>
            {measureText(x.segments.measure)}
            {tr(", by platform and version", ", por plataforma y versión")}
          </h3>
          <DataTable rows={x.segments.rows} columns={segmentColumns} />
        </>
      )}
      {x.segments.omitted > 0 && (
        <p className="muted">
          {tr(
            `${int(x.segments.omitted)} platforms or versions are left out, most often because fewer than 30 people used them.`,
            `Quedan fuera ${int(x.segments.omitted)} plataformas o versiones, casi siempre porque las usaron menos de 30 personas.`,
          )}
        </p>
      )}
      <Facts
        items={[
          {
            label: tr("Requests of this service", "Peticiones de este servicio"),
            value:
              x.join.requests.length === 0
                ? tr("Not known", "No se sabe")
                : `${x.join.requests.map(requestText).join(", ")}${x.join.source === "monitors" ? tr(" (from its monitors)", " (por sus monitores)") : ""}`,
          },
          ...(x.join.sharedWith.length > 0 ? [{ label: tr("Also of", "También de"), value: x.join.sharedWith.join(", ") }] : []),
          { label: tr("People with a session", "Personas con sesión"), value: activityText(x.activity) },
          ...(latency
            ? [
                {
                  label: tr("Requests that went well, p50 and p95", "Peticiones que fueron bien, p50 y p95"),
                  value: tr(
                    `${ms(latency.outage.p50)} and ${ms(latency.outage.p95)}, usually ${ms(latency.usual.p50)} and ${ms(latency.usual.p95)}`,
                    `${ms(latency.outage.p50)} y ${ms(latency.outage.p95)}, normalmente ${ms(latency.usual.p50)} y ${ms(latency.usual.p95)}`,
                  ),
                },
              ]
            : []),
          ...(purchases
            ? [
                {
                  label: tr("People who paid, which decides nothing", "Personas que pagaron, que no decide nada"),
                  value: activityText({ state: "", people: purchases.buyers, usual: purchases.usual }),
                },
              ]
            : []),
          ...(x.releases.length > 0
            ? [
                {
                  label: tr("Releases at the same time", "Versiones a la vez"),
                  value: (
                    <a href={`${app}/releases`}>
                      {x.releases
                        .map((r) =>
                          [releaseKind(r.kind), r.platform && platformName(r.platform), r.name].filter(Boolean).join(" "),
                        )
                        .join(", ")}
                    </a>
                  ),
                },
              ]
            : []),
          ...(x.externalIncidents.length > 0
            ? [
                {
                  label: tr("External incidents", "Incidentes externos"),
                  value: x.externalIncidents.map((i) => i.title).join(", "),
                },
              ]
            : []),
          ...(x.otherIncidents.length > 0
            ? [
                {
                  label: tr("Other services down", "Otros servicios caídos"),
                  value: x.otherIncidents.map((i) => (
                    <a key={i.id} className="impact-link" href={`${app}/services/incidents/${encodeURIComponent(i.id)}`}>
                      {i.service}, {i.monitor}
                    </a>
                  )),
                },
              ]
            : []),
          ...(x.reach && x.reach.failed > 0
            ? [
                {
                  label: tr("Failed requests in your backends", "Peticiones fallidas en tus backends"),
                  value: reachText(x.reach),
                },
              ]
            : []),
          ...(x.traces.length > 0
            ? [
                {
                  label: tr("Traces with a failed request", "Trazas con una petición fallida"),
                  value: x.traces.map((t) => (
                    <a key={t.traceId} className="impact-link" href={traceLink(appId, t.traceId)}>
                      <code>{t.traceId.slice(0, 8)}</code> {date(t.at)}
                    </a>
                  )),
                },
              ]
            : []),
        ]}
      />
      <p>
        {tr("Look further in ", "Míralo más a fondo en ")}
        <a href={`${app}/performance`}>{tr("Performance", "Rendimiento")}</a>,{" "}
        <a href={`${app}/errors`}>{tr("Errors", "Errores")}</a> {tr("and", "y")}{" "}
        <a href={`${app}/funnels`}>{tr("Funnels", "Embudos")}</a>.
      </p>
      <p className="muted">
        {tr(`Worked out on ${date(x.computedAt)}.`, `Calculado el ${date(x.computedAt)}.`)}
        {x.settlesAt > x.computedAt &&
          ` ${tr(`It may still change until ${date(x.settlesAt)}.`, `Aún puede cambiar hasta el ${date(x.settlesAt)}.`)}`}
      </p>
    </>
  );
};

/** It is a heavy question, so it is asked once and then only when somebody wants it. */
export const Impact = ({ appId, path }: { appId: string; path: string }) => {
  const { data, error, loading, reload } = useApi<IncidentImpact>(`${path}/impact`);
  return (
    <Section
      title={tr("What happened in the app meanwhile", "Qué pasó en la app mientras tanto")}
      label={tr("Impact on the app", "Impacto en la app")}
      note={tr("What coincides is not always the cause", "Lo que coincide no siempre es la causa")}
      tools={
        data && (
          <button type="button" disabled={loading} onClick={reload}>
            {loading ? tr("Working it out…", "Calculando…") : tr("Work it out again", "Volver a calcular")}
          </button>
        )
      }
    >
      {error && (
        <div className="error-box" role="alert">
          {error}{" "}
          <button type="button" onClick={reload}>
            {tr("Retry", "Reintentar")}
          </button>
        </div>
      )}
      {data ? <Found appId={appId} impact={data} /> : !error && <Loading />}
    </Section>
  );
};
