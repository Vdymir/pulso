// One recommendation about a release, with everything behind it.
import type { MetricEvidence, MetricFinding, RecommendationSettings, ReleaseRecommendation } from "../../api.ts";
import { type Column, DataTable } from "../../charts.tsx";
import { counted, date, int, pct, platformName } from "../../format.ts";
import { Level, LevelIcon } from "../../level.tsx";
import { tr } from "../../locale.ts";
import { Facts, Section } from "../../section.tsx";
import {
  actionOf,
  checkText,
  doubtTexts,
  isBad,
  lackText,
  LIMITS,
  marginText,
  metricName,
  reasonTexts,
  VERDICTS,
} from "./advice-text.ts";
import { SIDE_NAMES } from "./CompareForm.tsx";
import { differenceText, valueText } from "./lines.ts";

type Figure = MetricFinding & { of: MetricEvidence };

const nameOf = (selector: object | null) => (selector ? Object.values(selector).join(" · ") : null);

const columnsOf = (settings: RecommendationSettings): Column<Figure>[] => {
  const side = (name: "baseline" | "candidate"): Column<Figure> => ({
    key: name,
    label: SIDE_NAMES[name],
    num: true,
    render: (f) => {
      const x = f[name];
      return (
        <span className="two compare-two">
          <span>{x ? valueText(f.of.unit, x.value) : "—"}</span>
          <span className="sub">{counted(f.users[name], tr("person", "persona"), tr("people", "personas"))}</span>
        </span>
      );
    },
  });
  return [
    {
      key: "metric",
      label: tr("Metric", "Métrica"),
      render: (f) => (
        <span className="two compare-two">
          <strong className="compare-release">{metricName(f.of.metric)}</strong>
          <span className="sub">{[f.item, f.percentile].filter(Boolean).join(" · ")}</span>
        </span>
      ),
    },
    side("baseline"),
    side("candidate"),
    {
      key: "difference",
      label: tr("Difference", "Diferencia"),
      num: true,
      render: ({ of, difference }) =>
        difference ? (
          <span className="two compare-two">
            <span>{differenceText(of.unit, difference.value)}</span>
            <span className="sub compare-range">
              {tr(
                `${differenceText(of.unit, difference.low)} to ${differenceText(of.unit, difference.high)}`,
                `${differenceText(of.unit, difference.low)} a ${differenceText(of.unit, difference.high)}`,
              )}
            </span>
          </span>
        ) : (
          "—"
        ),
    },
    { key: "margin", label: tr("Margin", "Margen"), num: true, render: (f) => marginText(f.of) },
    {
      key: "verdict",
      label: tr("Verdict", "Veredicto"),
      render: ({ of, verdict, reason }) => (
        <span className="two compare-two">
          {isBad(verdict) ? (
            <span className={`status ${verdict === "harm" ? "act" : "watch"}`}>
              <LevelIcon level={verdict === "harm" ? "act" : "watch"} size={12} />
              {VERDICTS[verdict]}
            </span>
          ) : (
            <span>{VERDICTS[verdict]}</span>
          )}
          <span className="sub">
            {reason
              ? lackText(reason, of.unit, settings)
              : verdict === "harm" && tr(`up to: ${LIMITS[of.action]}`, `hasta: ${LIMITS[of.action]}`)}
          </span>
        </span>
      ),
    },
  ];
};

const NO_FIGURE: Omit<MetricFinding, "verdict"> = {
  item: null,
  percentile: null,
  users: { baseline: 0, candidate: 0 },
  baseline: null,
  candidate: null,
  difference: null,
  reason: "no_data",
};
/** The worst ones first, and one line for each metric without figures. */
const figuresOf = (evidence: MetricEvidence[]): Figure[] => {
  const all = evidence.flatMap((of): Figure[] =>
    of.findings.length > 0 ? of.findings.map((f) => ({ ...f, of })) : [{ ...NO_FIGURE, verdict: "insufficient", of }],
  );
  return [...all.filter((f) => isBad(f.verdict)), ...all.filter((f) => !isBad(f.verdict))];
};

const STATUS: Record<string, string> = {
  active: tr("in progress", "en curso"),
  paused: tr("paused", "en pausa"),
  completed: tr("completed", "completada"),
  cancelled: tr("cancelled", "cancelada"),
  superseded: tr("replaced by a newer one", "sustituida por otra más nueva"),
};

const List = ({ title, items }: { title: string; items: string[] }) =>
  items.length > 0 && (
    <div>
      <h3>{title}</h3>
      <ul className="compare-notes">
        {items.map((text) => (
          <li key={text}>{text}</li>
        ))}
      </ul>
    </div>
  );

