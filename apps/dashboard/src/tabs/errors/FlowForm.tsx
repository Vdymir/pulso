// Corrects what people reach before an error, when Pulso did not find it or got it wrong.
import { type FormEvent, useId, useState } from "react";
import type { FixReview, FlowKind, PlatformVerdict } from "../../api.ts";
import { platformName } from "../../format.ts";
import { tr } from "../../locale.ts";
import { useFormFocus } from "../Settings.tsx";
import { FLOW_KINDS } from "./verification-text.ts";

export const FlowForm = ({
  verdict: { platform, flow },
  review,
  busy,
  onSave,
  onCancel,
}: {
  verdict: PlatformVerdict;
  review: FixReview;
  busy: boolean;
  onSave: (flows: FixReview["flows"]) => void;
  onCancel: () => void;
}) => {
  const [kind, setKind] = useState<FlowKind>(flow?.kind ?? "screen");
  const [name, setName] = useState(flow?.name ?? "");
  const form = useFormFocus();
  const heading = useId();
  const others = review.flows.filter((f) => f.platform !== platform);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    onSave([...others, { platform, kind, name: name.trim() }]);
  };
  return (
    <form ref={form} className="set-form" aria-labelledby={heading} onSubmit={submit}>
      <h5 id={heading}>
        {tr(
          `What people do before the error on ${platformName(platform)}`,
          `Qué se hace antes del error en ${platformName(platform)}`,
        )}
      </h5>
      <div className="compare-fields">
        <label className="field">
          <span>{tr("Kind", "Tipo")}</span>
          <select value={kind} onChange={(e) => setKind(e.target.value as FlowKind)}>
            {Object.entries(FLOW_KINDS).map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>{tr("Exact name", "Nombre exacto")}</span>
          <input required maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
      </div>
      <p className="muted">
        {tr(
          "Choose something that happens with and without the error. An event that is only sent when it fails goes away with it.",
          "Elige algo que ocurra con el error y sin él. Un evento que solo se envía cuando falla desaparece con el error.",
        )}
      </p>
      <div className="set-acts">
        <button className="primary" disabled={busy}>
          {busy ? tr("Saving…", "Guardando…") : tr("Save flow", "Guardar flujo")}
        </button>
        {review.flows.length > others.length && (
          <button type="button" className="quiet" disabled={busy} onClick={() => onSave(others)}>
            {tr("Let Pulso find it", "Que lo busque Pulso")}
          </button>
        )}
        <button type="button" className="quiet" disabled={busy} onClick={onCancel}>
          {tr("Cancel", "Cancelar")}
        </button>
      </div>
    </form>
  );
};
