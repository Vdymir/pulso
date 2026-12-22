import { type FormEvent, useState } from "react";
import { api, type IngestLimit } from "./api.ts";
import { date, int } from "./format.ts";
import { useApi } from "./hooks.ts";
import { LevelIcon } from "./level.tsx";
import { tr } from "./locale.ts";
import { Loading } from "./section.tsx";
import { useAccess } from "./session.tsx";
import { Setting } from "./tabs/Settings.tsx";

const DAY = 86_400_000;

type Mode = "default" | "none" | "custom";
const modeOf = (limit: number | null): Mode => (limit === null ? "default" : limit === 0 ? "none" : "custom");

const perMinute = (n: number) => tr(`${int(n)} events per minute`, `${int(n)} eventos por minuto`);

const Form = ({ appId, limit, onSaved }: { appId: string; limit: IngestLimit; onSaved: (next: IngestLimit) => void }) => {
  const [mode, setMode] = useState(modeOf(limit.eventsPerMinute));
  const [value, setValue] = useState(String(limit.eventsPerMinute || limit.serverDefault || 6000));
  const [status, setStatus] = useState<{ error: boolean; text: string } | null>(null);
  const [saving, setSaving] = useState(false);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setStatus(null);
    try {
      const eventsPerMinute = mode === "default" ? null : mode === "none" ? 0 : Number(value);
      onSaved(await api<IngestLimit>(`/api/apps/${appId}/limits`, { method: "PUT", body: { eventsPerMinute } }));
      setStatus({ error: false, text: tr("Limit saved", "Límite guardado") });
    } catch (e) {
      setStatus({ error: true, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setSaving(false);
    }
  };

  return (
    <form className="set-line" onSubmit={(e) => void save(e)}>
      <label className="field">
        <span>{tr("Limit", "Límite")}</span>
        <select value={mode} onChange={(e) => setMode(e.target.value as Mode)}>
          <option value="default">
            {limit.serverDefault === null
              ? tr("Server default (no limit)", "Por defecto del servidor (sin límite)")
              : tr(
                  `Server default (${perMinute(limit.serverDefault)})`,
                  `Por defecto del servidor (${perMinute(limit.serverDefault)})`,
                )}
          </option>
          <option value="custom">{tr("Own limit", "Límite propio")}</option>
          <option value="none">{tr("No limit", "Sin límite")}</option>
        </select>
      </label>
      {mode === "custom" && (
        <label className="field">
          <span>{tr("Events per minute", "Eventos por minuto")}</span>
          <input
            type="number"
            required
            min={60}
            max={10_000_000}
            step={1}
            value={value}
            onChange={(e) => setValue(e.target.value)}
          />
        </label>
      )}
      <button type="submit" disabled={saving}>
        {saving ? tr("Saving…", "Guardando…") : tr("Save limit", "Guardar límite")}
      </button>
      <span className={status?.error ? "field-error" : "small"} role={status?.error ? "alert" : "status"}>
        {status?.text}
      </span>
    </form>
  );
};

/** How many events per minute the server takes from this app. */
export const IngestLimitCard = ({ appId }: { appId: string }) => {
  const canManage = useAccess().can("manage");
  const { data, error, reload, setData } = useApi<IngestLimit>(`/api/apps/${appId}/limits`);
  const title = tr("Ingest limit", "Límite de ingesta");
  return (
    <Setting
      id="limit"
      title={title}
      label={title}
      help={tr(
        "Protects the server if someone copies the public key or a bug sends events in a loop. Devices keep what goes over the limit and send it later. Flags and surveys keep working.",
        "Protege el servidor si alguien copia la clave pública o un error envía eventos en bucle. Los dispositivos guardan lo que supera el límite y lo envían después. Los flags y las encuestas siguen funcionando.",
      )}
    >
      {!data && !error && <Loading rows={2} />}
      {error && (
        <div className="error-box" role="alert">
          {error}{" "}
          <button type="button" onClick={reload}>
            {tr("Retry", "Reintentar")}
          </button>
        </div>
      )}
      {data && (
        <>
          <p>
            {data.effective === null || data.burst === null
              ? tr("This app has no limit.", "Esta app no tiene límite.")
              : tr(
                  `This app can send ${perMinute(data.effective)} on average, and up to ${int(data.burst)} at once.`,
                  `Esta app puede enviar ${perMinute(data.effective)} de media, y hasta ${int(data.burst)} de golpe.`,
                )}
          </p>
          {data.lastThrottledAt !== null && (
            <p className="set-refused">
              {/* Only a recent one is worth a look: the total never goes down. */}
              {Date.now() - data.lastThrottledAt < DAY && <LevelIcon level="watch" />}{" "}
              {tr(
                `Requests refused so far: ${int(data.throttled)}. Last one: ${date(data.lastThrottledAt)}.`,
                `Peticiones rechazadas hasta ahora: ${int(data.throttled)}. La última: ${date(data.lastThrottledAt)}.`,
              )}
            </p>
          )}
          {canManage && <Form appId={appId} limit={data} onSaved={setData} />}
        </>
      )}
    </Setting>
  );
};
