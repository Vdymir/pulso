// The external probes of this server: who reports, and when they could not reach it.
import { type ReactNode, useId, useState } from "react";
import { Confirm } from "../access/controls.tsx";
import { api, type Probe, type ProbeOutage, type ProbeSecret, type ProbesReport } from "../api.ts";
import { DataTable } from "../charts.tsx";
import { Dialog } from "../Dialog.tsx";
import { ago, date } from "../format.ts";
import { useApi } from "../hooks.ts";
import { Level } from "../level.tsx";
import { tr } from "../locale.ts";
import { Loading, Section } from "../section.tsx";
import { spanText } from "../tabs/services/text.ts";
import { ProbeCredential, ProbeForm } from "./ProbeForms.tsx";

const DOCS = tr(
  "https://pulso.vdymirlabs.com/docs/reference/external-probes/",
  "https://pulso.vdymirlabs.com/es/docs/reference/external-probes/",
);
const REASONS: Record<string, string> = {
  timeout: tr("No answer in time", "Sin respuesta a tiempo"),
  connection: tr("Could not connect", "No se pudo conectar"),
  dns: tr("The name was not found", "No se encontró el nombre"),
  tls: tr("TLS or certificate error", "Error de TLS o del certificado"),
  http_error: tr("The proxy answered with an error", "El proxy respondió con un error"),
  redirect: tr("The address redirected to another one", "La dirección redirigía a otra"),
  not_pulso: tr("Something else answered", "Respondió otra cosa"),
  database: tr("Pulso could not read its database", "Pulso no podía leer su base de datos"),
  background: tr("Pulso answered, but its alerts or monitors had stopped", "Pulso respondía, pero sin alertas o monitores"),
};
/** A clock that is off by less does not matter to anybody. */
const CLOCK_MS = 2 * 60_000;

const StateOf = ({ probe }: { probe: Probe }) => {
  if (probe.state === "silent") return <Level level="watch">{tr("Not reporting", "No informa")}</Level>;
  if (probe.state === "waiting")
    return <Level level="quiet">{tr("Waiting for its first report", "Esperando su primer informe")}</Level>;
  return <Level level="ok">{tr("Reporting", "Informa")}</Level>;
};

const notesOf = ({ pausedUntil, clockOffsetMs }: Probe): string[] => {
  const notes: string[] = [];
  if (pausedUntil !== null)
    notes.push(
      tr(`Its messages are paused until ${date(pausedUntil)}`, `Sus mensajes están en pausa hasta ${date(pausedUntil)}`),
    );
  if (clockOffsetMs !== null && Math.abs(clockOffsetMs) > CLOCK_MS) {
    const span = spanText(Math.abs(clockOffsetMs));
    notes.push(
      clockOffsetMs > 0
        ? tr(`Its clock is ${span} ahead`, `Su reloj va ${span} adelantado`)
        : tr(`Its clock is ${span} behind`, `Su reloj va ${span} atrasado`),
    );
  }
  return notes;
};

const lasted = ({ startedAt, endedAt, upMs }: ProbeOutage) => {
  const all = spanText(endedAt - startedAt);
  return upMs > 0 ? tr(`${all}, of which it answered ${spanText(upMs)}`, `${all}, de los que respondió ${spanText(upMs)}`) : all;
};

const Outages = ({ probes }: { probes: Probe[] }) => {
  const rows = probes
    .flatMap((probe) => probe.outages.map((outage) => ({ probe: probe.name, ...outage })))
    .sort((a, b) => b.endedAt - a.endedAt);
  return (
    <Section
      title={tr("Outages seen from outside", "Caídas vistas desde fuera")}
      note={tr(
        "According to each probe. They do not change the incidents of your services.",
        "Según cada sonda. No cambian los incidentes de tus servicios.",
      )}
    >
      {rows.length === 0 ? (
        <p className="empty">{tr("No probe has reported an outage.", "Ninguna sonda ha informado de una caída.")}</p>
      ) : (
        <DataTable
          rows={rows}
          columns={[
            { key: "probe", label: tr("Probe", "Sonda"), render: (o) => o.probe },
            { key: "from", label: tr("First failure", "Primer fallo"), render: (o) => date(o.startedAt) },
            { key: "to", label: tr("Answered again", "Volvió a responder"), render: (o) => date(o.endedAt) },
            { key: "lasted", label: tr("Lasted", "Duró"), render: lasted },
            {
              key: "reason",
              label: tr("Last failure", "Último fallo"),
              render: (o) => (Object.hasOwn(REASONS, o.reason) ? REASONS[o.reason] : o.reason),
            },
          ]}
        />
      )}
    </Section>
  );
};

type Open =
  { kind: "form"; probe: Probe | null } | { kind: "rotate" | "delete"; probe: Probe } | { kind: "secret"; created: ProbeSecret };

