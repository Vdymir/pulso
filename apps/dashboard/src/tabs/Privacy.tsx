import "../styles/setup.css";
import { X } from "lucide-react";
import { useId, useRef, useState } from "react";
import type { TabProps } from "../AppView.tsx";
import {
  api,
  type PrivacyDeleted,
  type PrivacySaved,
  type PrivacySettings,
  type PrivacyState,
  type RetentionKey,
} from "../api.ts";
import { Dialog } from "../Dialog.tsx";
import { date, int } from "../format.ts";
import { useApi } from "../hooks.ts";
import { Level, LevelIcon } from "../level.tsx";
import { tr } from "../locale.ts";
import { Loading } from "../section.tsx";
import { useAccess } from "../session.tsx";
import { Setting } from "./Settings.tsx";

/** Same limits as `privacySchema` in apps/server/src/privacy.ts. */
const MAX_KEYS = 50;
const KEY_PATTERN = /^[\w.-]+$/;
const PERIODS = [30, 90, 180, 365, 730];

const RETENTION: { key: RetentionKey; label: string; covers: string; description: string }[] = [
  {
    key: "analyticsDays",
    label: tr("Analytics", "Analítica"),
    covers: tr("Events, sessions, performance and user profiles", "Eventos, sesiones, rendimiento y perfiles de usuario"),
    description: tr(
      "Deletes events, sessions, performance samples, survey responses and the profiles of users not seen since then.",
      "Borra eventos, sesiones, mediciones de rendimiento, respuestas a encuestas y los perfiles de usuarios que no se han visto desde entonces.",
    ),
  },
  {
    key: "errorsDays",
    label: tr("Errors", "Errores"),
    covers: tr("Error and crash occurrences", "Apariciones de errores y cierres"),
    description: tr(
      "Deletes error and crash occurrences. Issues with no occurrence left disappear.",
      "Borra las apariciones de errores y cierres. Las incidencias sin apariciones restantes desaparecen.",
    ),
  },
  {
    key: "feedbackDays",
    label: "Feedback",
    covers: tr("Feedback entries", "Entradas de feedback"),
    description: tr(
      "Deletes feedback entries, with their message and screenshot.",
      "Borra las entradas de feedback, con su mensaje y su captura.",
    ),
  },
  {
    key: "screenshotDays",
    label: tr("Screenshots", "Capturas"),
    covers: tr("Feedback screenshots (the feedback text is kept)", "Capturas del feedback (el texto se conserva)"),
    description: tr(
      "Removes only the screenshot image from feedback. The message stays.",
      "Quita solo la imagen de la captura del feedback. El mensaje se conserva.",
    ),
  },
  {
    key: "revenueDays",
    label: tr("Revenue", "Ingresos"),
    covers: tr("RevenueCat purchase events", "Eventos de compra de RevenueCat"),
    description: tr(
      "Deletes RevenueCat purchase events. Revenue history, MRR and LTV lose that period.",
      "Borra los eventos de compra de RevenueCat. El historial de ingresos, el MRR y el LTV pierden ese periodo.",
    ),
  },
];

const DELETED: { key: keyof PrivacyDeleted; one: string; many: string }[] = [
  { key: "events", one: tr("event", "evento"), many: tr("events", "eventos") },
  { key: "sessions", one: tr("session", "sesión"), many: tr("sessions", "sesiones") },
  {
    key: "perf",
    one: tr("performance sample", "medición de rendimiento"),
    many: tr("performance samples", "mediciones de rendimiento"),
  },
  { key: "users", one: tr("user profile", "perfil de usuario"), many: tr("user profiles", "perfiles de usuario") },
  {
    key: "surveyResponses",
    one: tr("survey response", "respuesta a encuestas"),
    many: tr("survey responses", "respuestas a encuestas"),
  },
  { key: "errors", one: tr("error", "error"), many: tr("errors", "errores") },
  { key: "issues", one: tr("issue", "incidencia"), many: tr("issues", "incidencias") },
  { key: "feedback", one: tr("feedback entry", "entrada de feedback"), many: tr("feedback entries", "entradas de feedback") },
  { key: "screenshots", one: tr("screenshot", "captura"), many: tr("screenshots", "capturas") },
  { key: "revenue", one: tr("purchase event", "evento de compra"), many: tr("purchase events", "eventos de compra") },
];

const daysLabel = (days: number) =>
  days === 365
    ? tr("365 days (1 year)", "365 días (1 año)")
    : days === 730
      ? tr("730 days (2 years)", "730 días (2 años)")
      : tr(`${days} days`, `${days} días`);

