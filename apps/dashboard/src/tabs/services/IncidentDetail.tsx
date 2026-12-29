// One incident: its evidence, who takes care of it, its timeline and what was told.
import { type FormEvent, type ReactNode, useState } from "react";
import { api, type ServiceIncidentDetail } from "../../api.ts";
import { date } from "../../format.ts";
import { useApi } from "../../hooks.ts";
import { tr } from "../../locale.ts";
import { Loading, Section } from "../../section.tsx";
import { useAccess } from "../../session.tsx";
import { incidentTraces } from "./backend-text.ts";
import { incidentLogs } from "./log-text.ts";
import { entryText, endText, failureText, reasonsText, stageText, startText, windowText } from "./incident-text.ts";
import { Impact } from "./Impact.tsx";
import { IncidentState } from "./Incidents.tsx";
import { useRefresh } from "./refresh.ts";
import { spanText } from "./text.ts";

const Fact = ({ name, children }: { name: string; children: ReactNode }) => (
  <div>
    <dt>{name}</dt>
    <dd>{children}</dd>
  </div>
);

export const IncidentDetail = ({ appId, base, id }: { appId: string; base: string; id: string }) => {
  const path = `${base}/service-incidents/${encodeURIComponent(id)}`;
  const { data, error: loadError, reload, setData } = useApi<ServiceIncidentDetail>(path);
  const canWrite = useAccess().can("write");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  useRefresh(reload);

  const run = async (path: string, method: string, done: string, body?: object) => {
    setBusy(true);
    setError(null);
    setStatus("");
    try {
      setData(await api<ServiceIncidentDetail>(path, { method, ...(body ? { body } : {}) }));
      setStatus(done);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      reload();
      return false;
    } finally {
      setBusy(false);
    }
  };
  const addNote = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || !note.trim()) return;
    if (await run(`${path}/notes`, "POST", tr("Note added.", "Nota añadida."), { text: note.trim() })) setNote("");
  };
  const x = data?.incident;

  return (
    <div className="stack">
      <p>
        <a href={`#/apps/${encodeURIComponent(appId)}/services`}>{tr("All services", "Todos los servicios")}</a>
      </p>
      {loadError && (
        <div className="error-box" role="alert">
          {loadError}{" "}
          <button type="button" onClick={reload}>
            {tr("Retry", "Reintentar")}
          </button>
        </div>
      )}
      <div role="status" className={status ? "muted" : "visually-hidden"}>
        {status}
      </div>
      {error && (
        <div className="error-box" role="alert">
          {error}
        </div>
      )}
      {!x || !data ? (
        !loadError && <Loading />
      ) : (
        <>
          <Section
            title={tr(`Incident of ${x.service}`, `Incidente de ${x.service}`)}
            note={`${x.environment}, ${x.monitor}`}
            tools={
              canWrite &&
              x.state !== "ended" && (
                <button
                  type="button"
                  className={x.acknowledged ? undefined : "primary"}
                  disabled={busy}
                  onClick={() =>
                    void run(
                      `${path}/acknowledgement`,
                      x.acknowledged ? "DELETE" : "PUT",
                      x.acknowledged
                        ? tr("Not acknowledged any more.", "Ya no está reconocido.")
                        : tr("Acknowledged.", "Reconocido."),
                    )
                  }
                >
                  {x.acknowledged ? tr("Withdraw acknowledgement", "Quitar el reconocimiento") : tr("Acknowledge", "Reconocer")}
                </button>
              )
            }
          >
            <p>
              <IncidentState incident={x} />
            </p>
            {x.state === "unknown" && (
              <p className="notice">
                {tr(
                  "Nobody is seeing this monitor now, so it is not known whether it recovered.",
                  "Ahora nadie ve este monitor, así que no se sabe si se ha recuperado.",
                )}
              </p>
            )}
            <dl className="facts">
              <Fact name={tr("First failure", "Primer fallo")}>{startText(x)}</Fact>
              <Fact name={tr("Confirmed", "Confirmado")}>{date(x.detectedAt)}</Fact>
              <Fact name={tr("Last known good", "Última vez bien")}>{date(x.lastOkAt)}</Fact>
              {x.endedAt === null || x.endReason !== "recovered" ? (
                <Fact name={tr("Last failure", "Último fallo")}>{date(x.lastFailureAt)}</Fact>
              ) : (
                <Fact name={tr("First success", "Primer acierto")}>{date(x.endedAt)}</Fact>
              )}
              <Fact name={tr("Seen down for", "Visto caído durante")}>{spanText(x.downMs)}</Fact>
              {x.unobservedMs > 0 && <Fact name={tr("Not observed", "Sin observar")}>{spanText(x.unobservedMs)}</Fact>}
              {x.upMs > 0 && <Fact name={tr("Up in between", "Activo entre medias")}>{spanText(x.upMs)}</Fact>}
              <Fact name={tr("Failed checks", "Comprobaciones fallidas")}>{reasonsText(x)}</Fact>
              <Fact name={tr("First and last answer", "Primera y última respuesta")}>
                {failureText(x.first)} / {failureText(x.last)}
              </Fact>
              {x.endReason !== null && <Fact name={tr("End", "Final")}>{endText(x.endReason)}</Fact>}
              {x.acknowledged && (
                <Fact name={tr("Acknowledged", "Reconocido")}>
                  {x.acknowledged.by}, {date(x.acknowledged.at)}
                </Fact>
              )}
            </dl>
            <p>
              <a href={incidentTraces(appId, x)}>{tr("Backend traces of that time", "Trazas del backend en ese momento")}</a>{" "}
              <a href={incidentLogs(appId, x)}>{tr("Logs of that time", "Registros de ese momento")}</a>{" "}
              <span className="sub">
                {tr(
                  "Only if this service sends them. They happened then, which does not make them the cause, and they do not count in the impact below.",
                  "Solo si este servicio los envía. Ocurrieron entonces, lo que no los convierte en la causa, y no cuentan en el impacto de abajo.",
                )}
              </span>
            </p>
          </Section>
          <Impact appId={appId} path={path} />
          <Section title={tr("Timeline", "Cronología")}>
            <ol className="incident-timeline">
              <li>
                <time>{startText(x)}</time> {tr("It began to fail", "Empezó a fallar")}
              </li>
              {data.timeline.map((entry) => (
                <li key={entry.id}>
                  <time dateTime={new Date(entry.at).toISOString()}>{date(entry.at)}</time>{" "}
                  <span className={entry.kind === "note" ? "incident-note" : undefined}>{entryText(entry)}</span>
                  {entry.by !== null && <span className="sub"> {entry.by}</span>}
                  {entry.kind === "note" && canWrite && (
                    <button
                      type="button"
                      className="quiet danger"
                      disabled={busy}
                      aria-label={tr(`Delete the note “${entry.text}”`, `Borrar la nota «${entry.text}»`)}
                      onClick={() => void run(`${path}/notes/${entry.id}`, "DELETE", tr("Note deleted.", "Nota borrada."))}
                    >
                      {tr("Delete", "Borrar")}
                    </button>
                  )}
                </li>
              ))}
            </ol>
            {canWrite && (
              <form className="set-form" onSubmit={(e) => void addNote(e)}>
                <label className="field">
                  <span>{tr("Add a note", "Añadir una nota")}</span>
                  <textarea rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
                  <small>
                    {tr(
                      "Everyone who can see this app can read it. It is not sent in alerts.",
                      "Puede leerla cualquiera que vea esta app. No se envía en las alertas.",
                    )}
                  </small>
                </label>
                <div className="set-acts">
                  <button disabled={busy || !note.trim()}>{tr("Add note", "Añadir nota")}</button>
                </div>
              </form>
            )}
          </Section>
          {data.maintenance.length > 0 && (
            <Section title={tr("Maintenance meanwhile", "Mantenimiento mientras tanto")}>
              <ul>
                {data.maintenance.map((w) => (
                  <li key={w.id}>
                    {windowText(w)}
                    {w.note && `: ${w.note}`}
                  </li>
                ))}
              </ul>
            </Section>
          )}
          <Section title={tr("Notifications", "Avisos")}>
            {data.notices.length === 0 ? (
              <p className="empty">
                {tr("Nobody was notified. Create a rule in ", "No se avisó a nadie. Crea una regla en ")}
                <a href={`#/apps/${encodeURIComponent(appId)}/alerts`}>{tr("Alerts", "Alertas")}</a>.
              </p>
            ) : (
              <ul>
                {data.notices.map((n) => (
                  <li key={`${n.ruleId}:${n.destination}`}>
                    {n.destination}: {stageText(n.stage)}, {date(n.at)}
                  </li>
                ))}
              </ul>
            )}
          </Section>
        </>
      )}
    </div>
  );
};
