// One environment: draft values, publishing with optimistic concurrency, history, rollback and keys.
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { api, type ConfigEnv, type ConfigKey, type ConfigPublishInput, type ConfigSnapshot } from "../../api.ts";

import { configActivePath, configVersionsPath, isConfigSnapshot } from "../../api/config.ts";
import { useApi } from "../../hooks.ts";
import { tr } from "../../locale.ts";
import { Loading, Section } from "../../section.tsx";
import {
  baselineOf,
  changesOf,
  draftOf,
  ENV_LABEL,
  errorText,
  isConflict,
  pendingKeysOf,
  reconcileDraft,
  sameDraft,
  toText,
  TYPE_LABEL,
  type Draft,
} from "./draft.ts";
import { EnvironmentKeys } from "./EnvironmentKeys.tsx";
import { ConfigValueText, ValueField } from "./fields.tsx";
import { History } from "./History.tsx";

export const Environment = ({
  appId,
  env,
  keys,
  canWrite,
  notice,
}: {
  appId: string;
  env: ConfigEnv;
  keys: ConfigKey[];
  canWrite: boolean;
  notice: (status: string) => void;
}) => {
  const active = useApi<ConfigSnapshot>(configActivePath(appId, env));
  const [baseSnapshot, setBaseSnapshot] = useState<ConfigSnapshot | null>(null);
  const [draft, setDraft] = useState<Draft>({});
  const [message, setMessage] = useState("");
  const [stale, setStale] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [historyKey, setHistoryKey] = useState(0);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const form = useRef<HTMLFormElement>(null);
  const id = useId();

  const adopt = (snapshot: ConfigSnapshot) => {
    setBaseSnapshot(snapshot);
    setDraft(draftOf(keys, snapshot));
    setMessage("");
    setStale(false);
    setError(null);
  };

  useEffect(() => {
    if (!active.data) return;
    if (!baseSnapshot) {
      setBaseSnapshot(active.data);
      setDraft(draftOf(keys, active.data));
      setStale(false);
      return;
    }
    if (active.data.version !== baseSnapshot.version) {
      const pending = changesOf(keys, baseSnapshot, draftRef.current);
      const dirty = pending.count > 0 || Object.keys(pending.errors).length > 0;
      if (!dirty) {
        setBaseSnapshot(active.data);
        setDraft(draftOf(keys, active.data));
        setStale(false);
        setError(null);
        return;
      }
      setStale(true);
    }
    setDraft((previous) => {
      const next = reconcileDraft(previous, keys, baseSnapshot);
      return sameDraft(previous, next) ? previous : next;
    });
  }, [active.data, keys, baseSnapshot]);

  const visibleKeys = useMemo(() => keys.filter((key) => !key.archived), [keys]);
  const baseline = useMemo(() => baselineOf(keys, baseSnapshot), [keys, baseSnapshot]);
  const changes = useMemo(() => changesOf(keys, baseSnapshot, draft), [keys, baseSnapshot, draft]);
  const dirtyKeys = useMemo(() => new Set([...Object.keys(changes.values), ...Object.keys(changes.errors)]), [changes]);
  const dirty = dirtyKeys.size > 0;
  const pending = useMemo(() => pendingKeysOf(keys, baseSnapshot), [keys, baseSnapshot]);
  const publishable = dirty || pending.added.length > 0 || pending.removed.length > 0;
  const newerActive = !!baseSnapshot && !!active.data && active.data.version !== baseSnapshot.version;

  const update = (key: string, patch: Partial<Draft[string]>) => {
    setError(null);
    setDraft((previous) => {
      const entry = previous[key];
      return entry ? { ...previous, [key]: { ...entry, ...patch } } : previous;
    });
  };

  const resetKey = (key: ConfigKey) => {
    const base = baseline[key.key];
    if (!base) return;
    setDraft((previous) => ({
      ...previous,
      [key.key]: { type: key.type, text: toText(key.type, base.value), enabled: base.enabled },
    }));
    setError(null);
  };

  const discard = () => {
    if (!baseSnapshot) return;
    setDraft(draftOf(keys, baseSnapshot));
    setMessage("");
    setError(null);
  };

  const reloadActive = async () => {
    setBusy(true);
    setError(null);
    try {
      const latest = await api<ConfigSnapshot>(configActivePath(appId, env));
      if (!isConfigSnapshot(latest))
        throw new Error(tr("The server sent an invalid snapshot.", "El servidor envió una instantánea no válida."));
      active.setData(latest);
      adopt(latest);
      setHistoryKey((value) => value + 1);
      notice(tr(`Loaded version ${latest.version}.`, `Cargada la versión ${latest.version}.`));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const publish = async () => {
    if (!canWrite || busy || stale || !baseSnapshot) return;
    if (Object.keys(changes.errors).length > 0 || !publishable) {
      if (Object.keys(changes.errors).length > 0) {
        setError(tr("Fix the highlighted values before publishing.", "Corrige los valores marcados antes de publicar."));
        form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
      }
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const body: ConfigPublishInput = { values: changes.values, expectedVersion: baseSnapshot.version };
      if (message.trim()) body.message = message.trim();
      const result = await api<unknown>(configVersionsPath(appId, env), { method: "POST", body });
      let snapshot = isConfigSnapshot(result) ? result : null;
      if (!snapshot) snapshot = await api<ConfigSnapshot>(configActivePath(appId, env));
      if (!isConfigSnapshot(snapshot))
        throw new Error(tr("The server sent an invalid snapshot.", "El servidor envió una instantánea no válida."));
      active.setData(snapshot);
      adopt(snapshot);
      setHistoryKey((value) => value + 1);
      notice(
        tr(
          `Published version ${snapshot.version} to ${ENV_LABEL[env]}.`,
          `Publicada la versión ${snapshot.version} en ${ENV_LABEL[env]}.`,
        ),
      );
    } catch (err) {
      if (isConflict(err)) {
        setStale(true);
        active.reload();
      } else {
        setError(errorText(err));
      }
    } finally {
      setBusy(false);
    }
  };

  const rollbackDone = async (result: unknown, toVersion: number) => {
    const snapshot = isConfigSnapshot(result) ? result : await api<ConfigSnapshot>(configActivePath(appId, env));
    if (!isConfigSnapshot(snapshot))
      throw new Error(tr("The server sent an invalid snapshot.", "El servidor envió una instantánea no válida."));
    active.setData(snapshot);
    adopt(snapshot);
    const archivedKeys = Array.isArray(snapshot.archivedKeys) ? snapshot.archivedKeys : [];
    notice(
      archivedKeys.length > 0
        ? tr(
            `Rolled back ${ENV_LABEL[env]} to version ${toVersion}. Restored archived keys: ${archivedKeys.join(", ")}.`,
            `${ENV_LABEL[env]} volvió a la versión ${toVersion}. Claves archivadas restauradas: ${archivedKeys.join(", ")}.`,
          )
        : tr(`Rolled back ${ENV_LABEL[env]} to version ${toVersion}.`, `${ENV_LABEL[env]} volvió a la versión ${toVersion}.`),
    );
  };

  if (active.error)
    return (
      <div className="error-box" role="alert">
        {active.error}{" "}
        <button type="button" onClick={active.reload}>
          {tr("Retry", "Reintentar")}
        </button>
      </div>
    );
  if (!active.data || !baseSnapshot) return <Loading height={56} />;

  return (
    <div className="stack">
      <Section
        title={tr("Values", "Valores")}
        note={tr(
          `Editing ${ENV_LABEL[env]} · active version v${baseSnapshot.version} · publishing keeps the values you did not change`,
          `Editando ${ENV_LABEL[env]} · versión activa v${baseSnapshot.version} · publicar conserva los valores que no cambiaste`,
        )}
        tools={
          <button type="button" disabled={busy} onClick={active.reload}>
            {tr("Refresh", "Actualizar")}
          </button>
        }
      >
        {stale && (
          <div className="notice config-conflict" role="alert">
            <p>
              {newerActive && active.data && baseSnapshot
                ? tr(
                    `Version ${active.data.version} is active now. Your draft is based on version ${baseSnapshot.version}. Reload the latest version before publishing.`,
                    `La versión ${active.data.version} está activa. Tu borrador se basa en la versión ${baseSnapshot.version}. Recarga la última versión antes de publicar.`,
                  )
                : tr(
                    "A newer version was published while you were editing. Reload the latest version before publishing.",
                    "Se publicó una versión más reciente mientras editabas. Recarga la última versión antes de publicar.",
                  )}
            </p>
            <button type="button" disabled={busy} onClick={() => void reloadActive()}>
              {tr("Reload latest version", "Recargar la última versión")}
            </button>
          </div>
        )}
        {visibleKeys.length === 0 && pending.removed.length === 0 ? (
          <div className="set-empty">
            <h3>{tr("No active config keys", "No hay claves de configuración activas")}</h3>
            <p>
              {tr(
                "Create a config key below to set values for each environment.",
                "Crea una clave de configuración abajo para definir valores en cada entorno.",
              )}
            </p>
          </div>
        ) : (
          <form
            ref={form}
            className="set-form config-draft"
            aria-label={tr(`Draft for ${ENV_LABEL[env]}`, `Borrador de ${ENV_LABEL[env]}`)}
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              void publish();
            }}
          >
            <fieldset className="plain set-fields" disabled={!canWrite || busy}>
              {visibleKeys.map((key, index) => {
                const entry = draft[key.key];
                const base = baseline[key.key];
                const changed = dirtyKeys.has(key.key);
                const kind = entry?.type ?? key.type;
                return (
                  <fieldset key={key.key} className="plain config-key" data-key={key.key}>
                    <legend>
                      <code>{key.key}</code>
                      <span className="config-type">{TYPE_LABEL[kind]}</span>
                      {changed && <span className="config-chip">{tr("Changed", "Cambiada")}</span>}
                      {base && !base.present && (
                        <span className="config-chip muted">{tr("Using default", "Usa el valor por defecto")}</span>
                      )}
                    </legend>
                    {key.description && <p className="sub config-desc">{key.description}</p>}
                    <div className="config-key-body">
                      <p className="config-active">
                        <span className="muted small">
                          {base?.present ? tr("Active", "Activo") : tr("Default (not published)", "Por defecto (sin publicar)")}
                        </span>
                        <span>
                          {base && (
                            <ConfigValueText
                              value={{
                                type: base.type,
                                value: base.value,
                                enabled: base.present ? base.enabled : true,
                              }}
                            />
                          )}
                        </span>
                      </p>
                      <div className="config-key-fields">
                        <ValueField
                          id={`${id}-${index}`}
                          type={kind}
                          value={entry?.text ?? ""}
                          onChange={(text) => update(key.key, { text })}
                          label={tr("Value", "Valor")}
                          disabled={!canWrite || busy}
                          error={changes.errors[key.key]}
                        />
                        <label className="choice config-enabled">
                          <input
                            type="checkbox"
                            checked={entry?.enabled ?? false}
                            disabled={!canWrite || busy}
                            onChange={(e) => update(key.key, { enabled: e.target.checked })}
                          />
                          <span>
                            <strong>{tr("Enabled", "Activo")}</strong>
                            <small>
                              {tr(
                                "When off, apps use the default value.",
                                "Si está desactivado, las apps usan el valor por defecto.",
                              )}
                            </small>
                          </span>
                        </label>
                        {changed && canWrite && !busy && (
                          <button
                            type="button"
                            className="quiet config-reset"
                            aria-label={tr(`Reset ${key.key}`, `Restablecer ${key.key}`)}
                            onClick={() => resetKey(key)}
                          >
                            {tr("Reset", "Restablecer")}
                          </button>
                        )}
                      </div>
                    </div>
                  </fieldset>
                );
              })}
            </fieldset>
            {canWrite && (
              <div className={`set-bar${dirty ? " dirty" : ""}`}>
                {error && (
                  <div className="error-box" role="alert">
                    {error}
                  </div>
                )}
                {pending.added.length > 0 && (
                  <p className="sub">
                    {tr(
                      `Publishing also adds: ${pending.added.join(", ")}.`,
                      `Al publicar también se añaden: ${pending.added.join(", ")}.`,
                    )}
                  </p>
                )}
                {pending.removed.length > 0 && (
                  <p className="sub">
                    {tr(
                      `Publishing also removes the archived keys: ${pending.removed.join(", ")}.`,
                      `Al publicar también se quitan las claves archivadas: ${pending.removed.join(", ")}.`,
                    )}
                  </p>
                )}
                <div className="config-publish">
                  <label className="field" htmlFor={`${id}-message`}>
                    <span>{tr("Publish message (optional)", "Mensaje de publicación (opcional)")}</span>
                    <input
                      id={`${id}-message`}
                      value={message}
                      maxLength={500}
                      disabled={busy}
                      onChange={(e) => setMessage(e.target.value)}
                    />
                  </label>
                  <div className="set-acts">
                    <button
                      type="submit"
                      className="primary"
                      disabled={busy || stale || !publishable}
                      aria-disabled={busy || stale || !publishable || undefined}
                    >
                      {busy ? tr("Publishing…", "Publicando…") : tr("Publish changes", "Publicar cambios")}
                    </button>
                    <button type="button" className="quiet" disabled={!dirty || busy} onClick={discard}>
                      {tr("Discard changes", "Descartar cambios")}
                    </button>
                    {dirty && !busy && (
                      <span className="muted" role="status">
                        {dirtyKeys.size === 1
                          ? tr("1 unpublished change", "1 cambio sin publicar")
                          : tr(`${dirtyKeys.size} unpublished changes`, `${dirtyKeys.size} cambios sin publicar`)}
                      </span>
                    )}
                  </div>
                </div>
              </div>
            )}
          </form>
        )}
      </Section>
      <History
        key={historyKey}
        appId={appId}
        env={env}
        active={baseSnapshot}
        keys={keys}
        canWrite={canWrite}
        onRollbackDone={rollbackDone}
      />
      <EnvironmentKeys appId={appId} env={env} canWrite={canWrite} notice={notice} />
    </div>
  );
};
