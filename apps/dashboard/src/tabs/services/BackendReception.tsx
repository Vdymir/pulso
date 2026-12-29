// Whether what backends send arrives, and why some of it does not.
import type { BackendTelemetry } from "../../api.ts";
import { ago, date, int } from "../../format.ts";
import { Level } from "../../level.tsx";
import { tr } from "../../locale.ts";
import { Facts, Section } from "../../section.tsx";
import { fileState, megabytes, movingText, problemsOf } from "./backend-text.ts";

const DOCS = tr(
  "https://pulso.vdymirlabs.com/docs/reference/backend-traces/",
  "https://pulso.vdymirlabs.com/es/docs/reference/backend-traces/",
);
const when = (at: number | null) => (at === null ? tr("Never", "Nunca") : <span title={date(at)}>{ago(at)}</span>);

const StateOf = ({ telemetry }: { telemetry: BackendTelemetry }) => {
  const { enabled, credentials, storage, lastAcceptedAt } = telemetry;
  const broken = fileState(telemetry);
  if (!enabled)
    return (
      <Level level="watch">
        {tr(
          "Whoever runs this server turned it off (PULSO_TRACES=off).",
          "Quien administra este servidor la desactivó (PULSO_TRACES=off).",
        )}
      </Level>
    );
  if (credentials === 0)
    return (
      <Level level="quiet">
        {tr(
          "Off for this app: without a credential nothing is accepted.",
          "Desactivada en esta app: sin una credencial no se acepta nada.",
        )}
      </Level>
    );
  if (broken) return <Level level="act">{broken}</Level>;
  if (storage.state === "full")
    return (
      <Level level="act">
        {tr(
          "The space for traces is full. Nothing more is stored until the oldest expire.",
          "El espacio para trazas está lleno. No se guarda nada más hasta que caduquen las más antiguas.",
        )}
      </Level>
    );
  if (storage.state === "nearly_full")
    return <Level level="watch">{tr("The space for traces is almost full.", "El espacio para trazas está casi lleno.")}</Level>;
  if (lastAcceptedAt === null)
    return <Level level="quiet">{tr("Waiting for the first spans.", "Esperando los primeros spans.")}</Level>;
  return <Level level="ok">{tr("Spans are arriving.", "Llegan spans.")}</Level>;
};

export const BackendReception = ({ telemetry, onRefresh }: { telemetry: BackendTelemetry; onRefresh: () => void }) => {
  const { week, limits, storage, retentionDays } = telemetry;
  const problems = problemsOf(week);
  const moving = movingText(telemetry);
  return (
    <Section
      title={tr("Reception of traces", "Recepción de trazas")}
      note={tr("From OpenTelemetry, with OTLP over HTTP", "Desde OpenTelemetry, con OTLP por HTTP")}
      tools={
        <button type="button" onClick={onRefresh}>
          {tr("Refresh", "Actualizar")}
        </button>
      }
    >
      <p>
        <StateOf telemetry={telemetry} />{" "}
        <a href={DOCS} target="_blank" rel="noopener noreferrer">
          {tr("How to send them", "Cómo enviarlas")}
          <span className="visually-hidden"> {tr("(opens in a new tab)", "(se abre en una pestaña nueva)")}</span>
        </a>
      </p>
      {moving && <p>{moving}</p>}
      <Facts
        items={[
          { label: tr("Last spans", "Últimos spans"), value: when(telemetry.lastAcceptedAt) },
          { label: tr("Last problem", "Último problema"), value: when(telemetry.lastProblemAt) },
          { label: tr("Spans in 7 days", "Spans en 7 días"), value: int(week.accepted - week.repeated) },
          { label: tr("Sent again", "Enviados otra vez"), value: int(week.repeated) },
          { label: tr("Space used", "Espacio usado"), value: `${megabytes(storage.bytes)} / ${megabytes(storage.maxBytes)}` },
          { label: tr("Kept for", "Se conservan"), value: `${int(retentionDays)} ${tr("days", "días")}` },
          {
            label: tr("Limit of each credential", "Límite de cada credencial"),
            value: tr(
              `${int(limits.spansPerMinute.credential)} spans per minute`,
              `${int(limits.spansPerMinute.credential)} spans por minuto`,
            ),
          },
        ]}
      />
      {problems.length > 0 && (
        <>
          <h3>{tr("Not stored in 7 days", "Sin guardar en 7 días")}</h3>
          <ul>
            {problems.map((problem) => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
        </>
      )}
    </Section>
  );
};
