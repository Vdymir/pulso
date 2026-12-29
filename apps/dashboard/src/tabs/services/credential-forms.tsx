// The forms of the credentials of backends: a new one, and what one may write.
import { type FormEvent, useId, useState } from "react";
import { errorText } from "../../access/options.ts";
import { api, type BackendCredential, type BackendSecret, type LogLevel, type LogText } from "../../api.ts";
import { tr } from "../../locale.ts";
import { atLeast, LEVELS, TEXT_HELP, TEXTS } from "./log-text.ts";

interface Writes {
  traces: boolean;
  logs: boolean;
  minLevel: LogLevel;
  text: LogText;
}
/** Logs may have personal data, so they are never on by themselves. */
const NEW: Writes = { traces: true, logs: false, minLevel: "warn", text: "template" };
const bodyOf = ({ traces, logs, minLevel, text }: Writes) => ({
  signals: [...(traces ? ["traces"] : []), ...(logs ? ["logs"] : [])],
  ...(logs ? { logs: { minLevel, text } } : {}),
});

const WhatItWrites = ({ writes, onChange }: { writes: Writes; onChange: (writes: Writes) => void }) => {
  const [levelHelp, textHelp] = [useId(), useId()];
  const box = (key: "traces" | "logs", label: string) => (
    <label className="choice">
      <input type="checkbox" checked={writes[key]} onChange={(e) => onChange({ ...writes, [key]: e.target.checked })} />
      <span>{label}</span>
    </label>
  );
  return (
    <>
      <fieldset className="stack credential-writes">
        <legend>{tr("What it may write", "Qué puede escribir")}</legend>
        {box("traces", tr("Traces", "Trazas"))}
        {box("logs", tr("Logs", "Registros"))}
      </fieldset>
      {writes.logs && (
        <>
          <label className="field">
            <span>{tr("Store logs from this level", "Guardar registros desde este nivel")}</span>
            <select
              aria-label={tr("Store logs from this level", "Guardar registros desde este nivel")}
              aria-describedby={levelHelp}
              value={writes.minLevel}
              onChange={(e) => onChange({ ...writes, minLevel: e.target.value as LogLevel })}
            >
              {LEVELS.map((level) => (
                <option key={level} value={level}>
                  {atLeast(level)}
                </option>
              ))}
            </select>
            <small id={levelHelp}>
              {tr(
                "The rest is counted and not stored. Lower levels fill the space much sooner.",
                "El resto se cuenta y no se guarda. Los niveles más bajos llenan el espacio mucho antes.",
              )}
            </small>
          </label>
          <label className="field">
            <span>{tr("What stays of the text", "Qué queda del texto")}</span>
            <select
              aria-label={tr("What stays of the text", "Qué queda del texto")}
              aria-describedby={textHelp}
              value={writes.text}
              onChange={(e) => onChange({ ...writes, text: e.target.value as LogText })}
            >
              {(["template", "message", "none"] as const).map((text) => (
                <option key={text} value={text}>
                  {TEXTS[text]}
                </option>
              ))}
            </select>
            <small id={textHelp}>{TEXT_HELP[writes.text]}</small>
          </label>
        </>
      )}
    </>
  );
};

/** What a credential writes from its next request on. */
export const ChangeForm = ({
  titleId,
  path,
  credential,
  onSaved,
  onClose,
}: {
  titleId: string;
  path: string;
  credential: BackendCredential;
  onSaved: () => void;
  onClose: () => void;
}) => {
  const [writes, setWrites] = useState<Writes>({
    ...NEW,
    ...credential.logs,
    traces: credential.signals.includes("traces"),
    logs: credential.signals.includes("logs"),
  });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await api(path, { method: "PATCH", body: bodyOf(writes) });
      onSaved();
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };
  return (
    <form className="stack" onSubmit={(e) => void submit(e)}>
      <h2 id={titleId}>{tr(`What “${credential.name}” writes`, `Lo que escribe «${credential.name}»`)}</h2>
      <WhatItWrites writes={writes} onChange={setWrites} />
      <p className="muted">{tr("It applies to what comes from now on.", "Se aplica a lo que llegue a partir de ahora.")}</p>
      {error && (
        <div className="error-box" role="alert">
          {error}
        </div>
      )}
      <div className="set-acts">
        <button className="primary" disabled={busy || !(writes.traces || writes.logs)}>
          {tr("Save", "Guardar")}
        </button>
        <button type="button" className="quiet" data-autofocus onClick={onClose}>
          {tr("Cancel", "Cancelar")}
        </button>
      </div>
    </form>
  );
};

export const CreateForm = ({
  titleId,
  base,
  onCreated,
  onClose,
}: {
  titleId: string;
  base: string;
  onCreated: (created: BackendSecret) => void;
  onClose: () => void;
}) => {
  const [form, setForm] = useState({ name: "", environment: "production", service: "" });
  const [writes, setWrites] = useState<Writes>(NEW);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    const body = {
      name: form.name.trim(),
      environment: form.environment.trim(),
      service: form.service.trim() || null,
      ...(writes.logs || !writes.traces ? bodyOf(writes) : {}),
    };
    try {
      onCreated(await api<BackendSecret>(`${base}/backend-credentials`, { method: "POST", body }));
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };
  const input = (key: keyof typeof form, required: boolean) => ({
    required,
    maxLength: 80,
    autoComplete: "off",
    value: form[key],
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [key]: e.target.value }),
  });
  return (
    <form className="stack" onSubmit={(e) => void submit(e)}>
      <h2 id={titleId}>{tr("New backend credential", "Nueva credencial de backend")}</h2>
      <label className="field">
        <span>{tr("Name", "Nombre")}</span>
        <input data-autofocus placeholder={tr("e.g. Collector", "p. ej. Collector")} {...input("name", true)} />
      </label>
      <label className="field">
        <span>{tr("Environment", "Entorno")}</span>
        <input {...input("environment", true)} />
        <small>{tr("What says another one is not stored.", "No se guarda lo que diga otro.")}</small>
      </label>
      <label className="field">
        <span>{tr("Service (optional)", "Servicio (opcional)")}</span>
        <input {...input("service", false)} />
        <small>
          {tr(
            "The service.name of the backend. Leave it empty for a Collector that sends several.",
            "El service.name del backend. Déjalo vacío para un Collector que envía varios.",
          )}
        </small>
      </label>
      <WhatItWrites writes={writes} onChange={setWrites} />
      {error && (
        <div className="error-box" role="alert">
          {error}
        </div>
      )}
      <div className="set-acts">
        <button
          className="primary"
          disabled={busy || !(writes.traces || writes.logs) || !form.name.trim() || !form.environment.trim()}
        >
          {tr("Create", "Crear")}
        </button>
        <button type="button" className="quiet" onClick={onClose}>
          {tr("Cancel", "Cancelar")}
        </button>
      </div>
    </form>
  );
};
