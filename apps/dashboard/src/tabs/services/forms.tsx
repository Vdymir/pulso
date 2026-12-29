// The forms of a service and of a monitor.
import { type FormEvent, type ReactNode, useId, useState } from "react";
import { api, type Monitor, type MonitorSettings, type Service, type ServicesState } from "../../api.ts";
import { tr } from "../../locale.ts";
import { useFormFocus } from "../Settings.tsx";
import { intervalText, settingsOf } from "./text.ts";

/** Sends the form and shows what the server says about it. */
export const Form = ({
  title,
  action,
  send,
  onDone,
  onCancel,
  children,
}: {
  title: string;
  action: string;
  send: () => Promise<unknown>;
  onDone: () => void;
  onCancel: () => void;
  children: ReactNode;
}) => {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const form = useFormFocus();
  const heading = useId();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await send();
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  };
  return (
    <form ref={form} className="set-form" aria-labelledby={heading} onSubmit={(e) => void submit(e)}>
      <h3 id={heading}>{title}</h3>
      <div className="monitor-fields">{children}</div>
      {error && (
        <div className="error-box" role="alert">
          {error}
        </div>
      )}
      <div className="set-acts">
        <button className="primary" disabled={busy}>
          {busy ? tr("Saving…", "Guardando…") : action}
        </button>
        <button type="button" className="quiet" disabled={busy} onClick={onCancel}>
          {tr("Cancel", "Cancelar")}
        </button>
      </div>
    </form>
  );
};

export const ServiceForm = ({
  base,
  service,
  onDone,
  onCancel,
}: {
  base: string;
  service: Service | null;
  onDone: () => void;
  onCancel: () => void;
}) => {
  const [name, setName] = useState(service?.name ?? "");
  const [environment, setEnvironment] = useState(service?.environment ?? "production");
  return (
    <Form
      title={service ? tr("Edit service", "Editar servicio") : tr("New service", "Nuevo servicio")}
      action={tr("Save service", "Guardar servicio")}
      send={() =>
        api(service ? `${base}/services/${encodeURIComponent(service.id)}` : `${base}/services`, {
          method: service ? "PUT" : "POST",
          body: { name: name.trim(), environment: environment.trim() },
        })
      }
      onDone={onDone}
      onCancel={onCancel}
    >
      <label className="field">
        <span>{tr("Name", "Nombre")}</span>
        <input required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
        <small>{tr("The service.name of its telemetry", "El service.name de su telemetría")}</small>
      </label>
      <label className="field">
        <span>{tr("Environment", "Entorno")}</span>
        <input required maxLength={80} value={environment} onChange={(e) => setEnvironment(e.target.value)} />
        <small>{tr("The same one your apps send", "El mismo que envían tus apps")}</small>
      </label>
    </Form>
  );
};

const INTERVALS = [60, 120, 300, 600, 1800, 3600, 21_600, 86_400];
const DEFAULTS: MonitorSettings = {
  name: "",
  url: "https://",
  method: "GET",
  intervalSeconds: 60,
  timeoutMs: 10_000,
  expectedStatus: ["200-299"],
  expectedText: null,
  maxRedirects: 0,
  failAfter: 3,
  recoverAfter: 2,
  paused: false,
};

