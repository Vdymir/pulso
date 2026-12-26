// Creates an app.
import { useEffect, useId, useRef, useState } from "react";
import { api, type AppInfo, type Module } from "../api.ts";
import { CopyField } from "../charts.tsx";
import { Dialog } from "../Dialog.tsx";
import { go } from "../hooks.ts";
import { tr } from "../locale.ts";
import { ModulePicker } from "../Modules.tsx";
import { ALL_MODULES, modulesOf } from "../modules.ts";

/** Form and result of one creation; it mounts with the dialog, so reopening starts clean. */
const NewAppForm = ({ titleId, onCreated, onClose }: { titleId: string; onCreated: () => void; onClose: () => void }) => {
  const [name, setName] = useState("");
  const [modules, setModules] = useState<Module[]>(ALL_MODULES);
  const [created, setCreated] = useState<AppInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  // The Create button unmounts with the form: move focus to the new heading so it is not lost.
  useEffect(() => {
    if (created) heading.current?.focus();
  }, [created]);
  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      setCreated(await api<AppInfo>("/api/apps", { method: "POST", body: { name, modules } }));
      onCreated();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };
  return created ? (
    <>
      <h2 id={titleId} ref={heading} tabIndex={-1}>
        {tr("“", "«")}
        {created.name}
        {tr("” created", "» creada")}
      </h2>
      <CopyField label={tr("Public key (SDK)", "Clave pública (SDK)")} value={created.publicKey} />
      {modulesOf(created).includes("revenue") && (
        <>
          <CopyField label={tr("RevenueCat webhook", "Webhook de RevenueCat")} value={created.revenueCat.webhookUrl} />
          {created.revenueCat.authorizationHeader && (
            <CopyField
              label={tr("Webhook authorization header", "Authorization header del webhook")}
              value={created.revenueCat.authorizationHeader}
            />
          )}
        </>
      )}
      <div className="row">
        <button type="button" className="primary" onClick={() => go(`/apps/${created.id}/settings`)}>
          {tr("View setup instructions", "Ver instrucciones de instalación")}
        </button>
        <button type="button" onClick={onClose}>
          {tr("Close", "Cerrar")}
        </button>
      </div>
    </>
  ) : (
    <form className="stack" onSubmit={create}>
      <h2 id={titleId}>{tr("New app", "Nueva app")}</h2>
      <input
        data-autofocus
        value={name}
        onChange={(e) => setName(e.target.value)}
        placeholder={tr("App name", "Nombre de la app")}
        aria-label={tr("App name", "Nombre de la app")}
      />
      <ModulePicker value={modules} onChange={setModules} />
      {error && (
        <div className="error-box" role="alert">
          {error}
        </div>
      )}
      <div className="row">
        <button className="primary" disabled={!name.trim() || modules.length === 0}>
          {tr("Create", "Crear")}
        </button>
        <button type="button" onClick={onClose}>
          {tr("Cancel", "Cancelar")}
        </button>
      </div>
    </form>
  );
};

export const NewApp = ({ onCreated }: { onCreated: () => void }) => {
  const [open, setOpen] = useState(false);
  const titleId = useId();
  const close = () => setOpen(false);
  // The button stays mounted while the dialog is open, so the dialog can give focus back to it.
  return (
    <>
      <button type="button" className="primary" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        {tr("New app", "Nueva app")}
      </button>
      {open && (
        <Dialog labelledBy={titleId} onClose={close}>
          <NewAppForm titleId={titleId} onCreated={onCreated} onClose={close} />
        </Dialog>
      )}
    </>
  );
};
