// Edits one flag: its value, rules and rollout.
import { useId, useState } from "react";
import { api, type Condition, type Flag, type FlagValue } from "../../api.ts";
import { LevelIcon } from "../../level.tsx";
import { tr } from "../../locale.ts";
import { Sentence, useFormFocus } from "../Settings.tsx";
import { off, on } from "../Flags.tsx";

/** As they read between an attribute and its value. */
const OPS: Record<string, string> = {
  eq: tr("is", "es"),
  neq: tr("is not", "no es"),
  in: tr("is one of", "es uno de"),
  not_in: tr("is none of", "no es ninguno de"),
  contains: tr("contains", "contiene"),
  gte: tr("is at least (number)", "es como mínimo (número)"),
  lte: tr("is at most (number)", "es como máximo (número)"),
  version_gte: tr("is version … or later", "es la versión … o posterior"),
  version_lt: tr("is before version", "es anterior a la versión"),
};
const ATTRS = ["platform", "appVersion", "userId", "anonymousId", "buildNumber", "channel", "runtimeVersion", "updateId"];

export const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** The value a flag sends, by its type. */
const ValueInput = ({ type, value, onChange }: { type: Flag["type"]; value: FlagValue; onChange: (v: FlagValue) => void }) =>
  type === "boolean" ? (
    <select
      value={String(value === true)}
      onChange={(e) => onChange(e.target.value === "true")}
      aria-label={tr("Value", "Valor")}
    >
      <option value="true">{on}</option>
      <option value="false">{off}</option>
    </select>
  ) : type === "number" ? (
    <input
      type="number"
      step="any"
      className="set-number"
      value={Number(value) || 0}
      onChange={(e) => onChange(Number(e.target.value))}
      aria-label={tr("Value", "Valor")}
    />
  ) : (
    <input
      className="set-event"
      value={String(value)}
      onChange={(e) => onChange(e.target.value)}
      aria-label={tr("Value", "Valor")}
    />
  );

const coerce = (type: Flag["type"], v: FlagValue): FlagValue =>
  type === "boolean" ? v === true || v === "true" : type === "number" ? Number(v) || 0 : String(v);

