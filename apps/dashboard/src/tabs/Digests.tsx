import "../styles/setup.css";
import { useId, useState } from "react";
import { type AlertDestination, api, type Digest, type DigestFrequency, type DigestInput } from "../api.ts";
import { DataTable } from "../charts.tsx";
import { Dialog } from "../Dialog.tsx";
import { LevelIcon } from "../level.tsx";
import { locale, tr } from "../locale.ts";
import { Section } from "../section.tsx";
import { Sentence, useFormFocus } from "./Settings.tsx";
import { hourOfDay } from "../format.ts";
import { clock } from "../preferences.ts";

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

/** A short sentence describing when a digest is sent. */
export const schedule = (d: Pick<Digest, "frequency" | "weekday" | "hour" | "timeZone">) => {
  const when = `${hourOfDay(d.hour)} (${d.timeZone})`;
  if (d.frequency === "daily") return tr(`Every day at ${when}`, `Cada día a las ${when}`);
  const day = WEEKDAYS[(d.weekday ?? 1) - 1] as string;
  return tr(`Every ${day} at ${when}`, `Cada ${day.toLowerCase()} a las ${when}`);
};

/** The next send time on the clock of the digest's own time zone. */
export const nextSend = (at: number, timeZone: string) =>
  `${new Date(at).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short", timeZone, ...clock() })} (${timeZone})`;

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

type Field = "name" | "destinations" | "timeZone";

