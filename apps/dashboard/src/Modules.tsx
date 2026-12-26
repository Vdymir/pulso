// Chooses which modules an app uses, when it is created and later in Settings.
import { type FormEvent, useId, useState } from "react";
import { api, type AppInfo, type Module, type ModuleState } from "./api.ts";
import { date } from "./format.ts";
import { useExtra } from "./hooks.ts";
import { tr } from "./locale.ts";
import { ALL_MODULES, MODULES, modulesOf } from "./modules.ts";
import { useAccess } from "./session.tsx";
import { Setting } from "./tabs/Settings.tsx";

const RECENT = 7 * 86_400_000;

export const ModulePicker = ({
  value,
  onChange,
  disabled = false,
}: {
  value: Module[];
  onChange: (value: Module[]) => void;
  disabled?: boolean;
}) => {
  const hintId = useId();
  return (
    <fieldset className="choices" disabled={disabled} aria-describedby={value.length === 0 ? hintId : undefined}>
      <legend>{tr("Modules", "Módulos")}</legend>
      {MODULES.map((m) => (
        <label key={m.id} className="choice">
          <input
            type="checkbox"
            checked={value.includes(m.id)}
            onChange={(e) => onChange(ALL_MODULES.filter((id) => (id === m.id ? e.target.checked : value.includes(id))))}
          />
          <span>
            {m.name}
            <small>{m.hint}</small>
          </span>
        </label>
      ))}
      {value.length === 0 && (
        <small id={hintId} className="muted">
          {tr("Choose at least one module.", "Elige al menos un módulo.")}
        </small>
      )}
    </fieldset>
  );
};

const isState = (x: unknown): x is ModuleState => typeof (x as ModuleState | null)?.lastData === "object";

/** Modules that are off but still got data this week, usually because the app has not removed them yet. */
const StillArriving = ({ appId, modules }: { appId: string; modules: Module[] }) => {
  const off = MODULES.filter((m) => !modules.includes(m.id));
  const { data } = useExtra(off.length > 0 ? `/api/apps/${appId}/modules` : null, isState);
  const late = off.flatMap((m) => {
    const at = data?.lastData[m.id];
    return at && Date.now() - at < RECENT ? [{ name: m.name, at }] : [];
  });
  if (late.length === 0) return null;
  const list = late.map((m) => `${m.name} (${date(m.at)})`).join(", ");
  return (
    <p className="small">
      {tr(
        `Hidden modules with data this week, and when the last arrived: ${list}. Pulso stores it. To stop it, turn the module off in your app too.`,
        `Módulos ocultos con datos esta semana, y cuándo llegó el último: ${list}. Pulso los guarda. Para que dejen de llegar, desactiva el módulo también en tu app.`,
      )}
    </p>
  );
};

/** The setting. Saving reloads the app, and with it the navigation. */
export const ModulesCard = ({ app, reloadApp }: { app: AppInfo; reloadApp: () => void }) => {
  const canManage = useAccess().can("manage");
  const saved = modulesOf(app);
  const [value, setValue] = useState(saved);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ error: boolean; text: string } | null>(null);
  const changed = value.join() !== saved.join();
  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || !changed || value.length === 0) return;
    setBusy(true);
    setStatus(null);
    try {
      await api<AppInfo>(`/api/apps/${app.id}`, { method: "PATCH", body: { modules: value } });
      setStatus({ error: false, text: tr("Modules saved", "Módulos guardados") });
      reloadApp();
    } catch (err) {
      setStatus({ error: true, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Setting
      id="modules"
      title={tr("Modules", "Módulos")}
      help={tr(
        "What this app uses. The dashboard only shows these sections. Turning a module off hides its data and never deletes it. Apps keep reading their flags.",
        "Lo que usa esta app. El dashboard solo muestra estas secciones. Desactivar un módulo oculta sus datos y nunca los borra. Las apps siguen leyendo sus flags.",
      )}
    >
      <form className="set-fields set-tight" onSubmit={(e) => void save(e)}>
        <ModulePicker value={value} onChange={setValue} disabled={!canManage} />
        <StillArriving appId={app.id} modules={saved} />
        {canManage && (
          <div className="set-acts">
            <button disabled={busy || !changed || value.length === 0}>
              {busy ? tr("Saving…", "Guardando…") : tr("Save modules", "Guardar módulos")}
            </button>
            <span className={status?.error ? "field-error" : "small"} role={status?.error ? "alert" : "status"}>
              {status?.text}
            </span>
          </div>
        )}
      </form>
    </Setting>
  );
};