/** Why a new extra key is not valid, or null when it can be added. */
export const keyProblem = (key: string, keys: readonly string[]): string | null => {
  if (key.length < 2 || key.length > 60) return tr("Use 2 to 60 characters.", "Usa de 2 a 60 caracteres.");
  if (!KEY_PATTERN.test(key)) return tr("Use only letters, digits and _ . -", "Usa solo letras sin acentos, números y _ . -");
  if (keys.includes(key)) return tr("That key is already in the list.", "Esa clave ya está en la lista.");
  if (keys.length >= MAX_KEYS) return tr(`You can add up to ${MAX_KEYS} keys.`, `Puedes añadir hasta ${MAX_KEYS} claves.`);
  return null;
};

/** Retention periods that get shorter (or stop being "forever") when going from `before` to `after`. */
export const shortened = (before: PrivacySettings["retention"], after: PrivacySettings["retention"]) =>
  RETENTION.filter(({ key }) => {
    const next = after[key];
    const prev = before[key];
    return next !== null && (prev === null || next < prev);
  });

const deletedSummary = (deleted: PrivacyDeleted) =>
  DELETED.filter(({ key }) => deleted[key] > 0)
    .map(({ key, one, many }) => `${int(deleted[key])} ${deleted[key] === 1 ? one : many}`)
    .join(", ");

