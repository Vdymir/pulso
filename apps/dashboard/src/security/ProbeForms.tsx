// Creates or changes an external probe, and shows its credential once.
import { useState } from "react";
import { errorText } from "../access/options.ts";
import { ShownOnce } from "../access/controls.tsx";
import { api, type Probe, type ProbeSecret, type ProbesReport } from "../api.ts";
import { tr } from "../locale.ts";

/** The credential, right after it is made. */
export const ProbeCredential = ({
  titleId,
  created,
  onClose,
}: {
  titleId: string;
  created: ProbeSecret;
  onClose: () => void;
}) => (
  <ShownOnce
    titleId={titleId}
    title={tr(`Credential of “${created.probe.name}”`, `Credencial de «${created.probe.name}»`)}
    label={tr("Probe credential", "Credencial de la sonda")}
    value={created.secret}
    onClose={onClose}
  >
    <p className="muted">
      {tr("Give it to the probe as", "Dásela a la sonda en")} <code>PULSO_PROBE_TOKEN</code>.{" "}
      {tr("It can only send the reports of this probe.", "Solo sirve para enviar los informes de esta sonda.")}
    </p>
  </ShownOnce>
);

export const ProbeForm = ({
  titleId,
  probe,
  destinations,
  onSaved,
  onClose,
}: {
  titleId: string;
  /** The one to change, or null for a new one. */
  probe: Probe | null;
  destinations: ProbesReport["destinations"];
  onSaved: () => void;
  onClose: () => void;
}) => {
  const [name, setName] = useState(probe?.name ?? "");
  // One that is not configured any more cannot be saved again.
  const [chosen, setChosen] = useState(probe?.destinations.filter((id) => destinations.some((d) => d.id === id)) ?? []);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<ProbeSecret | null>(null);
  if (created) return <ProbeCredential titleId={titleId} created={created} onClose={onClose} />;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || busy) return;
    setBusy(true);
    setError(null);
    const body = { name: name.trim(), destinations: chosen };
    try {
      if (probe) await api(`/api/probes/${encodeURIComponent(probe.id)}`, { method: "PUT", body });
      else setCreated(await api<ProbeSecret>("/api/probes", { method: "POST", body }));
      onSaved();
      if (probe) onClose();
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };

  return (
    <form className="stack" onSubmit={submit}>
      <h2 id={titleId}>{probe ? tr("Edit probe", "Editar sonda") : tr("Add probe", "Añadir sonda")}</h2>
      <label className="field">
        <span>{tr("Name", "Nombre")}</span>
        <input
          data-autofocus
          required
          maxLength={80}
          autoComplete="off"
          placeholder={tr("e.g. Office, second server", "p. ej. Oficina, segundo servidor")}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <fieldset className="choices">
        <legend>{tr("Tell when it stops reporting", "Avisar si deja de informar")}</legend>
        {destinations.length === 0 && (
          <small className="muted">
            {tr("This server has no alert destinations.", "Este servidor no tiene destinos de alertas.")}
          </small>
        )}
        {destinations.map((d) => (
          <label key={d.id} className="choice">
            <input
              type="checkbox"
              checked={chosen.includes(d.id)}
              disabled={!chosen.includes(d.id) && chosen.length >= 5}
              onChange={(e) => setChosen(e.target.checked ? [...chosen, d.id] : chosen.filter((id) => id !== d.id))}
            />
            <span>
              {d.name}
              <small>{d.type}</small>
            </span>
          </label>
        ))}
      </fieldset>
      {error && (
        <div className="error-box" role="alert">
          {error}
        </div>
      )}
      <div className="set-acts">
        <button className="primary" disabled={!name.trim() || busy}>
          {probe ? tr("Save", "Guardar") : tr("Add probe", "Añadir sonda")}
        </button>
        <button type="button" className="quiet" onClick={onClose}>
          {tr("Cancel", "Cancelar")}
        </button>
      </div>
    </form>
  );
};
