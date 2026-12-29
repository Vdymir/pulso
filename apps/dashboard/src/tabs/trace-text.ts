// What Pulso says about a request with both sides of its trace, in words. It never says that something did not happen.
import type { JoinedRequest, JoinedSpan } from "../api.ts";
import { ms } from "../format.ts";
import { tr } from "../locale.ts";

const word = (table: Record<string, string>, key: string) => (Object.hasOwn(table, key) ? table[key]! : key);

const ANSWERS: Record<string, string> = {
  backend_failed: tr("The backend failed", "Falló el backend"),
  lost_after_backend: tr(
    "The backend received it, and the app got no answer",
    "El backend la recibió y la app se quedó sin respuesta",
  ),
  failed_between: tr("It failed, and the backend reports no error", "Falló, y el backend no informa de ningún error"),
  mostly_backend: tr("Most of the time was in the backend", "La mayor parte del tiempo fue del backend"),
  mostly_outside: tr("Most of the time was outside the backend", "La mayor parte del tiempo fue fuera del backend"),
  both: tr("The time was shared between the backend and the rest", "El tiempo se repartió entre el backend y el resto"),
  unknown: tr("The times of both sides do not fit together", "Los tiempos de los dos lados no encajan"),
};
const NOTES: Record<string, string> = {
  lost_after_backend: tr(
    "The connection was cut, or the app stopped waiting. The backend may have done the work.",
    "Se cortó la conexión o la app dejó de esperar. El backend puede haber hecho el trabajo.",
  ),
  failed_between: tr(
    "A proxy or a load balancer may have answered, or the backend does not mark its errors.",
    "Puede haber respondido un proxy o un balanceador, o el backend no marca sus errores.",
  ),
  unknown: tr(
    "The backend says that it worked for longer than the request lasted.",
    "El backend dice que trabajó más tiempo del que duró la petición.",
  ),
};
export const answerText = (code: string) => word(ANSWERS, code);
export const noteText = (code: string) => (Object.hasOwn(NOTES, code) ? NOTES[code]! : null);

/** "Backend 84 ms, everything else 96 ms": the rest is never called the network. */
export const sharesText = ({ durationMs, outsideMs }: Extract<JoinedRequest["backend"], { state: "received" }>) =>
  outsideMs === null
    ? tr(`Backend ${ms(durationMs)}`, `Backend ${ms(durationMs)}`)
    : tr(
        `Backend ${ms(durationMs)}, everything else ${ms(outsideMs)}`,
        `Backend ${ms(durationMs)}, todo lo demás ${ms(outsideMs)}`,
      );

const NO_BACKEND: Record<string, string> = {
  no_context: tr(
    "The request did not carry the trace: its origin is not listed in the SDK, or the app sent its own header.",
    "La petición no llevaba la traza: su origen no está en la lista del SDK, o la app envió su propia cabecera.",
  ),
  context_unknown: tr(
    "The SDK does not say whether it carried the trace. It is an older version, or the app lists no origins.",
    "El SDK no dice si llevaba la traza. Es una versión anterior, o la app no tiene orígenes en la lista.",
  ),
  no_backend_telemetry: tr("No backend sends its traces to this app.", "Ningún backend envía sus trazas a esta app."),
  expired: tr("It is older than what is kept of the backends.", "Es más antigua que lo que se conserva de los backends."),
  still_arriving: tr("It may still arrive.", "Puede que aún esté por llegar."),
  network: tr(
    "The app got no answer, so it may never have left the phone.",
    "La app no tuvo respuesta, así que puede que no saliera del teléfono.",
  ),
  sampled_out: tr(
    "The backend or a Collector may not have kept this trace.",
    "El backend o un Collector pueden no haber guardado esta traza.",
  ),
  not_instrumented: tr(
    "What answered may not continue traces, such as a proxy, a cache or a service without OpenTelemetry.",
    "Lo que respondió puede no continuar las trazas, como un proxy, una caché o un servicio sin OpenTelemetry.",
  ),
  not_stored: tr(
    "Pulso may have refused it because of a limit or a credential. See the reception of traces.",
    "Pulso puede haberla rechazado por un límite o una credencial. Mira la recepción de trazas.",
  ),
  unavailable: tr(
    "The file with the traces of the backends cannot be read now.",
    "Ahora no se puede leer el archivo con las trazas de los backends.",
  ),
  omitted: tr("It may be among the spans that are not shown.", "Puede estar entre los spans que no se muestran."),
};
const NO_APP: Record<string, string> = {
  no_parent: tr(
    "A backend began this trace itself, as it does when no trace comes with the request.",
    "Un backend empezó esta traza por su cuenta, como hace cuando la petición no trae ninguna.",
  ),
  parent_missing: tr("The span that started them has not arrived.", "El span que los inició no ha llegado."),
  not_recorded: tr(
    "The app may not have recorded it, without consent for performance or because of its sampling.",
    "La app puede no haberlo registrado, sin consentimiento de rendimiento o por su muestreo.",
  ),
  still_arriving: NO_BACKEND.still_arriving!,
  deleted: tr(
    "The data of the person may have expired or been erased.",
    "Los datos de la persona pueden haber caducado o haberse borrado.",
  ),
  other_caller: tr(
    "Something else than this app may have called the backend.",
    "Puede haber llamado al backend algo que no es esta app.",
  ),
  omitted: NO_BACKEND.omitted!,
};
export const noBackendText = (code: string) => word(NO_BACKEND, code);
export const noAppText = (code: string) => word(NO_APP, code);

const PLACED: Record<string, string> = {
  centered: tr("estimated place", "posición estimada"),
  start: tr("lasts longer than its parent", "dura más que su padre"),
};
export const placedText = (span: JoinedSpan) => (span.side === "backend" ? (PLACED[span.placed] ?? "") : "");

export const requestName = (r: JoinedRequest) =>
  r.host === null && r.method === null
    ? r.name
    : `${r.method ?? ""} ${r.host ?? ""}${r.path ?? ""} → ${r.httpStatus || tr("no answer", "sin respuesta")}`.trim();
