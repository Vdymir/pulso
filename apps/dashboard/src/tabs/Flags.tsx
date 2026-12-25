import "../styles/setup.css";
import { useId, useState } from "react";
import type { TabProps } from "../AppView.tsx";
import { api, type Flag, type FlagValue } from "../api.ts";
import { type Column, DataTable } from "../charts.tsx";
import { Dialog } from "../Dialog.tsx";
import { int } from "../format.ts";
import { useApi } from "../hooks.ts";
import { tr } from "../locale.ts";
import { Loading, Section } from "../section.tsx";
import { useAccess } from "../session.tsx";
import { Outcome } from "./Settings.tsx";
import { Editor, errorText } from "./flags/FlagEditor.tsx";

export const on = tr("on", "activado");
export const off = tr("off", "desactivado");
const show = (v: FlagValue) => (typeof v === "boolean" ? (v ? on : off) : typeof v === "string" ? `"${v}"` : String(v));

/** What a flag does right now, in words: "Off", "On" or "On for 50%". */
export const flagState = (f: Flag) => {
  if (!f.enabled) return tr("Off", "Desactivado");
  if (!f.rollout) return tr("On", "Activado");
  const share = tr(`${f.rollout.percentage}%`, `${f.rollout.percentage}\u00a0%`);
  return f.rollout.value === true
    ? tr(`On for ${share}`, `Activado para el ${share}`)
    : tr(`${show(f.rollout.value)} for ${share}`, `${show(f.rollout.value)} para el ${share}`);
};

export const FlagsTab = ({ app }: TabProps) => {
  const canWrite = useAccess().can("write");
  const { data, error, reload } = useApi<Flag[]>(`/api/apps/${app.id}/flags`);
  const [editing, setEditing] = useState<Flag | "new" | null>(null);
  const [deleting, setDeleting] = useState<Flag | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [failure, setFailure] = useState<string | null>(null);
  const deleteTitle = useId();

  if (error)
    return (
      <div className="error-box" role="alert">
        {error}{" "}
        <button type="button" onClick={reload}>
          {tr("Retry", "Reintentar")}
        </button>
      </div>
    );
  if (!data)
    return (
      <Section title="Feature flags">
        <Loading height={56} />
      </Section>
    );

  const run = async (action: () => Promise<unknown>, done: string) => {
    setBusy(true);
    setFailure(null);
    setStatus("");
    try {
      await action();
      setStatus(done);
      reload();
      return true;
    } catch (err) {
      setFailure(errorText(err));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const path = (key: string) => `/api/apps/${app.id}/flags/${encodeURIComponent(key)}`;
  const toggle = ({ key, ...flag }: Flag) =>
    run(
      () => api(path(key), { method: "PUT", body: { ...flag, enabled: !flag.enabled } }),
      flag.enabled ? tr(`${key} is off.`, `${key} está desactivado.`) : tr(`${key} is on.`, `${key} está activado.`),
    );

  const columns: Column<Flag>[] = [
    {
      key: "k",
      label: tr("Key", "Clave"),
      render: (f) => (
        <>
          <button type="button" className="set-open" onClick={() => setEditing(f)}>
            <code>{f.key}</code>
          </button>
          {f.description && <div className="sub">{f.description}</div>}
        </>
      ),
    },
    { key: "e", label: tr("Status", "Estado"), render: (f) => flagState(f) },
    { key: "t", label: tr("Type", "Tipo"), render: (f) => f.type },
    { key: "d", label: tr("Default", "Por defecto"), render: (f) => show(f.defaultValue) },
    { key: "r", label: tr("Rules", "Reglas"), num: true, render: (f) => int(f.rules.length) },
    ...(canWrite
      ? [
          {
            key: "x",
            label: "",
            render: (f: Flag) => (
              <span className="set-row-acts">
                <button
                  type="button"
                  className="quiet"
                  disabled={busy}
                  aria-label={
                    f.enabled ? tr(`Disable ${f.key}`, `Desactivar ${f.key}`) : tr(`Enable ${f.key}`, `Activar ${f.key}`)
                  }
                  onClick={() => void toggle(f)}
                >
                  {f.enabled ? tr("Disable", "Desactivar") : tr("Enable", "Activar")}
                </button>
                <button
                  type="button"
                  className="quiet"
                  aria-label={tr(`Edit ${f.key}`, `Editar ${f.key}`)}
                  onClick={() => setEditing(f)}
                >
                  {tr("Edit", "Editar")}
                </button>
                <button
                  type="button"
                  className="quiet danger"
                  aria-label={tr(`Delete ${f.key}`, `Borrar ${f.key}`)}
                  onClick={() => {
                    setFailure(null);
                    setDeleting(f);
                  }}
                >
                  {tr("Delete", "Borrar")}
                </button>
              </span>
            ),
          },
        ]
      : []),
  ];

  return (
    <div className="stack">
      {editing && (
        <Editor
          key={editing === "new" ? "" : editing.key}
          appId={app.id}
          initial={editing === "new" ? null : editing}
          taken={data.map((f) => f.key)}
          readOnly={!canWrite}
          onCancel={() => setEditing(null)}
          onDone={(key) => {
            setEditing(null);
            setFailure(null);
            setStatus(tr(`${key} saved.`, `${key} guardado.`));
            reload();
          }}
        />
      )}
      <Section
        title="Feature flags"
        note={tr(
          "Evaluated on the server by user, platform and version",
          "Se evalúan en el servidor por usuario, plataforma y versión",
        )}
        tools={
          canWrite && (
            <button type="button" className="primary" hidden={editing !== null} onClick={() => setEditing("new")}>
              {tr("New flag", "Nuevo flag")}
            </button>
          )
        }
      >
        {data.length === 0 ? (
          <div className="set-empty">
            <h3>{tr("No flags yet", "Todavía no hay flags")}</h3>
            <p>
              {tr(
                "A flag turns a feature on or off for some people without shipping a new version.",
                "Un flag activa o desactiva una función para algunas personas sin publicar otra versión.",
              )}
            </p>
          </div>
        ) : (
          <DataTable rows={data} columns={columns} />
        )}
      </Section>
      <Outcome status={status} error={deleting ? null : failure} />
      {deleting && (
        <Dialog
          labelledBy={deleteTitle}
          onClose={() => {
            if (!busy) setDeleting(null);
          }}
        >
          <h2 id={deleteTitle}>{tr(`Delete flag “${deleting.key}”?`, `¿Borrar el flag «${deleting.key}»?`)}</h2>
          <p>{tr("Apps will revert to their default values.", "Las apps volverán a su valor por defecto.")}</p>
          {failure && (
            <div className="error-box" role="alert">
              {failure}
            </div>
          )}
          <div className="set-acts">
            <button
              type="button"
              className="danger"
              disabled={busy}
              onClick={() =>
                void run(
                  () => api(path(deleting.key), { method: "DELETE" }),
                  tr(`${deleting.key} deleted.`, `${deleting.key} borrado.`),
                ).then((ok) => ok && setDeleting(null))
              }
            >
              {busy ? tr("Deleting…", "Borrando…") : tr("Delete flag", "Borrar flag")}
            </button>
            <button type="button" data-autofocus disabled={busy} onClick={() => setDeleting(null)}>
              {tr("Cancel", "Cancelar")}
            </button>
          </div>
        </Dialog>
      )}
    </div>
  );
};
