import { useId, useState } from "react";
import { type AlertDestination, api, type Digest, type DigestFrequency, type DigestInput } from "../api.ts";
import { DataTable } from "../charts.tsx";
import { Dialog } from "../Dialog.tsx";
import { locale, tr } from "../locale.ts";

/** Same limits as `digestSchema` in apps/server/src/digests.ts. */
const MAX_DESTINATIONS = 5;
const MAX_DIGESTS = 10;

/** ISO weekdays: index 0 is Monday, sent as 1. */
const WEEKDAYS = [
  tr("Monday", "Lunes"),
  tr("Tuesday", "Martes"),
  tr("Wednesday", "Miércoles"),
  tr("Thursday", "Jueves"),
  tr("Friday", "Viernes"),
  tr("Saturday", "Sábado"),
  tr("Sunday", "Domingo"),
];

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));
const time = (hour: number) => `${String(hour).padStart(2, "0")}:00`;

/** A short sentence describing when a digest is sent. */
export const schedule = (d: Pick<Digest, "frequency" | "weekday" | "hour" | "timeZone">) => {
  const when = `${time(d.hour)} (${d.timeZone})`;
  if (d.frequency === "daily") return tr(`Every day at ${when}`, `Cada día a las ${when}`);
  const day = WEEKDAYS[(d.weekday ?? 1) - 1] as string;
  return tr(`Every ${day} at ${when}`, `Cada ${day.toLowerCase()} a las ${when}`);
};

/** The next send time on the clock of the digest's own time zone. */
export const nextSend = (at: number, timeZone: string) =>
  `${new Date(at).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short", timeZone })} (${timeZone})`;

type Draft = {
  name: string;
  destinations: string[];
  enabled: boolean;
  frequency: DigestFrequency;
  weekday: number;
  hour: number;
  timeZone: string;
};

const draftOf = (digest: Digest | null, destinations: AlertDestination[]): Draft => ({
  name: digest?.name ?? "",
  destinations: digest?.destinations ?? (destinations.length === 1 ? [destinations[0]?.id as string] : []),
  enabled: digest?.enabled ?? true,
  frequency: digest?.frequency ?? "daily",
  weekday: digest?.weekday ?? 1,
  hour: digest?.hour ?? 9,
  timeZone: digest?.timeZone ?? "UTC",
});

const knownTimeZone = (id: string) => {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: id });
    return !/^[+-]/.test(id);
  } catch {
    return false;
  }
};

/** Why a draft cannot be saved, or the request body when it can. */
export const toDigestInput = (d: Draft): { problem: string } | { input: DigestInput } => {
  const name = d.name.trim();
  if (!name || name.length > 80)
    return { problem: tr("Enter a name of up to 80 characters.", "Escribe un nombre de hasta 80 caracteres.") };
  if (d.destinations.length === 0) return { problem: tr("Choose at least one destination.", "Elige al menos un destino.") };
  if (d.destinations.length > MAX_DESTINATIONS)
    return {
      problem: tr(`Choose up to ${MAX_DESTINATIONS} destinations.`, `Elige como máximo ${MAX_DESTINATIONS} destinos.`),
    };
  const timeZone = d.timeZone.trim() || "UTC";
  if (!knownTimeZone(timeZone))
    return {
      problem: tr("Enter a time zone such as Europe/Madrid or UTC.", "Escribe una zona horaria como Europe/Madrid o UTC."),
    };
  return {
    input: {
      name,
      destinations: d.destinations,
      enabled: d.enabled,
      frequency: d.frequency,
      ...(d.frequency === "weekly" ? { weekday: d.weekday } : {}),
      hour: d.hour,
      timeZone,
    },
  };
};