export const Probes = () => {
  const { data, error, loading, reload } = useApi<ProbesReport>("/api/probes");
  const [open, setOpen] = useState<Open | null>(null);
  const titleId = useId();
  const close = () => setOpen(null);
  const nameOf = (id: string) => data?.destinations.find((d) => d.id === id)?.name ?? id;
  const pathOf = (probe: Probe) => `/api/probes/${encodeURIComponent(probe.id)}`;

  const action = (probe: Probe, kind: "form" | "rotate" | "delete", word: string, label: string): ReactNode => (
    <button
      type="button"
      className={kind === "delete" ? "quiet danger" : "quiet"}
      aria-haspopup="dialog"
      aria-label={label}
      onClick={() => setOpen({ kind, probe })}
    >
      {word}
    </button>
  );

  const dialog = () => {
    if (!open || !data) return null;
    if (open.kind === "form")
      return <ProbeForm titleId={titleId} probe={open.probe} destinations={data.destinations} onSaved={reload} onClose={close} />;
    if (open.kind === "secret") return <ProbeCredential titleId={titleId} created={open.created} onClose={close} />;
    const { probe } = open;
    if (open.kind === "rotate")
      return (
        <Confirm
          titleId={titleId}
          title={tr(`Replace the credential of “${probe.name}”?`, `¿Reemplazar la credencial de «${probe.name}»?`)}
          action={tr("Replace", "Reemplazar")}
          onClose={close}
          onConfirm={async () => {
            const created = await api<ProbeSecret>(`${pathOf(probe)}/credential`, { method: "POST" });
            setOpen({ kind: "secret", created });
            reload();
          }}
        >
          <p>
            {tr(
              "The current one stops working right away. The probe still tells people about outages, but Pulso does not hear from it until you give it the new one.",
              "La actual deja de funcionar al momento. La sonda sigue avisando de las caídas, pero Pulso no sabrá de ella hasta que le des la nueva.",
            )}
          </p>
        </Confirm>
      );
    return (
      <Confirm
        titleId={titleId}
        title={tr(`Delete “${probe.name}”?`, `¿Borrar «${probe.name}»?`)}
        action={tr("Delete", "Borrar")}
        onClose={close}
        onConfirm={async () => {
          await api(pathOf(probe), { method: "DELETE" });
          close();
          reload();
          document.getElementById("security-probes")?.querySelector<HTMLElement>("h2")?.focus();
        }}
      >
        <p>
          {tr(
            "Its credential stops working and the outages that it reported are deleted. Stop the program on its machine too.",
            "Su credencial deja de funcionar y se borran las caídas de las que informó. Detén también el programa en su máquina.",
          )}
        </p>
      </Confirm>
    );
  };

  return (
    <>
      <Section
        id="security-probes"
        className={loading ? "loading" : undefined}
        title={tr("External probes", "Sondas externas")}
        note={tr(
          "Programs on other machines that tell you when Pulso is down.",
          "Programas en otras máquinas que te avisan si Pulso se cae.",
        )}
        tools={
          data ? (
            <button type="button" aria-haspopup="dialog" onClick={() => setOpen({ kind: "form", probe: null })}>
              {tr("Add probe", "Añadir sonda")}
            </button>
          ) : null
        }
      >
        {error && (
          <div className="error-box" role="alert">
            {error}
          </div>
        )}
        {!data && !error && <Loading height={56} />}
        {data && data.probes.length === 0 && (
          <p>
            {tr(
              "No probes yet. Pulso cannot tell you that its own server is down: a probe on another machine can.",
              "Aún no hay sondas. Pulso no puede avisarte de que su propio servidor se cayó: una sonda en otra máquina sí.",
            )}{" "}
            <a href={DOCS} target="_blank" rel="noopener noreferrer">
              {tr("How to run one", "Cómo ejecutar una")}
              <span className="visually-hidden"> {tr("(opens in a new tab)", "(se abre en una pestaña nueva)")}</span>
            </a>
          </p>
        )}
        {data && data.probes.length > 0 && (
          <DataTable
            rows={data.probes}
            columns={[
              {
                key: "name",
                label: tr("Name", "Nombre"),
                render: (p) => (
                  <>
                    <strong>{p.name}</strong>
                    <div className="sub">
                      <code>{p.prefix}…</code>
                    </div>
                  </>
                ),
              },
              {
                key: "state",
                label: tr("State", "Estado"),
                render: (p) => (
                  <>
                    <StateOf probe={p} />
                    {notesOf(p).map((note) => (
                      <div key={note} className="sub">
                        {note}
                      </div>
                    ))}
                  </>
                ),
              },
              {
                key: "last",
                label: tr("Last report", "Último informe"),
                render: (p) =>
                  p.lastReportAt ? <span title={date(p.lastReportAt)}>{ago(p.lastReportAt)}</span> : tr("Never", "Nunca"),
              },
              {
                key: "told",
                label: tr("Told if it stops", "Avisos si deja de informar"),
                render: (p) => (p.destinations.length ? p.destinations.map(nameOf).join(", ") : tr("Nobody", "Nadie")),
              },
              {
                key: "actions",
                label: "",
                render: (p) => (
                  <div className="set-row-acts">
                    {action(p, "form", tr("Edit", "Editar"), tr(`Edit ${p.name}`, `Editar ${p.name}`))}
                    {action(
                      p,
                      "rotate",
                      tr("New credential", "Nueva credencial"),
                      tr(`New credential for ${p.name}`, `Nueva credencial para ${p.name}`),
                    )}
                    {action(p, "delete", tr("Delete", "Borrar"), tr(`Delete ${p.name}`, `Borrar ${p.name}`))}
                  </div>
                ),
              },
            ]}
          />
        )}
        {open && (
          <Dialog labelledBy={titleId} onClose={close}>
            {dialog()}
          </Dialog>
        )}
      </Section>
      {data && data.probes.length > 0 && <Outages probes={data.probes} />}
    </>
  );
};
