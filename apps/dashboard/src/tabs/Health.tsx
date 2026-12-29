import "../styles/setup.css";
import type { TabProps } from "../AppView.tsx";
import { type Column, DataTable } from "../charts.tsx";
import { date, int, ms } from "../format.ts";
import { useApi } from "../hooks.ts";
import { Level, LevelIcon } from "../level.tsx";
import { tr } from "../locale.ts";
import { Loading, Section } from "../section.tsx";

export interface Sdk {
  name: string;
  version: string;
  platform: string;
  language: string;
  accepted: number;
  rejected: number;
  dropped_props: number;
  last_seen: number;
  latency: number;
  compatibility: string;
  latest?: string;
  update: boolean;
}

/** What to do about an SDK, most important first. `problem` means data is being lost or misread. */
export const sdkAdvice = (sdk: Sdk): { problem: boolean; text: string; detail?: string }[] => [
  ...(sdk.rejected > 0
    ? [
        {
          problem: true,
          text: tr("Check event names, timestamps and payload limits.", "Verifica nombres, fechas y límites del evento."),
        },
      ]
    : []),
  ...(sdk.dropped_props > 0
    ? [
        {
          problem: true,
          text: `${tr("Properties dropped from reserved events", "Propiedades descartadas en eventos reservados")} · ${int(sdk.dropped_props)}`,
          detail: tr(
            "Check the fields and types used for campaign and autocapture events. Counts include retries since this counter was enabled.",
            "Revisa los campos y tipos de los eventos de campaña y captura automática. El total incluye los reintentos desde que se activó el contador.",
          ),
        },
      ]
    : []),
  ...(sdk.compatibility !== "v1" && sdk.name !== "others"
    ? [{ problem: true, text: tr("Check SDK metadata", "Revisa los metadatos del SDK") }]
    : []),
  ...(sdk.update
    ? [
        {
          problem: false,
          text: tr(
            `Update to ${sdk.latest}, available in this server release.`,
            `Actualiza a la ${sdk.latest}, disponible en esta versión del servidor.`,
          ),
        },
      ]
    : []),
];

/** Problems first, then updates, then the rest; the latest batch first within each. */
export const byNeed = (sdks: readonly Sdk[]) => {
  const need = (sdk: Sdk) => {
    const advice = sdkAdvice(sdk);
    return advice.some((a) => a.problem) ? 0 : advice.length > 0 ? 1 : 2;
  };
  return [...sdks].sort((a, b) => need(a) - need(b) || b.last_seen - a.last_seen);
};

export function HealthTab({ app }: TabProps) {
  const { data, error, reload, loading } = useApi<Sdk[]>(`/api/apps/${app.id}/sdk-health`);
  const columns: Column<Sdk>[] = [
    {
      key: "s",
      label: "SDK",
      render: (r) => (
        <>
          <strong>
            {r.name === "others"
              ? tr("Other combinations", "Otras combinaciones")
              : [r.name, r.version].filter((v) => v !== "—").join(" ")}
          </strong>
          <div className="sub">
            {r.name === "others" && tr("Over the 200 that are listed for an app", "Por encima de las 200 que se listan por app")}
            {[r.platform, r.language, r.name !== "others" && r.compatibility === "v1" ? "Protocol v1" : null]
              .filter((v) => v && v !== "—")
              .join(" · ")}
          </div>
        </>
      ),
    },
    { key: "b", label: tr("Last batch", "Último lote"), render: (r) => date(r.last_seen) },
    { key: "a", label: tr("Accepted", "Aceptados"), num: true, render: (r) => int(r.accepted) },
    { key: "r", label: tr("Rejected", "Rechazados"), num: true, render: (r) => int(r.rejected) },
    { key: "l", label: tr("Mean latency", "Latencia media"), num: true, render: (r) => ms(r.latency) },
    {
      key: "w",
      label: tr("What to do", "Qué hacer"),
      render: (r) => {
        const advice = sdkAdvice(r);
        if (advice.length === 0) return <span className="muted">{tr("Nothing", "Nada")}</span>;
        return (
          <div className="set-advice">
            {advice.map((a) => (
              <div key={a.text}>
                {a.problem ? <Level level="watch">{a.text}</Level> : a.text}
                {a.detail && <div className="sub">{a.detail}</div>}
              </div>
            ))}
          </div>
        );
      },
    },
  ];
  const problems = data?.filter((sdk) => sdkAdvice(sdk).some((a) => a.problem)).length ?? 0;
  return (
    <Section
      title={tr("SDKs that send data", "SDK que envían datos")}
      note={
        problems > 0 ? (
          <span className="status watch">
            <LevelIcon level="watch" size={12} />
            {problems === 1
              ? tr("1 needs a look", "1 necesita revisión")
              : tr(`${problems} need a look`, `${problems} necesitan revisión`)}
          </span>
        ) : undefined
      }
      tools={
        <button type="button" onClick={reload}>
          {tr("Refresh", "Actualizar")}
        </button>
      }
    >
      {error && (
        <div className="error-box" role="alert">
          {error}
        </div>
      )}
      {!data && !error && <Loading height={56} />}
      {data?.length === 0 && (
        <div className="set-empty">
          <h3>{tr("No batches yet", "Todavía no hay lotes")}</h3>
          <p>{tr("Check the endpoint and public key.", "Comprueba la URL y la clave pública.")}</p>
        </div>
      )}
      {data && data.length > 0 && (
        <div className={loading ? "loading" : undefined}>
          <DataTable rows={byNeed(data)} columns={columns} />
          <p className="sub set-after">
            {tr(
              "Lifetime validation counts, including retries. Platform is taken from the first event with platform metadata. Latency measures server processing.",
              "Validaciones acumuladas, incluidos reintentos. Se usa la primera plataforma indicada en el lote. La latencia mide el procesamiento del servidor.",
            )}
          </p>
        </div>
      )}
    </Section>
  );
}