const DigestForm = ({
  base,
  destinations,
  digest,
  onDone,
  onCancel,
}: {
  base: string;
  destinations: AlertDestination[];
  digest: Digest | null;
  onDone: (message: string) => void;
  onCancel: () => void;
}) => {
  const [draft, setDraft] = useState<Draft>(() => draftOf(digest, destinations));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const titleId = useId();
  const zones = useId();
  const zoneHint = useId();
  const update = (next: Partial<Draft>) => {
    setDraft((d) => ({ ...d, ...next }));
    setError(null);
  };

  const submit = async () => {
    const checked = toDigestInput(draft);
    if ("problem" in checked) return setError(checked.problem);
    setBusy(true);
    try {
      await api<Digest>(digest ? `${base}/${encodeURIComponent(digest.id)}` : base, {
        method: digest ? "PUT" : "POST",
        body: checked.input,
      });
      onDone(digest ? tr("Digest saved.", "Resumen guardado.") : tr("Digest created.", "Resumen creado."));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="stack"
      aria-labelledby={titleId}
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy) void submit();
      }}
    >
      <h3 id={titleId}>{digest ? tr("Edit digest", "Editar resumen") : tr("New digest", "Nuevo resumen")}</h3>
      <label className="field">
        <span>{tr("Name", "Nombre")}</span>
        <input value={draft.name} maxLength={80} required onChange={(e) => update({ name: e.target.value })} />
      </label>
      <div className="grid retention-grid">
        <label className="field">
          <span>{tr("Frequency", "Frecuencia")}</span>
          <select value={draft.frequency} onChange={(e) => update({ frequency: e.target.value as DigestFrequency })}>
            <option value="daily">{tr("Daily", "Diaria")}</option>
            <option value="weekly">{tr("Weekly", "Semanal")}</option>
          </select>
        </label>
        {draft.frequency === "weekly" && (
          <label className="field">
            <span>{tr("Day of the week", "Día de la semana")}</span>
            <select value={draft.weekday} onChange={(e) => update({ weekday: Number(e.target.value) })}>
              {WEEKDAYS.map((day, i) => (
                <option key={day} value={i + 1}>
                  {day}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="field">
          <span>{tr("Time", "Hora")}</span>
          <select value={draft.hour} onChange={(e) => update({ hour: Number(e.target.value) })}>
            {Array.from({ length: 24 }, (_, h) => (
              <option key={h} value={h}>
                {time(h)}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>{tr("Time zone", "Zona horaria")}</span>
          <input
            value={draft.timeZone}
            list={zones}
            maxLength={64}
            aria-describedby={zoneHint}
            onChange={(e) => update({ timeZone: e.target.value })}
          />
          <datalist id={zones}>
            {["UTC", ...Intl.supportedValuesOf("timeZone")].map((zone) => (
              <option key={zone} value={zone} />
            ))}
          </datalist>
          <small id={zoneHint} className="muted">
            {tr(
              "An IANA name, such as Europe/Madrid. The digest covers complete days there.",
              "Un nombre IANA, como Europe/Madrid. El resumen cubre días completos de esa zona.",
            )}
          </small>
        </label>
      </div>
      <fieldset className="choices">
        <legend>{tr("Destinations", "Destinos")}</legend>
        {destinations.map((d) => (
          <label key={d.id} className="choice">
            <input
              type="checkbox"
              checked={draft.destinations.includes(d.id)}
              onChange={(e) =>
                update({
                  destinations: e.target.checked ? [...draft.destinations, d.id] : draft.destinations.filter((id) => id !== d.id),
                })
              }
            />
            <span>{d.name}</span>
          </label>
        ))}
      </fieldset>
      <label className="choice">
        <input type="checkbox" checked={draft.enabled} onChange={(e) => update({ enabled: e.target.checked })} />
        <span>
          <strong>{tr("Enabled", "Activado")}</strong>
        </span>
      </label>
      {error && (
        <div className="error-box" role="alert">
          {error}
        </div>
      )}
      <div className="row">
        <button className="primary" aria-disabled={busy}>
          {busy
            ? tr("Saving…", "Guardando…")
            : digest
              ? tr("Save digest", "Guardar resumen")
              : tr("Create digest", "Crear resumen")}
        </button>
        <button type="button" disabled={busy} onClick={onCancel}>
          {tr("Cancel", "Cancelar")}
        </button>
      </div>
    </form>
  );
};

/** Scheduled digests of an app. Outcomes are reported through the tab's own status and error areas. */
export const Digests = ({
  appId,
  destinations,
  digests,
  canManage,
  busy,
  run,
  onSaved,
}: {
  appId: string;
  destinations: AlertDestination[];
  digests: Digest[];
  canManage: boolean;
  busy: boolean;
  /** Runs an API call, reports the outcome and reloads. Resolves to whether it worked. */
  run: (action: () => Promise<unknown>, done: string) => Promise<boolean>;
  onSaved: (message: string) => void;
}) => {
  const base = `/api/apps/${encodeURIComponent(appId)}/digests`;
  const [editing, setEditing] = useState<Digest | "new" | null>(null);
  const [deleting, setDeleting] = useState<Digest | null>(null);
  const title = useId();
  const deleteTitle = useId();
  const names = new Map(destinations.map((d) => [d.id, d.name]));

  return (
    <section className="card stack" aria-labelledby={title}>
      <div className="row" style={{ justifyContent: "space-between" }}>
        <h2 id={title}>{tr("Digests", "Resúmenes")}</h2>
        {canManage && destinations.length > 0 && digests.length < MAX_DIGESTS && editing === null && (
          <button type="button" className="primary" onClick={() => setEditing("new")}>
            {tr("New digest", "Nuevo resumen")}
          </button>
        )}
      </div>
      <p className="muted small" style={{ margin: 0 }}>
        {tr(
          "A daily or weekly summary of the app's main numbers, compared with the period before. What was sent appears in Recent notifications.",
          "Un resumen diario o semanal de las cifras principales de la app, comparadas con el periodo anterior. Lo enviado aparece en Notificaciones recientes.",
        )}
      </p>
      {destinations.length === 0 && (
        <div className="empty">
          {tr(
            "Digests need a destination. See docs/alerts.md to add a webhook, Slack, Discord or email destination.",
            "Los resúmenes necesitan un destino. Consulta docs/alerts.es.md para añadir un webhook, Slack, Discord o email.",
          )}
        </div>
      )}
      {digests.length === 0 ? (
        <div className="empty">{tr("No digests yet.", "Todavía no hay resúmenes.")}</div>
      ) : (
        <DataTable
          rows={digests}
          columns={[
            { key: "name", label: tr("Name", "Nombre"), render: (d) => d.name },
            { key: "schedule", label: tr("Schedule", "Programación"), render: (d) => schedule(d) },
            {
              key: "destinations",
              label: tr("Destinations", "Destinos"),
              render: (d) => d.destinations.map((id) => names.get(id) ?? id).join(", "),
            },
            {
              key: "next",
              label: tr("Next send", "Próximo envío"),
              render: (d) =>
                d.nextRunAt === null ? (
                  <span className="badge">{tr("Paused", "En pausa")}</span>
                ) : (
                  nextSend(d.nextRunAt, d.timeZone)
                ),
            },
            ...(canManage
              ? [
                  {
                    key: "actions",
                    label: tr("Actions", "Acciones"),
                    render: (d: Digest) => (
                      <span className="row actions">
                        <button
                          type="button"
                          disabled={busy}
                          aria-label={tr(`Send ${d.name} now`, `Enviar ${d.name} ahora`)}
                          onClick={() =>
                            void run(
                              () => api(`${base}/${encodeURIComponent(d.id)}/send`, { method: "POST" }),
                              tr(`${d.name} queued as a test.`, `${d.name} en cola como prueba.`),
                            )
                          }
                        >
                          {tr("Send now", "Enviar ahora")}
                        </button>
                        <button type="button" aria-label={tr(`Edit ${d.name}`, `Editar ${d.name}`)} onClick={() => setEditing(d)}>
                          {tr("Edit", "Editar")}
                        </button>
                        <button
                          type="button"
                          className="danger"
                          aria-label={tr(`Delete ${d.name}`, `Borrar ${d.name}`)}
                          onClick={() => setDeleting(d)}
                        >
                          {tr("Delete", "Borrar")}
                        </button>
                      </span>
                    ),
                  },
                ]
              : []),
          ]}
        />
      )}
      {editing !== null && (
        <DigestForm
          key={editing === "new" ? "new" : editing.id}
          base={base}
          destinations={destinations}
          digest={editing === "new" ? null : editing}
          onCancel={() => setEditing(null)}
          onDone={(message) => {
            setEditing(null);
            onSaved(message);
          }}
        />
      )}
      {deleting && (
        <Dialog
          labelledBy={deleteTitle}
          onClose={() => {
            if (!busy) setDeleting(null);
          }}
        >
          <h2 id={deleteTitle}>{tr(`Delete "${deleting.name}"?`, `¿Borrar «${deleting.name}»?`)}</h2>
          <p style={{ margin: 0 }}>
            {tr(
              "The digest stops being sent and its notifications are removed from the history.",
              "El resumen deja de enviarse y sus notificaciones se quitan del historial.",
            )}
          </p>
          <div className="row">
            <button
              type="button"
              className="danger"
              disabled={busy}
              onClick={() =>
                void run(
                  () => api(`${base}/${encodeURIComponent(deleting.id)}`, { method: "DELETE" }),
                  tr("Digest deleted.", "Resumen borrado."),
                ).then((ok) => ok && setDeleting(null))
              }
            >
              {busy ? tr("Deleting…", "Borrando…") : tr("Delete digest", "Borrar resumen")}
            </button>
            <button type="button" data-autofocus disabled={busy} onClick={() => setDeleting(null)}>
              {tr("Cancel", "Cancelar")}
            </button>
          </div>
        </Dialog>
      )}
    </section>
  );
};