export const MonitorForm = ({
  base,
  service,
  monitor,
  limits,
  onDone,
  onCancel,
}: {
  base: string;
  service: Service;
  monitor: Monitor | null;
  limits: ServicesState["monitoring"]["limits"];
  onDone: () => void;
  onCancel: () => void;
}) => {
  const [m, setM] = useState<MonitorSettings>(() => (monitor ? settingsOf(monitor) : DEFAULTS));
  const [statuses, setStatuses] = useState(() => m.expectedStatus.join(", "));
  const set = (change: Partial<MonitorSettings>) => setM((before) => ({ ...before, ...change }));
  const number = (key: "maxRedirects" | "failAfter" | "recoverAfter", label: string, min: number, max: number) => (
    <label className="field">
      <span>{label}</span>
      <input
        type="number"
        required
        min={min}
        max={max}
        value={Number.isNaN(m[key]) ? "" : m[key]}
        onChange={(e) => set({ [key]: e.target.valueAsNumber })}
      />
    </label>
  );
  const intervals = [...new Set([...INTERVALS.filter((s) => s >= limits.minIntervalSeconds), m.intervalSeconds])];
  return (
    <Form
      title={
        monitor ? tr("Edit monitor", "Editar monitor") : tr(`New monitor of ${service.name}`, `Nuevo monitor de ${service.name}`)
      }
      action={tr("Save monitor", "Guardar monitor")}
      send={() =>
        api(
          monitor
            ? `${base}/monitors/${encodeURIComponent(monitor.id)}`
            : `${base}/services/${encodeURIComponent(service.id)}/monitors`,
          {
            method: monitor ? "PUT" : "POST",
            body: {
              ...m,
              name: m.name.trim(),
              url: m.url.trim(),
              expectedStatus: statuses.split(/[\s,]+/).filter(Boolean),
              expectedText: m.method === "HEAD" ? null : m.expectedText || null,
            },
          },
        )
      }
      onDone={onDone}
      onCancel={onCancel}
    >
      <label className="field">
        <span>{tr("Name", "Nombre")}</span>
        <input required maxLength={80} value={m.name} onChange={(e) => set({ name: e.target.value })} />
      </label>
      <label className="field monitor-url">
        <span>URL</span>
        <input type="url" required maxLength={500} value={m.url} onChange={(e) => set({ url: e.target.value })} />
        <small>
          {tr(
            "Without credentials or a query. Everyone who can see this app can read it.",
            "Sin credenciales ni parámetros. Puede leerla cualquiera que vea esta app.",
          )}
        </small>
      </label>
      <label className="field">
        <span>{tr("Method", "Método")}</span>
        <select value={m.method} onChange={(e) => set({ method: e.target.value as MonitorSettings["method"] })}>
          <option>GET</option>
          <option>HEAD</option>
        </select>
      </label>
      <label className="field">
        <span>{tr("Check", "Comprobar")}</span>
        <select value={m.intervalSeconds} onChange={(e) => set({ intervalSeconds: Number(e.target.value) })}>
          {intervals
            .sort((a, b) => a - b)
            .map((s) => (
              <option key={s} value={s}>
                {intervalText(s)}
              </option>
            ))}
        </select>
      </label>
      <label className="field">
        <span>{tr("Timeout, in seconds", "Tiempo límite, en segundos")}</span>
        <input
          type="number"
          required
          min={1}
          max={limits.maxTimeoutMs / 1000}
          value={Number.isNaN(m.timeoutMs) ? "" : m.timeoutMs / 1000}
          onChange={(e) => set({ timeoutMs: e.target.valueAsNumber * 1000 })}
        />
      </label>
      <label className="field">
        <span>{tr("Expected status", "Estado esperado")}</span>
        <input required value={statuses} onChange={(e) => setStatuses(e.target.value)} />
        <small>{tr("Such as 200-299, 401", "Por ejemplo, 200-299, 401")}</small>
      </label>
      {m.method === "GET" && (
        <label className="field">
          <span>{tr("Text it must contain (optional)", "Texto que debe contener (opcional)")}</span>
          <input maxLength={200} value={m.expectedText ?? ""} onChange={(e) => set({ expectedText: e.target.value })} />
        </label>
      )}
      {number("maxRedirects", tr("Redirects to follow", "Redirecciones a seguir"), 0, 3)}
      {number("failAfter", tr("Failures in a row to be down", "Fallos seguidos para estar caído"), 2, 10)}
      {number("recoverAfter", tr("Successes in a row to be up", "Aciertos seguidos para estar activo"), 2, 10)}
      <label className="choice">
        <input type="checkbox" checked={m.paused} onChange={(e) => set({ paused: e.target.checked })} />
        <span>{tr("Paused", "En pausa")}</span>
      </label>
    </Form>
  );
};