const settingsOf = ({ scrub, scrubKeys, retention }: PrivacySettings): PrivacySettings => ({
  scrub,
  scrubKeys,
  retention: { ...retention },
});
const same = (a: PrivacySettings, b: PrivacySettings) => JSON.stringify(settingsOf(a)) === JSON.stringify(settingsOf(b));
const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** The extra keys to redact, with an input to add more when the settings can be edited. */
const KeyEditor = ({
  keys,
  readOnly,
  hintId,
  onChange,
}: {
  keys: string[];
  readOnly: boolean;
  /** The element that says what the keys do. */
  hintId: string;
  onChange: (keys: string[]) => void;
}) => {
  const [value, setValue] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const problemId = useId();
  const add = () => {
    const key = value.trim().toLowerCase();
    const why = keyProblem(key, keys);
    setProblem(why);
    if (why) return;
    onChange([...keys, key]);
    setValue("");
  };
  return (
    <div className="set-tight set-fields">
      {keys.length > 0 ? (
        <ul className="chips" aria-label={tr("Extra keys", "Claves adicionales")}>
          {keys.map((key) => (
            <li key={key} className="chip">
              <code>{key}</code>
              {!readOnly && (
                <button
                  type="button"
                  aria-label={tr(`Remove ${key}`, `Quitar ${key}`)}
                  onClick={() => {
                    onChange(keys.filter((k) => k !== key));
                    input.current?.focus();
                  }}
                >
                  <X size={14} aria-hidden="true" />
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">{tr("No extra keys.", "Sin claves adicionales.")}</p>
      )}
      {!readOnly && (
        <>
          <div className="set-line">
            <input
              ref={input}
              value={value}
              maxLength={60}
              autoComplete="off"
              spellCheck={false}
              aria-label={tr("New key", "Nueva clave")}
              aria-describedby={problem ? `${hintId} ${problemId}` : hintId}
              aria-invalid={problem ? true : undefined}
              placeholder={tr("address", "direccion")}
              onChange={(e) => {
                setValue(e.target.value);
                setProblem(null);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  add();
                }
              }}
            />
            <button type="button" disabled={!value.trim()} onClick={add}>
              {tr("Add key", "Añadir clave")}
            </button>
          </div>
          {problem && (
            <p id={problemId} className="field-error set-problem" role="alert">
              <LevelIcon level="act" size={12} />
              {problem}
            </p>
          )}
        </>
      )}
    </div>
  );
};

const RetentionSelect = ({
  item,
  value,
  saved,
  readOnly,
  onChange,
}: {
  item: (typeof RETENTION)[number];
  value: number | null;
  saved: number | null;
  readOnly: boolean;
  onChange: (value: number | null) => void;
}) => {
  const id = useId();
  // A period set through the API that is not one of the presets still shows as itself.
  const options = [...new Set([...PERIODS, ...[saved, value].filter((d): d is number => d !== null)])].sort((a, b) => a - b);
  const shorter = value !== null && (saved === null || value < saved);
  return (
    <div className="set-period">
      <label className="field">
        <span>{item.label}</span>
        <select
          value={value === null ? "forever" : String(value)}
          disabled={readOnly}
          aria-describedby={`${id}-description`}
          onChange={(e) => onChange(e.target.value === "forever" ? null : Number(e.target.value))}
        >
          <option value="forever">{tr("Keep forever", "Conservar siempre")}</option>
          {options.map((days) => (
            <option key={days} value={days}>
              {daysLabel(days)}
            </option>
          ))}
        </select>
      </label>
      <div id={`${id}-description`}>
        <p className="sub">{item.description}</p>
        {shorter && (
          <Level level="watch">
            {tr(`Saving deletes what is older than ${value} days`, `Al guardar se borra lo que tenga más de ${value} días`)}
          </Level>
        )}
      </div>
    </div>
  );
};

const PrivacyForm = ({ appId, initial }: { appId: string; initial: PrivacyState }) => {
  const canManage = useAccess().can("manage");
  const readOnly = !canManage;
  const [saved, setSaved] = useState(initial);
  const [draft, setDraft] = useState<PrivacySettings>(() => settingsOf(initial));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const scrubHint = useId();
  const keysHint = useId();
  const confirmTitle = useId();
  const dirty = !same(draft, saved);
  const shorter = shortened(saved.retention, draft.retention);

  const update = (next: Partial<PrivacySettings>) => {
    setDraft((d) => ({ ...d, ...next }));
    setStatus("");
  };
  const setRetention = (key: RetentionKey, value: number | null) => update({ retention: { ...draft.retention, [key]: value } });

  const save = async () => {
    setBusy(true);
    setError(null);
    setConfirmError(null);
    try {
      const result = await api<PrivacySaved>(`/api/apps/${encodeURIComponent(appId)}/privacy`, {
        method: "PUT",
        body: settingsOf(draft),
      });
      const { deleted, ...next } = result;
      setSaved(next);
      setDraft(settingsOf(next));
      setConfirming(false);
      const summary = deletedSummary(deleted);
      setStatus(
        summary
          ? tr(`Privacy settings saved. Deleted ${summary}.`, `Ajustes de privacidad guardados. Se borraron ${summary}.`)
          : tr("Privacy settings saved.", "Ajustes de privacidad guardados."),
      );
    } catch (err) {
      if (confirming) setConfirmError(errorText(err));
      else setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="stack"
      onSubmit={(e) => {
        e.preventDefault();
        if (readOnly || !dirty || busy) return;
        if (shorter.length > 0) {
          setConfirmError(null);
          setConfirming(true);
        } else void save();
      }}
    >
      {readOnly && (
        <p className="notice">
          {tr(
            "Only people who can manage apps can change privacy settings.",
            "Solo quien puede gestionar apps puede cambiar los ajustes de privacidad.",
          )}
        </p>
      )}
      <Setting
        id="scrubbing"
        title={tr("Personal data scrubbing", "Limpieza de datos personales")}
        help={tr("It applies to new data only.", "Se aplica solo a los datos nuevos.")}
      >
        <label className="choice">
          <input
            type="checkbox"
            checked={draft.scrub}
            disabled={readOnly}
            aria-describedby={scrubHint}
            onChange={(e) => update({ scrub: e.target.checked })}
          />
          <span>
            <strong>{tr("Scrub personal data on the server", "Limpiar datos personales en el servidor")}</strong>
            <small id={scrubHint}>
              {tr(
                "Before storing events, errors, device info and feedback metadata, Pulso replaces emails, bearer tokens, secrets in URLs, JWTs and card numbers, and the values of properties whose name contains password, token, secret, email, phone, credit card, API key, authorization or cookie. IDs are kept so data still links to users and sessions. The feedback message and the contact email a person types are stored as written.",
                "Antes de guardar eventos, errores, datos del dispositivo y metadatos del feedback, Pulso reemplaza emails, tokens bearer, secretos en URLs, JWT y números de tarjeta, y los valores de las propiedades cuyo nombre contiene password, token, secret, email, phone, credit card, API key, authorization o cookie. Los identificadores se conservan para que los datos sigan unidos a usuarios y sesiones. El mensaje del feedback y el email de contacto que escribe la persona se guardan tal cual.",
              )}
            </small>
          </span>
        </label>
      </Setting>

      <Setting
        id="extra-keys"
        title={tr("Extra keys to redact", "Claves adicionales que ocultar")}
        help={
          <span id={keysHint}>
            {tr(
              "Values under any property whose name contains one of these words are replaced too, for example address or dni.",
              "También se reemplazan los valores de cualquier propiedad cuyo nombre contenga una de estas palabras, por ejemplo address o dni.",
            )}
          </span>
        }
      >
        <KeyEditor keys={draft.scrubKeys} readOnly={readOnly} hintId={keysHint} onChange={(scrubKeys) => update({ scrubKeys })} />
      </Setting>

      <Setting
        id="retention"
        title={tr("Data retention", "Conservación de datos")}
        help={tr(
          "Data older than the chosen period is deleted when you save and then every hour. Deleted data cannot be recovered.",
          "Los datos más antiguos que el periodo elegido se borran al guardar y después cada hora. Los datos borrados no se pueden recuperar.",
        )}
      >
        <div>
          {RETENTION.map((item) => (
            <RetentionSelect
              key={item.key}
              item={item}
              value={draft.retention[item.key]}
              saved={saved.retention[item.key]}
              readOnly={readOnly}
              onChange={(value) => setRetention(item.key, value)}
            />
          ))}
        </div>
        <p className="sub">
          {tr("Last cleanup:", "Última limpieza:")} {saved.lastSweepAt ? date(saved.lastSweepAt) : tr("never", "nunca")}
        </p>
      </Setting>

      {/* Always here, so the focused button survives saving. It sticks to the window only while there are changes. */}
      <div className={`set-bar${dirty ? " dirty" : ""}`}>
        {error && (
          <div className="error-box" role="alert">
            {error}
          </div>
        )}
        {!readOnly && (
          <div className="set-acts">
            {/* aria-disabled keeps focus here when the confirmation dialog closes after saving. */}
            <button className="primary" aria-disabled={!dirty || busy}>
              {busy && !confirming ? tr("Saving…", "Guardando…") : tr("Save privacy settings", "Guardar ajustes de privacidad")}
            </button>
            <button
              type="button"
              className="quiet"
              disabled={!dirty || busy}
              onClick={() => {
                setDraft(settingsOf(saved));
                setError(null);
              }}
            >
              {tr("Discard changes", "Descartar cambios")}
            </button>
            {dirty && !busy && <span className="muted">{tr("Unsaved changes", "Cambios sin guardar")}</span>}
          </div>
        )}
        <p role="status">{status}</p>
      </div>

      {confirming && (
        <Dialog
          labelledBy={confirmTitle}
          onClose={() => {
            if (!busy) setConfirming(false);
          }}
        >
          <h2 id={confirmTitle}>{tr("Delete older data now?", "¿Borrar ahora los datos antiguos?")}</h2>
          <p>
            {tr(
              "Saving deletes this data right away. It cannot be recovered.",
              "Al guardar se borran estos datos en el momento. No se pueden recuperar.",
            )}
          </p>
          <ul className="set-steps">
            {shorter.map(({ key, covers }) => (
              <li key={key}>
                {tr(`${covers} older than ${draft.retention[key]} days`, `${covers} con más de ${draft.retention[key]} días`)}
              </li>
            ))}
          </ul>
          {shorter.some(({ key }) => key === "revenueDays") && (
            <p className="notice">
              {tr(
                "Deleting purchase events changes revenue history: revenue, MRR and LTV charts lose the deleted period.",
                "Borrar eventos de compra cambia el historial de ingresos: los gráficos de ingresos, MRR y LTV pierden el periodo borrado.",
              )}
            </p>
          )}
          {confirmError && (
            <div className="error-box" role="alert">
              {confirmError}
            </div>
          )}
          <div className="set-acts">
            <button type="button" className="danger" disabled={busy} onClick={() => void save()}>
              {busy ? tr("Deleting…", "Borrando…") : tr("Delete and save", "Borrar y guardar")}
            </button>
            <button type="button" data-autofocus disabled={busy} onClick={() => setConfirming(false)}>
              {tr("Cancel", "Cancelar")}
            </button>
          </div>
        </Dialog>
      )}
    </form>
  );
};

export const PrivacyTab = ({ app }: TabProps) => {
  const { data, error, reload } = useApi<PrivacyState>(`/api/apps/${encodeURIComponent(app.id)}/privacy`);
  if (error)
    return (
      <div className="error-box" role="alert">
        {error}{" "}
        <button type="button" onClick={reload}>
          {tr("Retry", "Reintentar")}
        </button>
      </div>
    );
  if (!data) return <Loading height={96} />;
  return <PrivacyForm appId={app.id} initial={data} />;
};
