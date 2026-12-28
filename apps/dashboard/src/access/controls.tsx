// Controls that members and tokens share.
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import type { AppInfo } from "../api.ts";
import { CopyField } from "../charts.tsx";
import { tr } from "../locale.ts";
import { errorText } from "./options.ts";

/** Chooses every app (null, including apps created later) or a list of them. `chosenOnly` leaves only the list. */
export const AppPicker = ({
  apps,
  value,
  onChange,
  chosenOnly = false,
}: {
  apps: AppInfo[];
  value: string[] | null;
  onChange: (value: string[] | null) => void;
  chosenOnly?: boolean;
}) => {
  const hintId = useId();
  return (
    <fieldset className="choices" aria-describedby={value?.length === 0 ? hintId : undefined}>
      <legend>Apps</legend>
      <label className="choice">
        <input
          type="checkbox"
          checked={value === null}
          disabled={chosenOnly}
          onChange={(e) => onChange(e.target.checked ? null : [])}
        />
        <span>
          {tr("All apps", "Todas las apps")}
          <small>
            {chosenOnly
              ? tr(
                  "Not with the permission to publish OTA updates.",
                  "No está disponible con el permiso para publicar actualizaciones OTA.",
                )
              : tr("Includes apps created later.", "Incluye las apps que se creen después.")}
          </small>
        </span>
      </label>
      {value !== null && (
        <div className="choices-nested">
          {apps.map((a) => (
            <label key={a.id} className="choice">
              <input
                type="checkbox"
                checked={value.includes(a.id)}
                onChange={(e) => onChange(e.target.checked ? [...value, a.id] : value.filter((id) => id !== a.id))}
              />
              <span>{a.name}</span>
            </label>
          ))}
          {value.length === 0 && (
            <small id={hintId} className="muted">
              {tr("Choose at least one app.", "Elige al menos una app.")}
            </small>
          )}
        </div>
      )}
    </fieldset>
  );
};

/** A secret shown right after it is created. Focus moves to its heading because the form that made it is gone. */
export const ShownOnce = ({
  titleId,
  title,
  label,
  value,
  children,
  onClose,
}: {
  titleId: string;
  title: string;
  label: string;
  value: string;
  children: ReactNode;
  onClose: () => void;
}) => {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  return (
    <>
      <h2 id={titleId} ref={heading} tabIndex={-1}>
        {title}
      </h2>
      {children}
      <CopyField label={label} value={value} />
      <div className="notice">
        {tr(
          "This is the only time it is shown. Copy it now: Pulso keeps only a hash.",
          "Solo se muestra esta vez. Cópialo ahora: Pulso solo guarda un hash.",
        )}
      </div>
      <div className="set-acts">
        <button type="button" className="primary" onClick={onClose}>
          {tr("Done", "Listo")}
        </button>
      </div>
    </>
  );
};

/** Asks before a destructive action and shows its error in place. */
export const Confirm = ({
  titleId,
  title,
  action,
  onConfirm,
  onClose,
  children,
}: {
  titleId: string;
  title: string;
  action: string;
  onConfirm: () => Promise<void>;
  onClose: () => void;
  children: ReactNode;
}) => {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      await onConfirm();
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };
  return (
    <>
      <h2 id={titleId}>{title}</h2>
      {children}
      {error && (
        <div className="error-box" role="alert">
          {error}
        </div>
      )}
      <div className="set-acts">
        <button type="button" className="danger" disabled={busy} onClick={() => void run()}>
          {action}
        </button>
        <button type="button" data-autofocus onClick={onClose}>
          {tr("Cancel", "Cancelar")}
        </button>
      </div>
    </>
  );
};
