import "./metrics.css";
import { useId } from "react";
import type { TabProps } from "../AppView.tsx";
import { DataTable, Tile } from "../charts.tsx";
import { CsvButton, ratioHeader } from "../CsvButton.tsx";
import { lastDays } from "../csv.ts";
import { int, pct } from "../format.ts";
import { useApi, useStored } from "../hooks.ts";
import { tr } from "../locale.ts";
import { CampaignConversion, WINDOWS, windowLabel } from "./CampaignConversion.tsx";
import { MetricList } from "./MetricList.tsx";

export type AttributionModel = "first_user" | "session";
export type CampaignField = "source" | "medium" | "campaign" | "term" | "content";

export interface AttributionRow {
  value: string | null;
  count: number;
  converted: number | null;
  rate: number | null;
}

export interface AttributionReport {
  model: AttributionModel;
  by: CampaignField;
  goal: string | null;
  total: number;
  attributed: number;
  rows: AttributionRow[];
  otherRows: number;
  unattributed: { count: number; converted: number | null; rate: number | null };
}

const FIELDS: Record<CampaignField, () => string> = {
  source: () => tr("Source", "Fuente"),
  medium: () => tr("Medium", "Medio"),
  campaign: () => tr("Campaign", "Campaña"),
  term: () => tr("Term", "Término"),
  content: () => tr("Content", "Contenido"),
};

const UNKNOWN: Record<CampaignField, () => string> = {
  source: () => tr("Unknown source", "Fuente desconocida"),
  medium: () => tr("Unknown medium", "Medio desconocido"),
  campaign: () => tr("No campaign name", "Sin nombre de campaña"),
  term: () => tr("No term", "Sin término"),
  content: () => tr("No content", "Sin contenido"),
};

type Line = AttributionRow & { key: string; label: string; muted?: boolean };

