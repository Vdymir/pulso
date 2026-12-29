// Whether the logs of the backends arrive, what is left out by choice and what is not stored because of a problem.
import type { BackendLogTelemetry, BackendTelemetry } from "../../api.ts";
import { ago, date, int } from "../../format.ts";
import { Level } from "../../level.tsx";
import { tr } from "../../locale.ts";
import { Facts, Section } from "../../section.tsx";
import { fileState, megabytes, movingText } from "./backend-text.ts";
import { filteredText, logProblems } from "./log-text.ts";

const DOCS = tr(
  "https://pulso.vdymirlabs.com/docs/reference/backend-logs/",
  "https://pulso.vdymirlabs.com/es/docs/reference/backend-logs/",
);
const when = (at: number | null) => (at === null ? tr("Never", "Nunca") : <span title={date(at)}>{ago(at)}</span>);

const StateOf = ({ telemetry, broken }: { telemetry: BackendLogTelemetry; broken: string | null }) => {
  const { enabled, credentials, storage, lastAcceptedAt } = telemetry;
  if (!enabled)
    return (
      <Level level="watch">
        {tr(
          "Whoever runs this server turned it off (PULSO_LOGS=off).",
          "Quien administra este servidor la desactivó (PULSO_LOGS=off).",
        )}
      </Level>
    );
  if (credentials === 0)
    return (
      <Level level="quiet">
        {tr(
          "Off for this app: no credential may write logs. Create one, or change what one writes.",
          "Desactivada en esta app: ninguna credencial puede escribir registros. Crea una, o cambia lo que escribe otra.",
        )}
      </Level>
    );
  if (broken) return <Level level="act">{broken}</Level>;
  if (storage.state === "full")
    return (
      <Level level="act">
        {tr(
          "The space for logs is full. Nothing more is stored until the oldest expire.",
          "El espacio para registros está lleno. No se guarda nada más hasta que caduquen los más antiguos.",
        )}
      </Level>
    );
  if (storage.state === "errors_only")
    return (
      <Level level="act">
        {tr(
          "The space for logs is almost full, so only errors are stored.",
          "El espacio para registros está casi lleno, así que solo se guardan errores.",
        )}
      </Level>
    );
  if (storage.state === "nearly_full")
    return <Level level="watch">{tr("The space for logs is almost full.", "El espacio para registros está casi lleno.")}</Level>;
  if (lastAcceptedAt === null)
    return <Level level="quiet">{tr("Waiting for the first logs.", "Esperando los primeros registros.")}</Level>;
  return <Level level="ok">{tr("Logs are arriving.", "Llegan registros.")}</Level>;
};

export const LogReception = ({
  telemetry,
  file,
  onRefresh,
}: {
  telemetry: BackendLogTelemetry;
  file: Pick<BackendTelemetry, "telemetry">;
  onRefresh: () => void;
}) => {
  const { week, limits, storage, retentionDays } = telemetry;
  const problems = logProblems(week);
  const moving = movingText(file);
  const filtered = filteredText(week.filtered);
  return (
    <Section
      title={tr("Reception of logs", "Recepción de registros")}
      note={tr("From OpenTelemetry, with OTLP over HTTP", "Desde OpenTelemetry, con OTLP por HTTP")}
      tools={
        <button type="button" onClick={onRefresh}>
          {tr("Refresh", "Actualizar")}
        </button>
      }
    >
      <p>
        <StateOf telemetry={telemetry} broken={fileState(file)} />{" "}
        <a href={DOCS} target="_blank" rel="noopener noreferrer">
          {tr("How to send them", "Cómo enviarlos")}
          <span className="visually-hidden"> {tr("(opens in a new tab)", "(se abre en una pestaña nueva)")}</span>
        </a>
      </p>
      {moving && <p>{moving}</p>}
      <Facts
        items={[
          { label: tr("Last logs", "Últimos registros"), value: when(telemetry.lastAcceptedAt) },
          { label: tr("Last problem", "Último problema"), value: when(telemetry.lastProblemAt) },
          { label: tr("Logs in 7 days", "Registros en 7 días"), value: int(week.accepted - week.repeated) },
          { label: tr("Sent again", "Enviados otra vez"), value: int(week.repeated) },
          { label: tr("Space used", "Espacio usado"), value: `${megabytes(storage.bytes)} / ${megabytes(storage.maxBytes)}` },
          { label: tr("Kept for", "Se conservan"), value: `${int(retentionDays)} ${tr("days", "días")}` },
          {
            label: tr("Limit of each credential", "Límite de cada credencial"),
            value: tr(
              `${int(limits.logsPerMinute.credential)} logs per minute`,
              `${int(limits.logsPerMinute.credential)} registros por minuto`,
            ),
          },
        ]}
      />
      {filtered && (
        <p className="muted">
          {tr(
            `Under the level of their credential in 7 days, counted and not stored: ${filtered}.`,
            `Por debajo del nivel de su credencial en 7 días, contados y sin guardar: ${filtered}.`,
          )}
        </p>
      )}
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