export const Advice = ({
  appId,
  data,
  settings,
}: {
  appId: string;
  data: ReleaseRecommendation;
  settings: RecommendationSettings;
}) => {
  const { action, plan, update, rollback, sides, incidents } = data;
  const { label, level, text } = actionOf(action);
  const { rollout } = update ?? {};
  const name = update?.message || nameOf(data.candidate);
  const isPaused = action === "pause" && rollout?.status === "paused";
  const reasons = reasonTexts(data, settings);
  return (
    <Section
      className="advice"
      label={tr(`Recommendation for ${name}`, `Recomendación para ${name}`)}
      title={name}
      note={[platformName(data.platform), update && `${update.channel} · ${update.runtimeVersion}`].filter(Boolean).join(" · ")}
    >
      <p className="advice-action">
        <Level level={level}>{isPaused ? tr("Keep it paused", "Mantener en pausa") : label}</Level>
      </p>
      {text && <p className="explore-prose">{text}</p>}
      <div className="advice-why">
        <List title={tr("Why", "Por qué")} items={reasons} />
        <List title={tr("Why not something stronger", "Por qué no algo más drástico")} items={doubtTexts(data.holds, settings)} />
        <List
          title={tr("Keep in mind", "Ten en cuenta")}
          items={doubtTexts(
            data.doubts.filter((x) => !data.holds.includes(x) && !data.reasons.some((r) => r.code === x)),
            settings,
          )}
        />
        <List
          title={tr("Incidents outside the app", "Incidencias externas")}
          items={incidents.map(
            (x) => `${x.title}, ${date(x.startedAt)} – ${x.endedAt === null ? tr("now", "ahora") : date(x.endedAt)}`,
          )}
        />
      </div>
      <Facts
        items={[
          {
            label: tr("Checks", "Revisiones"),
            value: tr(`${int(plan.check)} of ${int(plan.checks)}`, `${int(plan.check)} de ${int(plan.checks)}`),
          },
          { label: tr("Data until", "Datos hasta"), value: plan.check > 0 ? date(plan.readUntil) : "—" },
          { label: tr("Next check", "Próxima revisión"), value: plan.nextAt ? date(plan.nextAt) : tr("None", "Ninguna") },
          ...(update
            ? [
                {
                  label: tr("Offered to", "Se ofrece a"),
                  value: rollout
                    ? `${pct(rollout.percentage / 100)}, ${STATUS[rollout.status] ?? rollout.status}`
                    : tr("Everyone", "Todas"),
                },
              ]
            : []),
          ...(sides ? [{ label: tr("Seen running it", "Vistas usándola"), value: pct(sides.candidate.observedShare) }] : []),
          ...(data.baseline ? [{ label: tr("Compared with", "Comparada con"), value: nameOf(data.baseline) }] : []),
        ]}
      />
      {sides && (
        <details>
          <summary>{tr("Evidence", "Evidencia")}</summary>
          <DataTable rows={figuresOf(data.evidence)} columns={columnsOf(settings)} />
          <p className="sub set-after">
            {tr(
              "Ranges are wider than in a comparison, because they hold for every check and metric together. A metric without data says nothing good or bad.",
              "Los rangos son más amplios que en una comparación porque valen para todas las revisiones y métricas a la vez. Una métrica sin datos no dice nada bueno ni malo.",
            )}
          </p>
        </details>
      )}
      {rollback && (
        <details open={action === "consider_rollback"}>
          <summary>
            {rollback.verified
              ? tr("Going back: verified", "Volver atrás: verificado")
              : tr("Going back: not verified", "Volver atrás: sin verificar")}
          </summary>
          <ul className="advice-checks">
            {rollback.checks.map(({ check, ok }) => (
              <li key={check}>
                <LevelIcon level={ok ? "ok" : "watch"} size={12} />
                <span>
                  {checkText(check)}
                  <span className="visually-hidden">{ok ? tr(": yes", ": sí") : tr(": no", ": no")}</span>
                </span>
              </li>
            ))}
          </ul>
          <p className="sub set-after">
            {tr(
              "Pulso cannot tell whether the earlier update works with data that this one saved on the device. Check it before going back.",
              "Pulso no puede saber si la actualización anterior funciona con los datos que esta guardó en el dispositivo. Compruébalo antes de volver.",
            )}{" "}
            {rollback.verified && (
              <a href={`#/apps/${appId}/ota`}>
                {tr("Prepare the command in OTA updates", "Prepara el comando en Actualizaciones OTA")}
              </a>
            )}
          </p>
        </details>
      )}
    </Section>
  );
};