export const AttributionTab = ({ app, days }: TabProps) => {
  const [model, setModel] = useStored<AttributionModel>("pulso:attribution:model", "first_user");
  const [by, setBy] = useStored<CampaignField>("pulso:attribution:by", "source");
  const [goal, setGoal] = useStored("pulso:attribution:goal", "");
  // One window for both tables, so they count the same conversions.
  const [storedWindow, setWindowDays] = useStored("pulso:attribution:window", "");
  const windowDays = WINDOWS[model].includes(storedWindow) ? storedWindow : "";
  const params = new URLSearchParams({ days: String(days), model, by });
  if (goal) params.set("goal", goal);
  if (windowDays) params.set("windowDays", windowDays);
  const { data, error, loading } = useApi<AttributionReport>(`/api/apps/${app.id}/attribution?${params}`);
  const goalList = useId();
  const events = useApi<{ track: { name: string }[] }>(`/api/apps/${app.id}/events?days=90`);
  const goals = (events.data?.track ?? []).map((e) => e.name).filter((name) => name !== "campaign_open");

  const unit = model === "first_user" ? tr("new users", "usuarios nuevos") : tr("sessions", "sesiones");
  const share = (n: number) => (data && data.total > 0 ? n / data.total : null);
  const lines: Line[] = data
    ? [
        ...data.rows.map((r) => ({ ...r, key: r.value ?? "\0unknown", label: r.value ?? UNKNOWN[data.by]() })),
        ...(data.unattributed.count > 0
          ? [
              {
                ...data.unattributed,
                value: null,
                key: "\0unattributed",
                label: tr("Direct or unattributed", "Directo o sin atribuir"),
                muted: true,
              },
            ]
          : []),
      ]
    : [];
  const columns = [
    {
      key: "v",
      label: FIELDS[by](),
      render: (r: Line) => (r.muted || r.value === null ? <span className="muted">{r.label}</span> : <strong>{r.label}</strong>),
      value: (r: Line) => r.label,
    },
    {
      key: "n",
      label: model === "first_user" ? tr("New users", "Usuarios nuevos") : tr("Sessions", "Sesiones"),
      num: true,
      render: (r: Line) => int(r.count),
      value: (r: Line) => r.count,
    },
    {
      key: "s",
      label: tr("Share", "Porcentaje"),
      num: true,
      render: (r: Line) => pct(share(r.count)),
      csvLabel: ratioHeader(tr("Share", "Porcentaje")),
      value: (r: Line) => share(r.count),
    },
    ...(data?.goal
      ? [
          {
            key: "c",
            label: tr("Converted", "Convertidos"),
            num: true,
            render: (r: Line) => int(r.converted),
            value: (r: Line) => r.converted,
          },
          {
            key: "r",
            label: tr("Conversion", "Conversión"),
            num: true,
            render: (r: Line) => pct(r.rate),
            csvLabel: ratioHeader(tr("Conversion", "Conversión")),
            value: (r: Line) => r.rate,
          },
        ]
      : []),
  ];

  return (
    <div className={`stack metrics${loading ? " loading" : ""}`}>
      <section className="card">
        <form
          className="row"
          aria-label={tr("Attribution options", "Opciones de atribución")}
          onSubmit={(e) => {
            e.preventDefault();
            const value = new FormData(e.currentTarget).get("goal");
            setGoal(typeof value === "string" ? value.trim() : "");
          }}
        >
          <label className="row">
            <span className="muted">{tr("Model", "Modelo")}</span>
            <select value={model} onChange={(e) => setModel(e.target.value as AttributionModel)}>
              <option value="first_user">{tr("First user touch", "Primer contacto del usuario")}</option>
              <option value="session">{tr("Session", "Sesión")}</option>
            </select>
          </label>
          <label className="row">
            <span className="muted">{tr("Group by", "Agrupar por")}</span>
            <select value={by} onChange={(e) => setBy(e.target.value as CampaignField)}>
              {(Object.keys(FIELDS) as CampaignField[]).map((f) => (
                <option key={f} value={f}>
                  {FIELDS[f]()}
                </option>
              ))}
            </select>
          </label>
          <label className="row">
            <span className="muted">{tr("Window", "Ventana")}</span>
            <select value={windowDays} onChange={(e) => setWindowDays(e.target.value)}>
              {WINDOWS[model].map((w) => (
                <option key={w} value={w}>
                  {windowLabel(model, w)}
                </option>
              ))}
            </select>
          </label>
          <input
            name="goal"
            list={goalList}
            defaultValue={goal}
            aria-label={tr("Conversion event (optional)", "Evento de conversión (opcional)")}
            placeholder="purchase_completed"
            maxLength={120}
          />
          <datalist id={goalList}>
            {goals.map((name) => (
              <option key={name} value={name} />
            ))}
          </datalist>
          <button className="primary">{tr("Apply", "Aplicar")}</button>
        </form>
      </section>

      {error && <div className="error-box">{error}</div>}
      {!data && !error && <div className="empty">{tr("Loading…", "Cargando…")}</div>}

      {data && (
        <>
          <section className="metrics-kpis" aria-label={tr("Summary", "Resumen")}>
            <Tile
              label={model === "first_user" ? tr("New users", "Usuarios nuevos") : tr("Sessions", "Sesiones")}
              value={int(data.total)}
            />
            <Tile
              label={tr("From a campaign", "Desde una campaña")}
              value={pct(share(data.attributed))}
              hint={`${int(data.attributed)} ${unit}`}
            />
            <Tile
              label={tr("Direct or unattributed", "Directo o sin atribuir")}
              value={int(data.unattributed.count)}
              hint={tr("no campaign_open in the entry session", "sin campaign_open en la sesión de entrada")}
            />
          </section>

          <section className="card" aria-label={tr("Campaigns", "Campañas")}>
            <div className="card-head">
              <h2>{tr(`By ${FIELDS[by]().toLowerCase()}`, `Por ${FIELDS[by]().toLowerCase()}`)}</h2>
              {data.otherRows > 0 && (
                <span className="sub">
                  {tr(`${int(data.otherRows)} more values not shown`, `${int(data.otherRows)} valores más sin mostrar`)}
                </span>
              )}
              <span className="spacer" />
              {data.total > 0 && (
                <CsvButton
                  report={`attribution-${data.by}`}
                  title={tr("Campaigns", "Campañas")}
                  columns={columns}
                  rows={lines}
                  range={lastDays(days)}
                  disabled={loading || !!error}
                />
              )}
            </div>
            {data.total === 0 ? (
              <div className="empty">
                {tr(
                  "No sessions in this period. Call trackCampaign when the app opens from a link with utm parameters.",
                  "Sin sesiones en este periodo. Llama a trackCampaign cuando la app se abra desde un enlace con parámetros utm.",
                )}
              </div>
            ) : (
              <DataTable rows={lines} columns={columns} />
            )}
          </section>

          <CampaignConversion appId={app.id} days={days} model={model} goal={goal} windowDays={windowDays} />

          <section className="card">
            <div className="card-head">
              <h2>{tr("How attribution works", "Cómo funciona la atribución")}</h2>
            </div>
            <MetricList
              items={[
                {
                  label: tr("First user touch", "Primer contacto del usuario"),
                  value: "",
                  hint: tr(
                    "Each user counts once, for the campaign of their first session. Users whose first session falls in the period are counted; a later campaign does not change it.",
                    "Cada usuario cuenta una vez, para la campaña de su primera sesión. Se cuentan los usuarios cuya primera sesión cae en el periodo; una campaña posterior no la cambia.",
                  ),
                },
                {
                  label: tr("Session", "Sesión"),
                  value: "",
                  hint: tr(
                    "Each session started in the period counts for the first campaign reported in it.",
                    "Cada sesión iniciada en el periodo cuenta para la primera campaña registrada en ella.",
                  ),
                },
                {
                  label: tr("Conversion", "Conversión"),
                  value: "",
                  hint: tr(
                    "The conversion event counts from the campaign on, never before it: until the end of the session in the session model, or within the window (30 days for first users by default). Both tables use the same window.",
                    "El evento de conversión cuenta desde la campaña, nunca antes: hasta el final de la sesión en el modelo de sesión, o dentro de la ventana (30 días por defecto para el primer contacto). Las dos tablas usan la misma ventana.",
                  ),
                },
                {
                  label: tr("Unknown values", "Valores desconocidos"),
                  value: "",
                  hint: tr(
                    "Campaigns without the grouped field are kept as unknown instead of being dropped, and every source is shown exactly as sent.",
                    "Las campañas sin el campo agrupado se conservan como desconocidas en lugar de descartarse, y cada fuente se muestra tal como llegó.",
                  ),
                },
                {
                  label: tr("Privacy", "Privacidad"),
                  value: "",
                  hint: tr(
                    "Only source, medium, campaign, term and content are stored. URLs, referrers and click IDs are never kept. Consent, erasure and retention apply as for other analytics.",
                    "Solo se guardan fuente, medio, campaña, término y contenido. Nunca se guardan URL, referentes ni identificadores de clic. El consentimiento, el borrado y la retención se aplican como al resto de la analítica.",
                  ),
                },
              ]}
            />
          </section>
        </>
      )}
    </div>
  );
};
