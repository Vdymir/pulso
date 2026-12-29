// Which requests of the apps go to a service, and what people do through it. Nothing is guessed from similar names.
import { useState } from "react";
import { api, type Service, type ServiceTelemetry, type TelemetryFlow, type TelemetryRequest } from "../../api.ts";
import { int } from "../../format.ts";
import { useApi } from "../../hooks.ts";
import { tr } from "../../locale.ts";
import { Loading } from "../../section.tsx";
import { Form } from "./forms.tsx";
import { requestText } from "./impact-text.ts";

const MAX_REQUESTS = 10;
const MAX_FLOWS = 3;
type Row<T> = T & { key: number };
type RequestRow = Row<{ host: string; path: string }>;
type FlowRow = Row<{ from: TelemetryFlow["from"]; to: TelemetryFlow["to"]; withinMinutes: number }>;
let lastKey = 0;
const keyed = <T extends object>(row: T): Row<T> => ({ ...row, key: ++lastKey });

/** `api.example.com/checkout` is written in two fields, and an empty host is the origin of the web page. */
const toRequest = ({ host, path }: RequestRow): TelemetryRequest => ({ host: host.trim() || null, path: path.trim() || null });

interface Props {
  base: string;
  service: Service;
  onDone: () => void;
  onCancel: () => void;
}

