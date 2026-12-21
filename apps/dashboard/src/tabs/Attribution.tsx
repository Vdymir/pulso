import "../styles/explore.css";
import { useId } from "react";
import type { TabProps } from "../AppView.tsx";
import { DataTable } from "../charts.tsx";
import { CsvButton, ratioHeader } from "../CsvButton.tsx";
import { lastDays } from "../csv.ts";
import { int, pct } from "../format.ts";
import { useApi, useStored } from "../hooks.ts";
import { locale, tr } from "../locale.ts";
import { Loading, Readings, Section } from "../section.tsx";
import { CampaignConversion, WINDOWS, windowLabel } from "./CampaignConversion.tsx";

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

/** The rules behind the two tables, for whoever wants to read them. */
const HowItWorks = () => (
  <details className="card definitions">
    <summary>{tr("How attribution works", "Cómo funciona la atribución")}</summary>
    <dl>
      <dt>{tr("New users", "Usuarios nuevos")}</dt>
      <dd>
        {tr(
          "Each user counts once, for the campaign of their first session. Users whose first session falls in the period are counted; a later campaign does not change it.",
          "Cada usuario cuenta una vez, para la campaña de su primera sesión. Se cuentan los usuarios cuya primera sesión cae en el periodo; una campaña posterior no la cambia.",
        )}
      </dd>
      <dt>{tr("Sessions", "Sesiones")}</dt>
      <dd>
        {tr(
          "Each session started in the period counts for the first campaign reported in it.",
          "Cada sesión iniciada en el periodo cuenta para la primera campaña registrada en ella.",
        )}
      </dd>
      <dt>{tr("Conversion", "Conversión")}</dt>
      <dd>
        {tr(
          "The conversion event counts from the campaign on, never before it: until the end of the session when sessions are counted, or within the window (30 days for new users by default). Both tables use the same window.",
          "El evento de conversión cuenta desde la campaña, nunca antes: hasta el final de la sesión cuando se cuentan sesiones, o dentro de la ventana (30 días por defecto para los usuarios nuevos). Las dos tablas usan la misma ventana.",
        )}
      </dd>
      <dt>{tr("Unknown values", "Valores desconocidos")}</dt>
      <dd>
        {tr(
          "Campaigns without the grouped field are kept as unknown instead of being dropped, and every source is shown exactly as sent.",
          "Las campañas sin el campo agrupado se conservan como desconocidas en lugar de descartarse, y cada fuente se muestra tal como llegó.",
        )}
      </dd>
      <dt>{tr("Privacy", "Privacidad")}</dt>
      <dd>
        {tr(
          "Only source, medium, campaign, term and content are stored. URLs, referrers and click IDs are never kept. Consent, erasure and retention apply as for other analytics.",
          "Solo se guardan fuente, medio, campaña, término y contenido. Nunca se guardan URL, referentes ni identificadores de clic. El consentimiento, el borrado y la retención se aplican como al resto de la analítica.",
        )}
      </dd>
    </dl>
  </details>
);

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
  const { data, error, loading, reload } = useApi<AttributionReport>(`/api/apps/${app.id}/attribution?${params}`);
  const goalList = useId();
  const events = useApi<{ track: { name: string }[] }>(`/api/apps/${app.id}/events?days=90`);
  const goals = (events.data?.track ?? []).map((e) => e.name).filter((name) => name !== "campaign_open");

  // Until a new choice arrives, the figures and their labels stay those of the report on screen.
  const shown = data?.model ?? model;
  const unit = shown === "first_user" ? tr("new users", "usuarios nuevos") : tr("sessions", "sesiones");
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
      label: FIELDS[data?.by ?? by](),
      render: (r: Line) => (r.muted || r.value === null ? <span className="muted">{r.label}</span> : <strong>{r.label}</strong>),
      value: (r: Line) => r.label,
    },
    {
      key: "n",
      label: shown === "first_user" ? tr("New users", "Usuarios nuevos") : tr("Sessions", "Sesiones"),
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

  const modelSelect = (
    <select value={model} aria-label={tr("Model", "Modelo")} onChange={(e) => setModel(e.target.value as AttributionModel)}>
      <option value="first_user">{tr("new users, by their first campaign", "usuarios nuevos, por su primera campaña")}</option>
      <option value="session">{tr("sessions, by the campaign in them", "sesiones, por la campaña que contienen")}</option>
    </select>
  );
  const fieldSelect = (
    <select value={by} aria-label={tr("Group by", "Agrupar por")} onChange={(e) => setBy(e.target.value as CampaignField)}>
      {(Object.keys(FIELDS) as CampaignField[]).map((f) => (
        <option key={f} value={f}>
          {FIELDS[f]().toLowerCase()}
        </option>
      ))}
    </select>
  );
  const goalInput = (
    <>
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
    </>
  );
  const windowSelect = (
    <select value={windowDays} aria-label={tr("Window", "Ventana")} onChange={(e) => setWindowDays(e.target.value)}>
      {WINDOWS[model].map((w) => (
        <option key={w} value={w}>
          {windowLabel(model, w)}
        </option>
      ))}
    </select>
  );
  const apply = (
    <button type="submit" className="primary">
      {tr("Apply", "Aplicar")}
    </button>
  );

  return (
    <div className={`stack${loading && data ? " loading" : ""}`}>
      <Section title={tr("Where people come from", "De dónde viene la gente")}>
        {error && (
          <div className="error-box" role="alert">
            {error}{" "}
            <button type="button" onClick={reload}>
              {tr("Retry", "Reintentar")}
            </button>
          </div>
        )}
        {!data && !error && <Loading rows={1} height={80} />}
        {data && (
          <Readings
            items={[
              {
                label: tr("From a campaign", "Desde una campaña"),
                value: pct(share(data.attributed)),
                note: `${int(data.attributed)} ${unit}`,
              },
              {
                label: tr("Direct or unattributed", "Directo o sin atribuir"),
                value: int(data.unattributed.count),
                note: tr("no campaign_open in the entry session", "sin campaign_open en la sesión de entrada"),
              },
              {
                label: shown === "first_user" ? tr("New users", "Usuarios nuevos") : tr("Sessions", "Sesiones"),
                value: int(data.total),
                note: tr("in total", "en total"),
              },
            ]}
          />
        )}
        <form
          className="attribution-options"
          aria-label={tr("Attribution options", "Opciones de atribución")}
          onSubmit={(e) => {
            e.preventDefault();
            const value = new FormData(e.currentTarget).get("goal");
            setGoal(typeof value === "string" ? value.trim() : "");
          }}
        >
          {locale === "es" ? (
            <>
              <div className="explore-sentence">
                <span>Cuenta</span> {modelSelect} <span>y agrupa por</span> {fieldSelect}
              </div>
              <div className="explore-sentence">
                <span>Es una conversión</span> {goalInput} <span>en</span> {windowSelect} {apply}
              </div>
            </>
          ) : (
            <>
              <div className="explore-sentence">
                <span>Count</span> {modelSelect} <span>and group them by</span> {fieldSelect}
              </div>
              <div className="explore-sentence">
                <span>A conversion is</span> {goalInput} <span>within</span> {windowSelect} {apply}
              </div>
            </>
          )}
        </form>
      </Section>

      {data && (
        <>
          <Section
            label={tr("Campaigns", "Campañas")}
            title={tr(`By ${FIELDS[data.by]().toLowerCase()}`, `Por ${FIELDS[data.by]().toLowerCase()}`)}
            note={
              data.otherRows > 0 &&
              tr(`${int(data.otherRows)} more values not shown`, `${int(data.otherRows)} valores más sin mostrar`)
            }
            tools={
              data.total > 0 && (
                <CsvButton
                  report={`attribution-${data.by}`}
                  title={tr("Campaigns", "Campañas")}
                  columns={columns}
                  rows={lines}
                  range={lastDays(days)}
                  disabled={loading || !!error}
                />
              )
            }
          >
            {data.total === 0 ? (
              <p className="empty">
                {tr(
                  "No sessions in this period. Call trackCampaign when the app opens from a link with utm parameters.",
                  "Sin sesiones en este periodo. Llama a trackCampaign cuando la app se abra desde un enlace con parámetros utm.",
                )}
              </p>
            ) : (
              <DataTable rows={lines} columns={columns} limit={10} />
            )}
          </Section>

          <CampaignConversion appId={app.id} days={days} model={model} goal={goal} windowDays={windowDays} />

          <HowItWorks />
        </>
      )}
    </div>
  );
};