const check = (d: Draft): { problem: string; field: Field } | { input: DigestInput } => {
  const name = d.name.trim();
  if (!name || name.length > 80)
    return { problem: tr("Enter a name of up to 80 characters.", "Escribe un nombre de hasta 80 caracteres."), field: "name" };
  if (d.destinations.length === 0)
    return { problem: tr("Choose at least one destination.", "Elige al menos un destino."), field: "destinations" };
  if (d.destinations.length > MAX_DESTINATIONS)
    return {
      problem: tr(`Choose up to ${MAX_DESTINATIONS} destinations.`, `Elige como máximo ${MAX_DESTINATIONS} destinos.`),
      field: "destinations",
    };
  const timeZone = d.timeZone.trim() || "UTC";
  if (!knownTimeZone(timeZone))
    return {
      problem: tr("Enter a time zone such as Europe/Madrid or UTC.", "Escribe una zona horaria como Europe/Madrid o UTC."),
      field: "timeZone",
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

/** Why a draft cannot be saved, or the request body when it can. */
export const toDigestInput = (d: Draft): { problem: string } | { input: DigestInput } => {
  const checked = check(d);
  return "problem" in checked ? { problem: checked.problem } : checked;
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
  const [error, setError] = useState<{ text: string; field?: Field } | null>(null);
  const form = useFormFocus();
  const id = useId();
  const update = (next: Partial<Draft>) => {
    setDraft((d) => ({ ...d, ...next }));
    setError(null);
  };
  const problem = (field: Field) =>
    error?.field === field ? (
      <span className="field-error set-problem" id={`${id}-problem`}>
        <LevelIcon level="act" size={12} />
        {error.text}
      </span>
    ) : null;

  const submit = async () => {
    const checked = check(draft);
    if ("problem" in checked) {
      setError({ text: checked.problem, field: checked.field });
      form.current?.querySelector<HTMLElement>(`[data-field="${checked.field}"]`)?.focus();
      return;
    }
    setBusy(true);
    try {
      await api<Digest>(digest ? `${base}/${encodeURIComponent(digest.id)}` : base, {
        method: digest ? "PUT" : "POST",
        body: checked.input,
      });
      onDone(digest ? tr("Digest saved.", "Resumen guardado.") : tr("Digest created.", "Resumen creado."));
    } catch (err) {
      setError({ text: errorText(err) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      ref={form}
      className="set-form"
      aria-labelledby={`${id}-title`}
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy) void submit();
      }}
    >
      <div className="set-fields">
        <h3 id={`${id}-title`}>{digest ? tr("Edit digest", "Editar resumen") : tr("New digest", "Nuevo resumen")}</h3>
        <div>
          <Sentence
            text={
              draft.frequency === "weekly"
                ? tr(
                    "Send it {frequency} on {weekday} at {hour} in {zone}",
                    "Enviar {frequency}, el {weekday} a las {hour} en {zone}",
                  )
                : tr("Send it {frequency} at {hour} in {zone}", "Enviar {frequency} a las {hour} en {zone}")
            }
            parts={{
              frequency: (
                <select
                  aria-label={tr("Frequency", "Frecuencia")}
                  value={draft.frequency}
                  onChange={(e) => update({ frequency: e.target.value as DigestFrequency })}
                >
                  <option value="daily">{tr("every day", "cada día")}</option>
                  <option value="weekly">{tr("every week", "cada semana")}</option>
                </select>
              ),
              weekday: (
                <select
                  aria-label={tr("Day of the week", "Día de la semana")}
                  value={draft.weekday}
                  onChange={(e) => update({ weekday: Number(e.target.value) })}
                >
                  {WEEKDAYS.map((day, i) => (
                    <option key={day} value={i + 1}>
                      {tr(day, day.toLowerCase())}
                    </option>
                  ))}
                </select>
              ),
              hour: (
                <select
                  aria-label={tr("Time", "Hora")}
                  value={draft.hour}
                  onChange={(e) => update({ hour: Number(e.target.value) })}
                >
                  {Array.from({ length: 24 }, (_, h) => (
                    <option key={h} value={h}>
                      {hourOfDay(h)}
                    </option>
                  ))}
                </select>
              ),
              zone: (
                <>
                  <input
                    className="set-event"
                    aria-label={tr("Time zone", "Zona horaria")}
                    value={draft.timeZone}
                    list={`${id}-zones`}
                    maxLength={64}
                    data-field="timeZone"
                    aria-invalid={error?.field === "timeZone" || undefined}
                    aria-describedby={error?.field === "timeZone" ? `${id}-problem ${id}-zone` : `${id}-zone`}
                    onChange={(e) => update({ timeZone: e.target.value })}
                  />
                  <datalist id={`${id}-zones`}>
                    {[...new Set(["UTC", ...Intl.supportedValuesOf("timeZone")])].map((zone) => (
                      <option key={zone} value={zone} />
                    ))}
                  </datalist>
                </>
              ),
            }}
          />
          {problem("timeZone")}
          <p id={`${id}-zone`} className="sub">
            {tr(
              "The time zone is an IANA name, such as Europe/Madrid. The digest covers complete days there.",
              "La zona horaria es un nombre IANA, como Europe/Madrid. El resumen cubre días completos de esa zona.",
            )}
          </p>
        </div>
        <fieldset className="choices" aria-describedby={error?.field === "destinations" ? `${id}-problem` : undefined}>
          <legend>{tr("Send to", "Enviar a")}</legend>
          {destinations.map((d, i) => (
            <label key={d.id} className="choice">
              <input
                type="checkbox"
                data-field={i === 0 ? "destinations" : undefined}
                checked={draft.destinations.includes(d.id)}
                onChange={(e) =>
                  update({
                    destinations: e.target.checked
                      ? [...draft.destinations, d.id]
                      : draft.destinations.filter((other) => other !== d.id),
                  })
                }
              />
              <span>{d.name}</span>
            </label>
          ))}
          {problem("destinations")}
        </fieldset>
        <label className="field set-name">
          <span>{tr("Name", "Nombre")}</span>
          <input
            value={draft.name}
            maxLength={80}
            required
            data-field="name"
            aria-invalid={error?.field === "name" || undefined}
            aria-describedby={error?.field === "name" ? `${id}-problem` : undefined}
            onChange={(e) => update({ name: e.target.value })}
          />
        </label>
        {problem("name")}
        <label className="choice">
          <input type="checkbox" checked={draft.enabled} onChange={(e) => update({ enabled: e.target.checked })} />
          <span>
            <strong>{tr("Enabled", "Activado")}</strong>
          </span>
        </label>
        {error && (
          <div className="error-box" role="alert">
            {error.text}
          </div>
        )}
        <div className="set-acts">
          <button className="primary" aria-disabled={busy}>
            {busy
              ? tr("Saving…", "Guardando…")
              : digest
                ? tr("Save digest", "Guardar resumen")
                : tr("Create digest", "Crear resumen")}
          </button>
          <button type="button" className="quiet" disabled={busy} onClick={onCancel}>
            {tr("Cancel", "Cancelar")}
          </button>
        </div>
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
  error,
  onDeleting,
}: {
  appId: string;
  destinations: AlertDestination[];
  digests: Digest[];
  canManage: boolean;
  busy: boolean;
  /** Runs an API call, reports the outcome and reloads. Resolves to whether it worked. */
  run: (action: () => Promise<unknown>, done: string) => Promise<boolean>;
  onSaved: (message: string) => void;
  /** What went wrong in the last call. The dialog that deletes a digest shows it, over the page. */
  error?: string | null;
  /** Called when that dialog opens and closes, so the page does not show the error behind it. */
  onDeleting?: (open: boolean) => void;
}) => {
  const base = `/api/apps/${encodeURIComponent(appId)}/digests`;
  const [editing, setEditing] = useState<Digest | "new" | null>(null);
  const [deleting, setDeletingDigest] = useState<Digest | null>(null);
  const setDeleting = (digest: Digest | null) => {
    setDeletingDigest(digest);
    onDeleting?.(digest !== null);
  };
  const deleteTitle = useId();
  const names = new Map(destinations.map((d) => [d.id, d.name]));

  return (
    <Section
      id="digests"
      title={tr("Digests", "Resúmenes")}
      note={tr(
        "The app’s main numbers, compared with the period before",
        "Las cifras principales de la app, comparadas con el periodo anterior",
      )}
      tools={
        canManage &&
        destinations.length > 0 &&
        digests.length < MAX_DIGESTS && (
          <button type="button" hidden={editing !== null} onClick={() => setEditing("new")}>
            {tr("New digest", "Nuevo resumen")}
          </button>
        )
      }
    >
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
      {destinations.length === 0 && (
        <p className="empty">
          {tr(
            "Digests need a destination. See docs/alerts.md to add a webhook, Slack, Teams, Discord or email destination.",
            "Los resúmenes necesitan un destino. Consulta docs/alerts.es.md para añadir un webhook, Slack, Teams, Discord o email.",
          )}
        </p>
      )}
      {digests.length > 0 ? (
        <DataTable
          rows={digests}
          columns={[
            { key: "name", label: tr("Name", "Nombre"), render: (d) => <strong>{d.name}</strong> },
            { key: "schedule", label: tr("Schedule", "Programación"), render: (d) => <span>{schedule(d)}</span> },
            {
              key: "destinations",
              label: tr("Sends to", "Avisa a"),
              render: (d) => d.destinations.map((id) => names.get(id) ?? id).join(", "),
            },
            {
              key: "next",
              label: tr("Next send", "Próximo envío"),
              render: (d) => (d.nextRunAt === null ? tr("Paused", "En pausa") : <span>{nextSend(d.nextRunAt, d.timeZone)}</span>),
            },
            ...(canManage
              ? [
                  {
                    key: "actions",
                    label: "",
                    render: (d: Digest) => (
                      <span className="set-row-acts">
                        <button
                          type="button"
                          className="quiet"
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
                        <button
                          type="button"
                          className="quiet"
                          aria-label={tr(`Edit ${d.name}`, `Editar ${d.name}`)}
                          onClick={() => setEditing(d)}
                        >
                          {tr("Edit", "Editar")}
                        </button>
                        <button
                          type="button"
                          className="quiet danger"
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
      ) : (
        destinations.length > 0 &&
        editing === null && (
          <div className="set-empty">
            <h3>{tr("No digests yet", "Todavía no hay resúmenes")}</h3>
            <p>
              {tr(
                "A digest sends a short summary every day or every week. What was sent appears in Recent notifications.",
                "Un resumen llega cada día o cada semana con lo más importante. Lo enviado aparece en Notificaciones recientes.",
              )}
            </p>
          </div>
        )
      )}
      {deleting && (
        <Dialog
          labelledBy={deleteTitle}
          onClose={() => {
            if (!busy) setDeleting(null);
          }}
        >
          <h2 id={deleteTitle}>{tr(`Delete "${deleting.name}"?`, `¿Borrar «${deleting.name}»?`)}</h2>
          <p>
            {tr(
              "The digest stops being sent and its notifications are removed from the history.",
              "El resumen deja de enviarse y sus notificaciones se quitan del historial.",
            )}
          </p>
          {error && (
            <div className="error-box" role="alert">
              {error}
            </div>
          )}
          <div className="set-acts">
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
    </Section>
  );
};