const Loaded = ({ base, service, data, onDone, onCancel }: Props & { data: ServiceTelemetry }) => {
  const [requests, setRequests] = useState(() => data.requests.map((r) => keyed({ host: r.host ?? "", path: r.path ?? "" })));
  const [flows, setFlows] = useState<FlowRow[]>(() => data.flows.map((f) => keyed({ ...f })));
  const setRequest = (key: number, change: Partial<RequestRow>) =>
    setRequests((rows) => rows.map((r) => (r.key === key ? { ...r, ...change } : r)));
  const setFlow = (key: number, change: Partial<FlowRow>) =>
    setFlows((rows) => rows.map((f) => (f.key === key ? { ...f, ...change } : f)));
  const add = (host: string) => setRequests((rows) => [...rows, keyed({ host, path: "" })]);
  const chosen = new Set(requests.map((r) => r.host.trim().toLowerCase()));
  const hosts = data.seen.flatMap((x) => (x.host !== null && !chosen.has(x.host) ? [{ ...x, host: x.host }] : []));
  const step = (flow: FlowRow, side: "from" | "to", label: string) => (
    <>
      <label className="field">
        <span>{label}</span>
        <input
          required
          maxLength={120}
          value={flow[side].name}
          onChange={(e) => setFlow(flow.key, { [side]: { ...flow[side], name: e.target.value } })}
        />
      </label>
      <label className="field">
        <span>{tr("It is", "Es")}</span>
        <select
          value={flow[side].kind}
          onChange={(e) => setFlow(flow.key, { [side]: { ...flow[side], kind: e.target.value as "track" | "screen" } })}
        >
          <option value="track">{tr("An event", "Un evento")}</option>
          <option value="screen">{tr("A screen", "Una pantalla")}</option>
        </select>
      </label>
    </>
  );

  return (
    <Form
      title={tr(`Link ${service.name} to the app`, `Unir ${service.name} con la app`)}
      action={tr("Save link", "Guardar unión")}
      send={() =>
        api(`${base}/services/${encodeURIComponent(service.id)}/telemetry`, {
          method: "PUT",
          body: {
            requests: requests.map(toRequest),
            flows: flows.map(({ from, to, withinMinutes }) => ({ from, to, withinMinutes })),
            revision: data.revision,
          },
        })
      }
      onDone={onDone}
      onCancel={onCancel}
    >
      <div className="telemetry-part">
        <p>
          {tr(
            "Say which requests of the app go to this service. With them, an incident can show whether they failed more than the others.",
            "Di qué peticiones de la app van a este servicio. Con ellas, un incidente puede mostrar si fallaron más que las demás.",
          )}{" "}
          {requests.length === 0 &&
            (data.used.source === "monitors"
              ? tr(
                  `Until you choose some, the hosts of its monitors are used: ${data.used.requests.map(requestText).join(", ")}.`,
                  `Hasta que elijas alguna, se usan los hosts de sus monitores: ${data.used.requests.map(requestText).join(", ")}.`,
                )
              : tr("Nothing says it yet.", "Aún no lo dice nada."))}
        </p>
        {data.sharedWith.length > 0 && (
          <p className="notice">
            {tr(
              `These requests are also of ${data.sharedWith.join(", ")}. Add a path to tell them apart.`,
              `Estas peticiones también son de ${data.sharedWith.join(", ")}. Añade una ruta para distinguirlas.`,
            )}
          </p>
        )}
      </div>
      {requests.map((r, i) => (
        <fieldset key={r.key} className="telemetry-row">
          <legend>{tr(`Request ${i + 1}`, `Petición ${i + 1}`)}</legend>
          <label className="field">
            <span>Host</span>
            <input
              maxLength={253}
              required={!r.path.trim()}
              placeholder="api.example.com"
              value={r.host}
              onChange={(e) => setRequest(r.key, { host: e.target.value })}
            />
            <small>{tr("Empty for the origin of the web page itself", "Vacío para el origen de la propia web")}</small>
          </label>
          <label className="field">
            <span>{tr("Path (optional)", "Ruta (opcional)")}</span>
            <input
              maxLength={200}
              placeholder="/checkout"
              value={r.path}
              onChange={(e) => setRequest(r.key, { path: e.target.value })}
            />
            <small>{tr("And what is under it", "Y lo que cuelga de ella")}</small>
          </label>
          <button
            type="button"
            className="quiet danger"
            aria-label={tr(`Remove request ${i + 1}`, `Quitar la petición ${i + 1}`)}
            onClick={() => setRequests((rows) => rows.filter((x) => x.key !== r.key))}
          >
            {tr("Remove", "Quitar")}
          </button>
        </fieldset>
      ))}
      <div className="telemetry-part set-acts">
        <button type="button" disabled={requests.length >= MAX_REQUESTS} onClick={() => add("")}>
          {tr("Add request", "Añadir petición")}
        </button>
        {requests.length < MAX_REQUESTS &&
          hosts.slice(0, 6).map((x) => (
            <button key={x.host} type="button" className="quiet" onClick={() => add(x.host)}>
              {tr(`Add ${x.host} (${int(x.requests)} seen)`, `Añadir ${x.host} (${int(x.requests)} vistas)`)}
            </button>
          ))}
      </div>
      <p className="telemetry-part">
        {tr(
          "And what people do through it: of those who begin, how many finish in time.",
          "Y qué hacen las personas a través de él: de las que empiezan, cuántas terminan a tiempo.",
        )}
      </p>
      {flows.map((f, i) => (
        <fieldset key={f.key} className="telemetry-row">
          <legend>{tr(`Flow ${i + 1}`, `Flujo ${i + 1}`)}</legend>
          {step(f, "from", tr("They begin with", "Empiezan con"))}
          {step(f, "to", tr("They finish with", "Terminan con"))}
          <label className="field">
            <span>{tr("Within, in minutes", "En, minutos")}</span>
            <input
              type="number"
              required
              min={1}
              max={1440}
              value={Number.isNaN(f.withinMinutes) ? "" : f.withinMinutes}
              onChange={(e) => setFlow(f.key, { withinMinutes: e.target.valueAsNumber })}
            />
          </label>
          <button
            type="button"
            className="quiet danger"
            aria-label={tr(`Remove flow ${i + 1}`, `Quitar el flujo ${i + 1}`)}
            onClick={() => setFlows((rows) => rows.filter((x) => x.key !== f.key))}
          >
            {tr("Remove", "Quitar")}
          </button>
        </fieldset>
      ))}
      <div className="telemetry-part">
        <button
          type="button"
          disabled={flows.length >= MAX_FLOWS}
          onClick={() =>
            setFlows((rows) => [
              ...rows,
              keyed({ from: { kind: "track", name: "" }, to: { kind: "track", name: "" }, withinMinutes: 60 }),
            ])
          }
        >
          {tr("Add flow", "Añadir flujo")}
        </button>
      </div>
    </Form>
  );
};

export const TelemetryForm = (props: Props) => {
  const { data, error, reload } = useApi<ServiceTelemetry>(
    `${props.base}/services/${encodeURIComponent(props.service.id)}/telemetry`,
  );
  if (data) return <Loaded key={data.revision} {...props} data={data} />;
  if (!error) return <Loading />;
  return (
    <div className="error-box" role="alert">
      {error}{" "}
      <button type="button" onClick={reload}>
        {tr("Retry", "Reintentar")}
      </button>{" "}
      <button type="button" className="quiet" onClick={props.onCancel}>
        {tr("Cancel", "Cancelar")}
      </button>
    </div>
  );
};
