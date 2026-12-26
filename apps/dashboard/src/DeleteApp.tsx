// Deletes an app with all its data, after its name is typed.
import { type FormEvent, useId, useState } from "react";
import { api, type AppInfo } from "./api.ts";
import { Dialog } from "./Dialog.tsx";
import { replaceHash } from "./hooks.ts";
import { tr } from "./locale.ts";
import { Setting } from "./tabs/Settings.tsx";

/** It mounts with the dialog, so reopening asks for the name again. */
const Confirm = ({ app, onClose }: { app: AppInfo; onClose: () => void }) => {
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const titleId = useId();
  const matches = typed.trim() === app.name;
  const remove = async (event: FormEvent) => {
    event.preventDefault();
    if (!matches || busy) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/api/apps/${app.id}`, { method: "DELETE" });
      // Going back in the history must not open an app that is gone.
      replaceHash("/");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  };
  return (
    <Dialog
      labelledBy={titleId}
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <form className="stack" onSubmit={(e) => void remove(e)}>
        <h2 id={titleId}>{tr(`Delete “${app.name}”?`, `¿Eliminar «${app.name}»?`)}</h2>
        <p>
          {tr(
            "This erases its events, users, errors, revenue, flags, alerts and settings. You can’t undo it.",
            "Se borran sus eventos, usuarios, errores, ingresos, flags, alertas y ajustes. No se puede deshacer.",
          )}
        </p>
        <p>
          {tr(
            "App versions that use its key will stop sending data. If you connected RevenueCat, remove the webhook there too.",
            "Las versiones de la app que usan su clave dejarán de enviar datos. Si conectaste RevenueCat, quita también allí el webhook.",
          )}
        </p>
        <label className="field">
          <span>{tr(`Type ${app.name} to confirm`, `Escribe ${app.name} para confirmar`)}</span>
          <input
            data-autofocus
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
          />
        </label>
        {error && (
          <div className="error-box" role="alert">
            {error}
          </div>
        )}
        <div className="set-acts">
          <button className="danger" disabled={!matches || busy}>
            {busy ? tr("Deleting…", "Eliminando…") : tr("Delete app", "Eliminar app")}
          </button>
          <button type="button" disabled={busy} onClick={onClose}>
            {tr("Cancel", "Cancelar")}
          </button>
        </div>
      </form>
    </Dialog>
  );
};

export const DeleteApp = ({ app }: { app: AppInfo }) => {
  const [asking, setAsking] = useState(false);
  const title = tr("Delete app", "Eliminar app");
  return (
    <Setting
      id="delete"
      title={title}
      help={tr(
        "Erases the app and everything Pulso stores about it. Backups made before still contain its data.",
        "Borra la app y todo lo que Pulso guarda de ella. Las copias de seguridad anteriores siguen conteniendo sus datos.",
      )}
    >
      <div>
        <button type="button" className="danger" aria-haspopup="dialog" onClick={() => setAsking(true)}>
          {tr("Delete this app", "Eliminar esta app")}
        </button>
      </div>
      {asking && <Confirm app={app} onClose={() => setAsking(false)} />}
    </Setting>
  );
};
