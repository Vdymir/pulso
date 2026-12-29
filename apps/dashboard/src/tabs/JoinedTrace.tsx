// One trace with both sides: the request of the app, what the backends did under it, and whether the time or the failure
// was in one or in the other (protocol/distributed-traces.md).
import { useEffect } from "react";
import type { DistributedTrace, JoinedBackendSpan, JoinedRequest, JoinedSpan } from "../api.ts";
import { counted, date, int, ms } from "../format.ts";
import { useApi } from "../hooks.ts";
import { tr } from "../locale.ts";
import { Loading, Section } from "../section.tsx";
import { spanDetail } from "./services/backend-text.ts";
import { logsLink } from "./services/log-text.ts";
import { sessionPath } from "./Sessions.tsx";
import { answerText, noAppText, noBackendText, noteText, placedText, requestName, sharesText } from "./trace-text.ts";
import { failed, spanDetail as appDetail, spanLabel } from "./Traces.tsx";
import { Waterfall } from "./waterfall.tsx";

/** Two services, or both sides, may use the same id for a span. */
const withKeys = (spans: readonly JoinedSpan[]) => {
  const keyOf = (s: JoinedSpan) => `${s.side}:${s.side === "backend" ? `${s.environment}:${s.service}` : ""}:${s.spanId}`;
  const keys = new Map<string, string[]>();
  for (const s of spans) keys.set(s.spanId, [...(keys.get(s.spanId) ?? []), keyOf(s)]);
  const parentOf = (s: JoinedSpan) => {
    if (s.parentSpanId === null) return null;
    const own = keyOf({ ...s, spanId: s.parentSpanId });
    const found = (keys.get(s.parentSpanId) ?? []).filter(
      (key) => key !== keyOf(s) && (s.side === "backend" || key.startsWith("app:")),
    );
    return found.find((key) => key === own) ?? found.find((key) => key.startsWith("backend:")) ?? found[0] ?? null;
  };
  return spans.map((span) => ({ ...span, spanId: keyOf(span), parentSpanId: parentOf(span) }));
};

const Tree = ({ spans, durationMs }: { spans: readonly JoinedSpan[]; durationMs: number }) => (
  <Waterfall
    spans={withKeys(spans)}
    durationMs={durationMs}
    failed={(s) => (s.side === "app" ? failed(s) : s.status === "error")}
    label={(s) => (
      <>
        <span className="trace-side">{s.side === "app" ? "App" : "Backend"}</span> {s.side === "app" ? spanLabel(s.name) : s.name}
      </>
    )}
    detail={(s) => [s.side === "app" ? appDetail(s) : spanDetail(s), placedText(s)].filter(Boolean).join(", ")}
  />
);

const Reasons = ({ codes, text }: { codes: string[]; text: (code: string) => string }) => (
  <ul className="trace-reasons">
    {codes.map((code) => (
      <li key={code}>{text(code)}</li>
    ))}
  </ul>
);

const Request = ({ appId, request }: { appId: string; request: JoinedRequest }) => {
  const { backend, session } = request;
  const note = backend.state === "received" ? noteText(backend.answer) : null;
  return (
    <li>
      <p>
        <strong>
          {backend.state === "received"
            ? answerText(backend.answer)
            : tr("Nothing received from a backend", "No se ha recibido nada de un backend")}
        </strong>
        <span className="sub">
          {requestName(request)}, {ms(request.durationMs)}
          {backend.state === "received" && `. ${sharesText(backend)}`}
          {backend.state === "received" &&
            backend.entries > 1 &&
            `, ${tr(`${int(backend.entries)} attempts or services`, `${int(backend.entries)} intentos o servicios`)}`}
        </span>
      </p>
      {note && <p className="muted">{note}</p>}
      {backend.state === "not_received" && (
        <>
          <p className="muted">
            {tr(
              "It does not mean that the backend did nothing. Possible reasons:",
              "No quiere decir que el backend no hiciera nada. Motivos posibles:",
            )}
          </p>
          <Reasons codes={backend.reasons} text={noBackendText} />
        </>
      )}
      {session && (
        <a className="go" href={`#${sessionPath(appId, session.userKey, session.id)}`}>
          {tr("See the session", "Ver la sesión")}
        </a>
      )}
    </li>
  );
};

