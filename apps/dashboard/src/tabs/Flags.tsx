import { useState } from "react";
import type { TabProps } from "../AppView.tsx";
import { api, type Condition, type Flag, type FlagValue } from "../api.ts";
import { DataTable } from "../charts.tsx";
import { useApi } from "../hooks.ts";

const OPS: Record<string, string> = {
  eq: "es igual a",
  neq: "no es",
  in: "está en (lista)",
  not_in: "no está en (lista)",
  contains: "contiene",
  gte: "≥ (número)",
  lte: "≤ (número)",
  version_gte: "versión ≥",
  version_lt: "versión <",
};
const ATTRS = ["platform", "appVersion", "userId", "anonymousId", "buildNumber", "channel", "runtimeVersion", "updateId"];

const show = (v: FlagValue) => (typeof v === "string" ? `"${v}"` : String(v));

/** Campo de valor según el tipo del flag. */
const ValueInput = ({ type, value, onChange }: { type: Flag["type"]; value: FlagValue; onChange: (v: FlagValue) => void }) =>
  type === "boolean" ? (
    <select value={String(value === true)} onChange={(e) => onChange(e.target.value === "true")} aria-label="Valor">
      <option value="true">true</option>
      <option value="false">false</option>
    </select>
  ) : type === "number" ? (
    <input type="number" value={Number(value) || 0} onChange={(e) => onChange(Number(e.target.value))} style={{ width: 110 }} aria-label="Valor" />
  ) : (
    <input value={String(value)} onChange={(e) => onChange(e.target.value)} aria-label="Valor" />
  );

const coerce = (type: Flag["type"], v: FlagValue): FlagValue => (type === "boolean" ? v === true || v === "true" : type === "number" ? Number(v) || 0 : String(v));

const Editor = ({ appId, initial, onDone }: { appId: string; initial: Flag | null; onDone: () => void }) => {
  const [f, setF] = useState<Flag>(
    initial ?? { key: "", type: "boolean", defaultValue: false, enabled: true, description: "", rules: [], rollout: null },
  );
  const [error, setError] = useState<string | null>(null);
  const setType = (type: Flag["type"]) =>
    setF({
      ...f,
      type,
      defaultValue: coerce(type, f.defaultValue),
      rules: f.rules.map((r) => ({ ...r, value: coerce(type, r.value) })),
      rollout: f.rollout ? { ...f.rollout, value: coerce(type, f.rollout.value) } : null,
    });
  const setRule = (i: number, rule: Flag["rules"][number]) => setF({ ...f, rules: f.rules.map((r, j) => (j === i ? rule : r)) });
  const setCond = (i: number, j: number, c: Condition) => {
    const rule = f.rules[i];
    if (rule) setRule(i, { ...rule, conditions: rule.conditions.map((x, k) => (k === j ? c : x)) });
  };
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      const { key, ...body } = f;
      await api(`/api/apps/${appId}/flags/${encodeURIComponent(key)}`, { method: "PUT", body });
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };
  return (
    <form className="card stack" onSubmit={save}>
      <h2>{initial ? `Editar ${initial.key}` : "Nuevo flag"}</h2>
      <div className="row">
        <input value={f.key} disabled={!!initial} onChange={(e) => setF({ ...f, key: e.target.value })} placeholder="clave (p. ej. new-paywall)" aria-label="Clave" />
        <select value={f.type} onChange={(e) => setType(e.target.value as Flag["type"])} aria-label="Tipo">
          <option value="boolean">boolean</option>
          <option value="string">string (variante)</option>
          <option value="number">number</option>
        </select>
        <label className="row">
          <input type="checkbox" checked={f.enabled} onChange={(e) => setF({ ...f, enabled: e.target.checked })} /> Activo
        </label>
      </div>
      <input value={f.description ?? ""} onChange={(e) => setF({ ...f, description: e.target.value })} placeholder="Descripción" aria-label="Descripción" />
      <div className="row">
        <span className="muted">Valor por defecto</span>
        <ValueInput type={f.type} value={f.defaultValue} onChange={(v) => setF({ ...f, defaultValue: v })} />
        <span className="muted small">(también si el flag está inactivo)</span>
      </div>
      <h3>Reglas</h3>
      <p className="muted small" style={{ margin: 0 }}>
        Se evalúan en orden: la primera cuyas condiciones se cumplen todas decide el valor.
      </p>
      {f.rules.map((rule, i) => (
        <div key={i} className="card stack" style={{ padding: 12 }}>
          {rule.conditions.map((c, j) => (
            <div className="row" key={j}>
              <span className="muted">{j === 0 ? "Si" : "y"}</span>
              <select value={c.attr} onChange={(e) => setCond(i, j, { ...c, attr: e.target.value })} aria-label="Atributo">
                {[...new Set([...ATTRS, c.attr])].map((a) => (
                  <option key={a} value={a}>
                    {a}
                  </option>
                ))}
              </select>
              <select value={c.op} onChange={(e) => setCond(i, j, { ...c, op: e.target.value })} aria-label="Operador">
                {Object.entries(OPS).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
              <input
                value={Array.isArray(c.value) ? c.value.join(", ") : String(c.value)}
                onChange={(e) => setCond(i, j, { ...c, value: e.target.value })}
                placeholder={c.op === "in" || c.op === "not_in" ? "a, b, c" : "valor"}
                aria-label="Valor de la condición"
              />
              <button type="button" onClick={() => setRule(i, { ...rule, conditions: rule.conditions.filter((_, k) => k !== j) })}>
                Quitar
              </button>
            </div>
          ))}
          <div className="row">
            <button type="button" onClick={() => setRule(i, { ...rule, conditions: [...rule.conditions, { attr: "platform", op: "eq", value: "" }] })}>
              Añadir condición
            </button>
            <span className="muted">entonces</span>
            <ValueInput type={f.type} value={rule.value} onChange={(v) => setRule(i, { ...rule, value: v })} />
            <span className="spacer" />
            <button type="button" className="danger" onClick={() => setF({ ...f, rules: f.rules.filter((_, j) => j !== i) })}>
              Eliminar regla
            </button>
          </div>
        </div>
      ))}
      <div>
        <button
          type="button"
          onClick={() => setF({ ...f, rules: [...f.rules, { conditions: [{ attr: "platform", op: "eq", value: "ios" }], value: f.type === "boolean" ? true : f.defaultValue }] })}
        >
          Añadir regla
        </button>
      </div>
      <h3>Rollout gradual</h3>
      <div className="row">
        <label className="row">
          <input
            type="checkbox"
            checked={!!f.rollout}
            onChange={(e) => setF({ ...f, rollout: e.target.checked ? { percentage: 10, value: f.type === "boolean" ? true : f.defaultValue } : null })}
          />
          Activar
        </label>
        {f.rollout && (
          <>
            <input
              type="number"
              min={0}
              max={100}
              value={f.rollout.percentage}
              onChange={(e) => setF({ ...f, rollout: { ...(f.rollout as NonNullable<Flag["rollout"]>), percentage: Math.min(100, Math.max(0, Number(e.target.value))) } })}
              style={{ width: 80 }}
              aria-label="Porcentaje"
            />
            <span className="muted">% de usuarios recibe</span>
            <ValueInput type={f.type} value={f.rollout.value} onChange={(v) => setF({ ...f, rollout: { ...(f.rollout as NonNullable<Flag["rollout"]>), value: v } })} />
          </>
        )}
      </div>
      {error && <div className="error-box">{error}</div>}
      <div className="row">
        <button className="primary" disabled={!f.key.trim()}>
          Guardar
        </button>
        <button type="button" onClick={onDone}>
          Cancelar
        </button>
      </div>
    </form>
  );
};

