// Remote Config key definitions: type, default value, description and archive state.
import { useId, useState } from "react";
import { api, ApiError, type ConfigKey, type ConfigType, type ConfigValue } from "../../api.ts";
import { configKeyPath, configKeysPath } from "../../api/config.ts";
import { type Column, DataTable } from "../../charts.tsx";
import { Dialog } from "../../Dialog.tsx";
import { tr } from "../../locale.ts";
import { Section } from "../../section.tsx";
import { errorText, parseValue, toText, TYPE_LABEL } from "./draft.ts";
import { ConfigValueText, ValueField } from "./fields.tsx";

const TYPE_DEFAULTS: Record<ConfigType, ConfigValue> = { boolean: false, string: "", number: 0, json: {} };

const KeyForm = ({
  appId,
  editing,
  taken,
  titleId,
  onClose,
  onSaved,
  onSavedConflict,
}: {
  appId: string;
  editing: ConfigKey | null;
  taken: string[];
  titleId: string;
  onClose: () => void;
  onSaved: (key: ConfigKey) => void;
  onSavedConflict: () => void;
}) => {
  const [key, setKey] = useState(editing?.key ?? "");
  const [type, setType] = useState<ConfigType>(editing?.type ?? "string");
  const [defaultText, setDefaultText] = useState(() => toText(editing?.type ?? "string", editing?.defaultValue));
  const [description, setDescription] = useState(editing?.description ?? "");
  const [error, setError] = useState<{ text: string; field?: "key" | "defaultValue" } | null>(null);
  const [busy, setBusy] = useState(false);
  const fieldErrorId = useId();
  const defaultValue = parseValue(type, defaultText);

  const changeType = (next: ConfigType) => {
    setType(next);
    setDefaultText(toText(next, TYPE_DEFAULTS[next]));
    setError(null);
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const trimmed = key.trim();
    if (!editing) {
      if (!/^[A-Za-z0-9_.:-]{1,80}$/.test(trimmed)) {
        setError({
          text: tr(
            "Enter a key of letters, numbers, _ . : - (up to 80 characters).",
            "Escribe una clave con letras, números, _ . : - (hasta 80 caracteres).",
          ),
          field: "key",
        });
        return;
      }
      if (taken.includes(trimmed)) {
        setError({ text: tr("Another key already uses that name.", "Otra clave ya usa ese nombre."), field: "key" });
        return;
      }
    }
    if ("error" in defaultValue) {
      setError({ text: defaultValue.error, field: "defaultValue" });
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const saved = editing
        ? await api<ConfigKey>(configKeyPath(appId, editing.key), {
            method: "PATCH",
            body: {
              defaultValue: defaultValue.value,
              description: description.trim() || null,
              expectedRevision: editing.revision,
            },
          })
        : await api<ConfigKey>(configKeysPath(appId), {
            method: "POST",
            body: {
              key: trimmed,
              type,
              defaultValue: defaultValue.value,
              ...(description.trim() ? { description: description.trim() } : {}),
            },
          });
      onSaved(saved);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) onSavedConflict();
      setError({ text: errorText(err) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="stack" aria-labelledby={titleId} onSubmit={(e) => void submit(e)} noValidate>
      <h2 id={titleId}>{editing ? tr("Edit key", "Editar clave") : tr("New config key", "Nueva clave de configuración")}</h2>
      <label className="field">
        <span>{tr("Key", "Clave")}</span>
        <input
          data-autofocus={editing ? undefined : true}
          data-field="key"
          value={key}
          disabled={!!editing}
          autoCapitalize="off"
          spellCheck={false}
          maxLength={80}
          aria-invalid={error?.field === "key" || undefined}
          aria-describedby={error?.field === "key" ? fieldErrorId : undefined}
          placeholder="home_banner"
          onChange={(e) => {
            setKey(e.target.value);
            setError(null);
          }}
        />
        {error?.field === "key" && (
          <span className="field-error set-problem" id={fieldErrorId} role="alert">
            {error.text}
          </span>
        )}
      </label>
      <label className="field">
        <span>{tr("Type", "Tipo")}</span>
        <select value={type} disabled={!!editing} onChange={(e) => changeType(e.target.value as ConfigType)}>
          {(Object.keys(TYPE_LABEL) as ConfigType[]).map((option) => (
            <option key={option} value={option}>
              {TYPE_LABEL[option]}
            </option>
          ))}
        </select>
        {editing && (
          <small>
            {tr(
              "The type cannot change after creating the key. Create a new key instead.",
              "El tipo no se puede cambiar después de crear la clave. Crea una clave nueva.",
            )}
          </small>
        )}
      </label>
      <label className="field">
        <span>{tr("Description (optional)", "Descripción (opcional)")}</span>
        <input
          data-autofocus={editing ? true : undefined}
          value={description}
          maxLength={500}
          onChange={(e) => setDescription(e.target.value)}
        />
      </label>
      <ValueField
        type={type}
        value={defaultText}
        onChange={(value) => {
          setDefaultText(value);
          setError(null);
        }}
        label={tr("Default value", "Valor por defecto")}
        error={defaultValue && "error" in defaultValue ? defaultValue.error : undefined}
      />
      {error && !error.field && (
        <div className="error-box" role="alert">
          {error.text}
        </div>
      )}
      <div className="set-acts">
        <button type="submit" className="primary" disabled={busy}>
          {busy ? tr("Saving…", "Guardando…") : editing ? tr("Save key", "Guardar clave") : tr("Create key", "Crear clave")}
        </button>
        <button type="button" className="quiet" disabled={busy} onClick={onClose}>
          {tr("Cancel", "Cancelar")}
        </button>
      </div>
    </form>
  );
};

export const Keys = ({
  appId,
  keys,
  canWrite,
  reloadKeys,
  notice,
}: {
  appId: string;
  keys: ConfigKey[];
  canWrite: boolean;
  reloadKeys: () => void;
  notice: (status: string) => void;
}) => {
  const [dialog, setDialog] = useState<{ kind: "new" } | { kind: "edit"; key: ConfigKey } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const titleId = useId();

  const toggleArchived = async (key: ConfigKey) => {
    setBusy(key.key);
    setFailure(null);
    try {
      await api<ConfigKey>(configKeyPath(appId, key.key), {
        method: "PATCH",
        body: { archived: !key.archived, expectedRevision: key.revision },
      });
      reloadKeys();
      notice(
        key.archived
          ? tr(`Key “${key.key}” restored.`, `Clave «${key.key}» restaurada.`)
          : tr(
              `Key “${key.key}” archived. Apps stop receiving it when you publish each environment.`,
              `Clave «${key.key}» archivada. Las apps dejan de recibirla cuando publicas cada entorno.`,
            ),
      );
    } catch (err) {
      setFailure(errorText(err));
      if (err instanceof ApiError && err.status === 409) reloadKeys();
    } finally {
      setBusy(null);
    }
  };

  const columns: Column<ConfigKey>[] = [
    {
      key: "key",
      label: tr("Key", "Clave"),
      render: (k) => (
        <>
          <code>{k.key}</code>
          {k.description && <div className="sub">{k.description}</div>}
        </>
      ),
    },
    { key: "type", label: tr("Type", "Tipo"), render: (k) => TYPE_LABEL[k.type] },
    {
      key: "default",
      label: tr("Default", "Por defecto"),
      render: (k) => <ConfigValueText value={{ type: k.type, value: k.defaultValue, enabled: true }} />,
    },
    {
      key: "status",
      label: tr("Status", "Estado"),
      render: (k) => (k.archived ? <span className="muted">{tr("Archived", "Archivada")}</span> : tr("Active", "Activa")),
    },
    ...(canWrite
      ? [
          {
            key: "actions",
            label: "",
            render: (k: ConfigKey) => (
              <span className="set-row-acts">
                <button
                  type="button"
                  className="quiet"
                  aria-label={tr(`Edit ${k.key}`, `Editar ${k.key}`)}
                  aria-haspopup="dialog"
                  onClick={() => setDialog({ kind: "edit", key: k })}
                >
                  {tr("Edit", "Editar")}
                </button>
                <button
                  type="button"
                  className="quiet"
                  disabled={busy === k.key}
                  aria-label={
                    k.archived ? tr(`Restore ${k.key}`, `Restaurar ${k.key}`) : tr(`Archive ${k.key}`, `Archivar ${k.key}`)
                  }
                  onClick={() => void toggleArchived(k)}
                >
                  {k.archived ? tr("Restore", "Restaurar") : tr("Archive", "Archivar")}
                </button>
              </span>
            ),
          },
        ]
      : []),
  ];

  return (
    <Section
      title={tr("Config keys", "Claves de configuración")}
      note={tr(
        "Typed keys shared by every environment. Archived keys stay in history but are no longer edited.",
        "Claves tipadas compartidas por todos los entornos. Las archivadas permanecen en el historial pero ya no se editan.",
      )}
      tools={
        canWrite && (
          <button type="button" className="primary" aria-haspopup="dialog" onClick={() => setDialog({ kind: "new" })}>
            {tr("New config key", "Nueva clave de configuración")}
          </button>
        )
      }
    >
      {failure && (
        <div className="error-box" role="alert">
          {failure}
        </div>
      )}
      {keys.length === 0 ? (
        <div className="set-empty">
          <h3>{tr("No config keys yet", "Todavía no hay claves de configuración")}</h3>
          <p>
            {tr(
              "Create a typed key with a default value, then set its value in each environment.",
              "Crea una clave con tipo y valor por defecto, y después define su valor en cada entorno.",
            )}
          </p>
        </div>
      ) : (
        <DataTable rows={keys} columns={columns} />
      )}
      {dialog && (
        <Dialog labelledBy={titleId} onClose={() => !busy && setDialog(null)}>
          <KeyForm
            appId={appId}
            editing={dialog.kind === "edit" ? dialog.key : null}
            taken={keys.map((k) => k.key)}
            titleId={titleId}
            onClose={() => setDialog(null)}
            onSavedConflict={reloadKeys}
            onSaved={(saved) => {
              const isNew = dialog.kind === "new";
              setDialog(null);
              reloadKeys();
              notice(
                isNew
                  ? tr(`Key “${saved.key}” created.`, `Clave «${saved.key}» creada.`)
                  : tr(`Key “${saved.key}” saved.`, `Clave «${saved.key}» guardada.`),
              );
            }}
          />
        </Dialog>
      )}
    </Section>
  );
};