const Unlinked = ({ unlinked, alone }: { unlinked: NonNullable<DistributedTrace["unlinked"]>; alone: boolean }) => (
  <>
    <h3>
      {alone
        ? tr("Nothing received from the app", "No se ha recibido nada de la app")
        : tr("Other spans of the backends in this trace", "Otros spans de los backends en esta traza")}
    </h3>
    <Reasons codes={unlinked.reasons} text={noAppText} />
    <p className="muted">
      {tr(
        `By the clock of the backend, from ${date(unlinked.startedAt)}.`,
        `Según el reloj del backend, desde el ${date(unlinked.startedAt)}.`,
      )}
    </p>
    <Tree spans={unlinked.spans satisfies JoinedBackendSpan[]} durationMs={unlinked.durationMs} />
  </>
);

const LogsOf = ({ appId, traceId }: { appId: string; traceId: string }) => (
  <p>
    <a href={logsLink(appId, { trace: traceId })}>{tr("Logs of this trace", "Registros de esta traza")}</a>{" "}
    <span className="sub">
      {tr("Only if your backends send logs with its ID.", "Solo si tus backends envían registros con su identificador.")}
    </span>
  </p>
);

const Found = ({ appId, trace }: { appId: string; trace: DistributedTrace }) => {
  const omitted = (trace.app?.omittedSpans ?? 0) + (trace.backend?.omittedSpans ?? 0);
  return (
    <>
      {omitted > 0 && (
        <p className="notice">
          {tr(`It has ${int(omitted)} more spans that are not shown.`, `Tiene ${int(omitted)} spans más que no se muestran.`)}
        </p>
      )}
      {trace.requests.length > 0 && (
        <ul className="trace-requests" aria-label={tr("Requests of the app", "Peticiones de la app")}>
          {trace.requests.map((request) => (
            <Request key={request.spanId} appId={appId} request={request} />
          ))}
        </ul>
      )}
      {trace.spans.length > 0 && <Tree spans={trace.spans} durationMs={trace.durationMs} />}
      {trace.spans.some((s) => s.side === "backend") && (
        <p className="performance-note">
          {tr(
            "Phones and backends do not share a clock, so each backend is drawn in the middle of its request. How long it took is measured, and where it goes is an estimate. Everything else includes the network, proxies, queues and the work of the app, and cannot be told apart.",
            "Los teléfonos y los backends no comparten reloj, así que cada backend se dibuja en el centro de su petición. Lo que tardó está medido, y dónde va es una estimación. Todo lo demás incluye la red, los proxies, las colas y el trabajo de la app, y no se puede separar.",
          )}
        </p>
      )}
      {(trace.backend !== null || trace.unlinked) && <LogsOf appId={appId} traceId={trace.traceId} />}
      {trace.unlinked && <Unlinked unlinked={trace.unlinked} alone={trace.app === null} />}
    </>
  );
};

/** It opens under a list or from a link. Its title takes the focus, and the page moves there with it. */
export const JoinedTrace = ({ appId, traceId, onClose }: { appId: string; traceId: string; onClose: () => void }) => {
  const {
    data: loaded,
    error,
    reload,
  } = useApi<DistributedTrace>(`/api/apps/${encodeURIComponent(appId)}/distributed-traces/${encodeURIComponent(traceId)}`);
  const data = loaded?.traceId === traceId ? loaded : null;
  useEffect(() => {
    document.querySelector<HTMLElement>("#joined-trace h2")?.focus();
  }, [traceId]);
  return (
    <Section
      id="joined-trace"
      label={tr("Trace detail", "Detalle de la traza")}
      title={
        <>
          {tr("Trace", "Traza")} <code>{traceId.slice(0, 8)}</code>
        </>
      }
      note={
        data &&
        [
          date(data.app?.startedAt ?? data.unlinked?.startedAt ?? 0),
          counted((data.app?.spans ?? 0) + (data.backend?.spans ?? 0), "span", "spans"),
        ].join(", ")
      }
      tools={
        <button type="button" onClick={onClose}>
          {tr("Close", "Cerrar")}
        </button>
      }
    >
      {error && !data ? (
        <div className="error-box" role="alert">
          {error === tr("Not found", "No encontrado")
            ? tr(
                "Nothing of this trace is stored now. It may have expired.",
                "Ahora no hay nada guardado de esta traza. Puede haber caducado.",
              )
            : error}{" "}
          <button type="button" onClick={reload}>
            {tr("Retry", "Reintentar")}
          </button>
        </div>
      ) : !data ? (
        <Loading rows={4} height={32} />
      ) : (
        <Found appId={appId} trace={data} />
      )}
    </Section>
  );
};
