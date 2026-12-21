import type { TabProps } from "../AppView.tsx";
import { useApi } from "../hooks.ts";
import { tr } from "../locale.ts";
import { date, ms, int } from "../format.ts";
type SDK = {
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
};
export function HealthTab({ app }: TabProps) {
  const { data, error, reload } = useApi<SDK[]>("/api/apps/" + app.id + "/sdk-health");
  return (
    <section className="card stack">
      <div className="row">
        <h2>{tr("SDK health", "Salud del SDK")}</h2>
        <button onClick={reload}>{tr("Refresh", "Actualizar")}</button>
      </div>
      <p>
        {tr(
          "Lifetime validation counts, including retries. Platform is taken from the first event with platform metadata. Latency measures server processing.",
          "Validaciones acumuladas, incluidos reintentos. Se usa la primera plataforma indicada en el lote. La latencia mide el procesamiento del servidor.",
        )}
      </p>
      {error && <div className="error-box">{error}</div>}
      {data?.length === 0 && (
        <p>{tr("No batches yet. Check the endpoint and public key.", "Sin lotes. Comprueba la URL y la clave pública.")}</p>
      )}
      {data?.map((r) => (
        <article className="card stack" key={JSON.stringify([r.name, r.version, r.platform])}>
          <h3>
            {r.name} {r.version} · {r.platform} · {r.language}
          </h3>
          <div>
            {tr("Last batch", "Último lote")} {date(r.last_seen)} · {tr("Mean latency", "Latencia media")} {ms(r.latency)}
          </div>
          <div>
            {int(r.accepted)} {tr("accepted", "aceptados")} · {int(r.rejected)} {tr("rejected", "rechazados")} ·{" "}
            {r.compatibility === "v1" ? "Protocol v1" : tr("Check SDK metadata", "Revisa los metadatos del SDK")}
          </div>
          {r.dropped_props > 0 && (
            <div>
              <strong>
                {tr("Properties dropped from reserved events", "Propiedades descartadas en eventos reservados")} ·{" "}
                {int(r.dropped_props)}
              </strong>
              <p className="muted small">
                {tr(
                  "Check the fields and types used for campaign and autocapture events. Counts include retries since this counter was enabled.",
                  "Revisa los campos y tipos de los eventos de campaña y captura automática. El total incluye los reintentos desde que se activó el contador.",
                )}
              </p>
            </div>
          )}
          {r.update && (
            <strong>
              {tr("Available in this server release", "Disponible en esta versión del servidor")} {r.latest}
            </strong>
          )}
          {r.rejected > 0 && (
            <strong>
              {tr("Check event names, timestamps and payload limits.", "Verifica nombres, fechas y límites del evento.")}
            </strong>
          )}
        </article>
      ))}
    </section>
  );
}
