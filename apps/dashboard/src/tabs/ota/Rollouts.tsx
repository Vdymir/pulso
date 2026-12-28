// Gradual rollouts: who is offered each update, and the controls to go on, pause or cancel.
import { type FormEvent, useId, useState } from "react";
import { api, type OtaRolloutStatus, type OtaUpdate } from "../../api.ts";
import { type Column, DataTable } from "../../charts.tsx";
import { Dialog } from "../../Dialog.tsx";
import { ago, platformName } from "../../format.ts";
import { Level } from "../../level.tsx";
import { tr } from "../../locale.ts";
import { Section } from "../../section.tsx";
import { useAccess } from "../../session.tsx";

/** The usual steps. Any whole percentage works. */
const STEPS = [5, 25, 50, 100];

export const rolloutStatus = (status: OtaRolloutStatus) =>
  ({
    active: tr("Active", "Activa"),
    paused: tr("Paused", "En pausa"),
    completed: tr("Completed", "Completada"),
    cancelled: tr("Cancelled", "Cancelada"),
    superseded: tr("Replaced", "Sustituida"),
  })[status];

/** Whether two updates compete for the same builds. */
export const sameBuilds = (a: OtaUpdate, b: OtaUpdate) =>
  a.channel === b.channel && a.platform === b.platform && a.runtimeVersion === b.runtimeVersion && a.keyId === b.keyId;

const offeredColumn: Column<OtaUpdate> = {
  key: "o",
  label: tr("Offered to", "Se ofrece a"),
  render: ({ rollout }) =>
    rollout && (
      <>
        {rollout.status === "active" ? (
          <strong>{rollout.percentage}%</strong>
        ) : (
          <Level level={rollout.status === "paused" ? "watch" : "quiet"}>
            {rolloutStatus(rollout.status)} · {rollout.percentage}%
          </Level>
        )}
        <div className="sub">{ago(rollout.updatedAt)}</div>
      </>
    ),
};

type Change = { status?: "active" | "paused" | "cancelled"; percentage?: number };