export const FlagsTab = ({ app }: TabProps) => {
  const { data, error, reload } = useApi<Flag[]>(`/api/apps/${app.id}/flags`);
  const [editing, setEditing] = useState<Flag | "new" | null>(null);
  if (error) return <div className="error-box">{error}</div>;
  if (!data) return <div className="empty">Cargando…</div>;
  if (editing)
    return (
      <Editor
        appId={app.id}
        initial={editing === "new" ? null : editing}
        onDone={() => {
          setEditing(null);
          reload();
        }}
      />
    );
  const remove = async (f: Flag) => {
    if (!confirm(`¿Eliminar el flag «${f.key}»? Las apps volverán a su valor de defaults.`)) return;
    await api(`/api/apps/${app.id}/flags/${encodeURIComponent(f.key)}`, { method: "DELETE" });
    reload();
  };
  return (
    <section className="card">
      <div className="card-head">
        <h2>Feature flags</h2>
        <span className="sub">evaluados en el servidor por usuario, plataforma y versión</span>
        <span className="spacer" />
        <button className="primary" onClick={() => setEditing("new")}>
          Nuevo flag
        </button>
      </div>
      <DataTable
        rows={data}
        onRowClick={(f) => setEditing(f)}
        columns={[
          { key: "k", label: "Clave", render: (f) => <code>{f.key}</code> },
          { key: "t", label: "Tipo", render: (f) => f.type },
          { key: "e", label: "Estado", render: (f) => <span className="badge">{f.enabled ? "Activo" : "Inactivo"}</span> },
          { key: "d", label: "Por defecto", render: (f) => <code>{show(f.defaultValue)}</code> },
          { key: "r", label: "Reglas", num: true, render: (f) => f.rules.length },
          { key: "ro", label: "Rollout", render: (f) => (f.rollout ? `${f.rollout.percentage} % → ${show(f.rollout.value)}` : "—") },
          { key: "desc", label: "Descripción", render: (f) => <span className="muted">{f.description ?? ""}</span> },
          {
            key: "x",
            label: "",
            render: (f) => (
              <button
                className="danger"
                onClick={(e) => {
                  e.stopPropagation();
                  void remove(f);
                }}
              >
                Eliminar
              </button>
            ),
          },
        ]}
      />
    </section>
  );
};