/** Creates or edits a flag. Read-only principals get the same form, disabled, to inspect rules and rollout. */
export const Editor = ({
  appId,
  initial,
  taken,
  readOnly,
  onDone,
  onCancel,
}: {
  appId: string;
  initial: Flag | null;
  /** Keys in use: saving a new flag with one of them would replace it. */
  taken: string[];
  readOnly: boolean;
  onDone: (key: string) => void;
  onCancel: () => void;
}) => {
  const [f, setF] = useState<Flag>(
    initial ?? { key: "", type: "boolean", defaultValue: false, enabled: true, description: "", rules: [], rollout: null },
  );
  const [error, setError] = useState<{ text: string; field?: "key" } | null>(null);
  const [busy, setBusy] = useState(false);
  const form = useFormFocus();
  const id = useId();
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
  const save = async () => {
    const key = initial ? initial.key : f.key.trim();
    const problem = !key
      ? tr("Enter a key, such as new-paywall.", "Escribe una clave, como new-paywall.")
      : !initial && taken.includes(key)
        ? tr("Another flag already uses that key.", "Otro flag ya usa esa clave.")
        : null;
    if (problem) {
      setError({ text: problem, field: "key" });
      form.current?.querySelector<HTMLElement>("[data-field=key]")?.focus();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const { key: _, ...body } = f;
      await api(`/api/apps/${appId}/flags/${encodeURIComponent(key)}`, { method: "PUT", body });
      onDone(key);
    } catch (err) {
      setError({ text: errorText(err) });
    } finally {
      setBusy(false);
    }
  };
  const { rollout } = f;
  return (
    <form
      ref={form}
      className="set-form"
      aria-labelledby={`${id}-title`}
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy && !readOnly) void save();
      }}
    >
      <fieldset className="plain set-fields" disabled={readOnly}>
        <h2 id={`${id}-title`}>
          {initial ? `${readOnly ? tr("Flag ", "Flag ") : tr("Edit ", "Editar ")}${initial.key}` : tr("New flag", "Nuevo flag")}
        </h2>
        <div className="set-line set-top">
          <label className="field set-name">
            <span>{tr("Key", "Clave")}</span>
            <input
              value={f.key}
              disabled={!!initial}
              autoCapitalize="off"
              spellCheck={false}
              data-field="key"
              aria-invalid={error?.field === "key" || undefined}
              aria-describedby={error?.field === "key" ? `${id}-problem` : `${id}-key`}
              onChange={(e) => {
                setF({ ...f, key: e.target.value });
                setError(null);
              }}
            />
            {error?.field === "key" ? (
              <span className="field-error set-problem" id={`${id}-problem`}>
                <LevelIcon level="act" size={12} />
                {error.text}
              </span>
            ) : (
              <small id={`${id}-key`}>
                {tr("The name your code reads, such as new-paywall.", "El nombre que lee tu código, como new-paywall.")}
              </small>
            )}
          </label>
          <label className="field">
            <span>{tr("Type", "Tipo")}</span>
            <select value={f.type} onChange={(e) => setType(e.target.value as Flag["type"])}>
              <option value="boolean">{tr("On or off (boolean)", "Activado o no (boolean)")}</option>
              <option value="string">{tr("Text or variant (string)", "Texto o variante (string)")}</option>
              <option value="number">{tr("Number (number)", "Número (number)")}</option>
            </select>
          </label>
        </div>
        <label className="field set-wide">
          <span>{tr("Description", "Descripción")}</span>
          <input value={f.description ?? ""} maxLength={500} onChange={(e) => setF({ ...f, description: e.target.value })} />
        </label>
        <label className="choice">
          <input type="checkbox" checked={f.enabled} onChange={(e) => setF({ ...f, enabled: e.target.checked })} />
          <span>
            <strong>{tr("Enabled", "Activo")}</strong>
            <small>
              {tr("While it is off, everyone gets the default value.", "Si está inactivo, todos reciben el valor por defecto.")}
            </small>
          </span>
        </label>

        <div>
          <h3>{tr("Rules", "Reglas")}</h3>
          <p className="sub">
            {tr(
              "Rules run in order. The first rule that matches all conditions sets the value.",
              "Se evalúan en orden: la primera cuyas condiciones se cumplen todas decide el valor.",
            )}
          </p>
          {f.rules.map((rule, i) => (
            <fieldset key={i} className="plain set-rule">
              <legend className="visually-hidden">{tr(`Rule ${i + 1}`, `Regla ${i + 1}`)}</legend>
              {rule.conditions.map((c, j) => (
                <div className="set-condition" key={j}>
                  <Sentence
                    text={
                      j === 0
                        ? tr("If {attribute} {operator} {value}", "Si {attribute} {operator} {value}")
                        : tr("and {attribute} {operator} {value}", "y {attribute} {operator} {value}")
                    }
                    parts={{
                      attribute: (
                        <select
                          value={c.attr}
                          onChange={(e) => setCond(i, j, { ...c, attr: e.target.value })}
                          aria-label={tr("Attribute", "Atributo")}
                        >
                          {[...new Set([...ATTRS, c.attr])].map((a) => (
                            <option key={a} value={a}>
                              {a}
                            </option>
                          ))}
                        </select>
                      ),
                      operator: (
                        <select
                          value={c.op}
                          onChange={(e) => setCond(i, j, { ...c, op: e.target.value })}
                          aria-label={tr("Operator", "Operador")}
                        >
                          {Object.entries(OPS).map(([k, v]) => (
                            <option key={k} value={k}>
                              {v}
                            </option>
                          ))}
                        </select>
                      ),
                      value: (
                        <input
                          className="set-event"
                          value={Array.isArray(c.value) ? c.value.join(", ") : String(c.value)}
                          onChange={(e) => setCond(i, j, { ...c, value: e.target.value })}
                          placeholder={c.op === "in" || c.op === "not_in" ? "a, b, c" : undefined}
                          autoCapitalize="off"
                          spellCheck={false}
                          aria-label={tr("Condition value", "Valor de la condición")}
                        />
                      ),
                    }}
                  />
                  {!readOnly && (
                    <button
                      type="button"
                      className="quiet"
                      aria-label={tr(`Remove condition ${j + 1}`, `Quitar la condición ${j + 1}`)}
                      onClick={() => setRule(i, { ...rule, conditions: rule.conditions.filter((_, k) => k !== j) })}
                    >
                      {tr("Remove", "Quitar")}
                    </button>
                  )}
                </div>
              ))}
              <Sentence
                text={
                  rule.conditions.length === 0
                    ? tr("For everyone, send {value}", "A todos, enviar {value}")
                    : tr("send {value}", "enviar {value}")
                }
                parts={{
                  value: <ValueInput type={f.type} value={rule.value} onChange={(v) => setRule(i, { ...rule, value: v })} />,
                }}
              />
              {!readOnly && (
                <div className="set-acts">
                  <button
                    type="button"
                    className="quiet"
                    onClick={() =>
                      setRule(i, { ...rule, conditions: [...rule.conditions, { attr: "platform", op: "eq", value: "" }] })
                    }
                  >
                    {tr("Add condition", "Añadir condición")}
                  </button>
                  <button
                    type="button"
                    className="quiet danger"
                    onClick={() => setF({ ...f, rules: f.rules.filter((_, j) => j !== i) })}
                  >
                    {tr("Delete rule", "Borrar regla")}
                  </button>
                </div>
              )}
            </fieldset>
          ))}
          {f.rules.length === 0 && readOnly && <p>{tr("No rules.", "Sin reglas.")}</p>}
          {!readOnly && (
            <button
              type="button"
              className="more"
              onClick={() =>
                setF({
                  ...f,
                  rules: [
                    ...f.rules,
                    {
                      conditions: [{ attr: "platform", op: "eq", value: "ios" }],
                      value: f.type === "boolean" ? true : f.defaultValue,
                    },
                  ],
                })
              }
            >
              {tr("Add rule", "Añadir regla")}
            </button>
          )}
        </div>

        <div>
          <h3 className="set-sub">{tr("Everyone else", "Los demás")}</h3>
          <label className="choice">
            <input
              type="checkbox"
              checked={!!rollout}
              onChange={(e) =>
                setF({
                  ...f,
                  rollout: e.target.checked ? { percentage: 10, value: f.type === "boolean" ? true : f.defaultValue } : null,
                })
              }
            />
            <span>
              <strong>{tr("Gradual rollout", "Despliegue gradual")}</strong>
              <small>
                {tr(
                  "Each person always gets the same answer while the percentage grows.",
                  "Cada persona recibe siempre la misma respuesta mientras el porcentaje sube.",
                )}
              </small>
            </span>
          </label>
          {rollout && (
            <Sentence
              text={tr("Send {value} to {percentage} of users", "Enviar {value} al {percentage} de los usuarios")}
              parts={{
                value: (
                  <ValueInput
                    type={f.type}
                    value={rollout.value}
                    onChange={(value) => setF({ ...f, rollout: { ...rollout, value } })}
                  />
                ),
                percentage: (
                  <span className="set-unit">
                    <input
                      type="number"
                      min={0}
                      max={100}
                      className="set-number"
                      value={rollout.percentage}
                      onChange={(e) =>
                        setF({
                          ...f,
                          rollout: { ...rollout, percentage: Math.min(100, Math.max(0, Number(e.target.value))) },
                        })
                      }
                      aria-label={tr("Percentage", "Porcentaje")}
                    />{" "}
                    %
                  </span>
                ),
              }}
            />
          )}
          <Sentence
            text={rollout ? tr("and {value} to the rest", "y {value} al resto") : tr("Send {value}", "Enviar {value}")}
            parts={{
              value: (
                <span role="group" aria-label={tr("Default value", "Valor por defecto")}>
                  <ValueInput type={f.type} value={f.defaultValue} onChange={(v) => setF({ ...f, defaultValue: v })} />
                </span>
              ),
            }}
          />
          <p className="sub">
            {tr(
              "This is the default value, also sent while the flag is off.",
              "Es el valor por defecto, también si el flag está inactivo.",
            )}
          </p>
        </div>
        {error && (
          <div className="error-box" role="alert">
            {error.text}
          </div>
        )}
      </fieldset>
      <div className="set-acts set-end">
        {readOnly ? (
          <button type="button" onClick={onCancel}>
            {tr("Close", "Cerrar")}
          </button>
        ) : (
          <>
            <button className="primary" aria-disabled={busy}>
              {busy ? tr("Saving…", "Guardando…") : tr("Save flag", "Guardar flag")}
            </button>
            <button type="button" className="quiet" disabled={busy} onClick={onCancel}>
              {tr("Cancel", "Cancelar")}
            </button>
          </>
        )}
      </div>
    </form>
  );
};