const RolloutDialog = ({
  appId,
  update,
  onClose,
  onChanged,
}: {
  appId: string;
  update: OtaUpdate;
  onClose: () => void;
  onChanged: () => void;
}) => {
  const titleId = useId();
  const { status, percentage, revision } = update.rollout!;
  const steps = STEPS.filter((step) => step > percentage);
  const [value, setValue] = useState(String(steps[0] ?? 100));
  const [cancelling, setCancelling] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const send = async (change: Change) => {
    setSaving(true);
    setError(null);
    try {
      // The server refuses it if the rollout is no longer the one on screen.
      await api(`/api/apps/${appId}/ota/updates/${update.id}/rollout`, { method: "PUT", body: { revision, ...change } });
      onChanged();
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      setSaving(false);
      onChanged();
    }
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void send({ percentage: Number(value) });
  };
  const platform = platformName(update.platform);
  return (
    <Dialog labelledBy={titleId} onClose={onClose}>
      <h2 id={titleId}>{tr("Change rollout", "Cambiar la distribución")}</h2>
      <p>
        {tr(
          `${platform} builds of ${update.channel} with runtime ${update.runtimeVersion}. ${status === "paused" ? `Paused at ${percentage}%: nobody new gets it.` : `Offered to ${percentage}% of installations.`}`,
          `Builds de ${platform} del canal ${update.channel} con runtime ${update.runtimeVersion}. ${status === "paused" ? `En pausa al ${percentage} %: nadie más la recibe.` : `Se ofrece al ${percentage} % de las instalaciones.`}`,
        )}
      </p>
      {status === "active" && (
        <form className="stack" onSubmit={submit}>
          <div className="set-acts" role="group" aria-label={tr("Usual steps", "Pasos habituales")}>
            {steps.map((step) => (
              <button key={step} type="button" aria-pressed={value === String(step)} onClick={() => setValue(String(step))}>
                {step}%
              </button>
            ))}
          </div>
          <label className="field">
            {tr("New percentage", "Nuevo porcentaje")}
            <input
              type="number"
              required
              min={percentage + 1}
              max={100}
              step={1}
              value={value}
              onChange={(e) => setValue(e.target.value)}
            />
          </label>
          <div className="set-acts">
            <button type="submit" className="primary" disabled={saving}>
              {value === "100" ? tr("Offer to everyone", "Ofrecer a todos") : tr("Raise percentage", "Subir porcentaje")}
            </button>
          </div>
        </form>
      )}
      <ul className="set-list">
        <li>
          {tr(
            "The percentage says who may get the update, not how many have it. Whoever is in stays in when it grows, and it cannot shrink.",
            "El porcentaje indica quién puede recibir la actualización, no cuántos la tienen. Quien entra sigue dentro cuando sube, y no puede bajar.",
          )}
        </li>
        <li>
          {tr(
            "Pausing or cancelling does not remove it from the apps that already have it. To bring them back, use “Go back to this” on an earlier update.",
            "Pausar o cancelar no la quita de las apps que ya la tienen. Para hacerlas volver, usa «Volver a esta» en una actualización anterior.",
          )}
        </li>
      </ul>
      {error && (
        <div className="error-box" role="alert">
          {error}
        </div>
      )}
      <div className="set-acts">
        {status === "active" ? (
          <button type="button" disabled={saving} onClick={() => void send({ status: "paused" })}>
            {tr("Pause", "Pausar")}
          </button>
        ) : (
          <button type="button" className="primary" disabled={saving} onClick={() => void send({ status: "active" })}>
            {tr("Resume", "Reanudar")}
          </button>
        )}
        <button
          type="button"
          className="quiet danger"
          disabled={saving}
          onClick={() => (cancelling ? void send({ status: "cancelled" }) : setCancelling(true))}
        >
          {cancelling ? tr("Cancel it for good", "Cancelarla para siempre") : tr("Cancel rollout", "Cancelar la distribución")}
        </button>
        <button type="button" className="quiet" onClick={onClose}>
          {tr("Close", "Cerrar")}
        </button>
      </div>
    </Dialog>
  );
};

export const Rollouts = ({
  appId,
  rollouts,
  columns,
  onChanged,
}: {
  appId: string;
  rollouts: OtaUpdate[];
  /** What the update is and who was seen running it, as in the other lists. */
  columns: { before: Column<OtaUpdate>[]; after: Column<OtaUpdate>[] };
  onChanged: () => void;
}) => {
  const canPublish = useAccess().can("ota");
  const [target, setTarget] = useState<string | null>(null);
  // By ID, so that the dialog shows the newest state after a refused change.
  const open = rollouts.find((u) => u.id === target && u.rollout?.status !== "cancelled");
  return (
    <Section
      title={tr("Gradual rollouts", "Distribución gradual")}
      note={tr("Everyone else gets the update above", "Los demás reciben la actualización de arriba")}
    >
      <DataTable
        rows={rollouts}
        columns={[
          ...columns.before,
          offeredColumn,
          ...columns.after,
          ...(canPublish
            ? [
                {
                  key: "x",
                  label: "",
                  render: (u: OtaUpdate) =>
                    u.rollout?.status !== "cancelled" && (
                      <span className="set-row-acts">
                        <button type="button" className="quiet" aria-haspopup="dialog" onClick={() => setTarget(u.id)}>
                          {tr("Change", "Cambiar")}
                          <span className="visually-hidden">: {u.message ?? u.id}</span>
                        </button>
                      </span>
                    ),
                },
              ]
            : []),
        ]}
      />
      <p className="sub set-after">
        {tr(
          "“Offered to” is the share of installations that may get the update. It is not how many have it: Pulso does not count downloads.",
          "«Se ofrece a» es la parte de las instalaciones que puede recibir la actualización. No es cuántas la tienen: Pulso no cuenta descargas.",
        )}
      </p>
      {open && (
        <RolloutDialog
          key={open.rollout!.revision}
          appId={appId}
          update={open}
          onClose={() => setTarget(null)}
          onChanged={onChanged}
        />
      )}
    </Section>
  );
};
