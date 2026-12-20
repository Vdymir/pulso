import { DataTable } from "../charts.tsx";
import { int, money, pct } from "../format.ts";
import { useApi, useStored } from "../hooks.ts";
import { decimal, tr } from "../locale.ts";
import type { AttributionModel } from "./Attribution.tsx";

export interface Interval {
  rate: number;
  low: number;
  high: number;
}

export interface ConversionLine {
  users: number;
  sessions: number | null;
  converters: number | null;
  conversion: Interval | null;
  convertedSessions: number | null;
  sessionConversion: Interval | null;
  revenue: number | null;
  payingUsers: number | null;
  revenuePerUser: number | null;
  smallSample: boolean;
}

export interface ConversionReport {
  model: AttributionModel;
  goal: string | null;
  windowDays: number | null;
  minUsers: number;
  revenueTracked: boolean;
  total: number;
  attributed: number;
  converted: number | null;
  conversion: Interval | null;
  rows: (ConversionLine & { source: string | null; medium: string | null; campaign: string | null })[];
  otherRows: number;
  unattributed: ConversionLine;
}

/** Window choices per model. An empty value is the server default: same session, or 30 days for first users. */
const WINDOWS: Record<AttributionModel, string[]> = { first_user: ["1", "7", "", "90"], session: ["", "1", "7", "30"] };
const windowLabel = (model: AttributionModel, value: string) =>
  value === ""
    ? model === "session"
      ? tr("Same session", "Misma sesión")
      : tr("30 days", "30 días")
    : tr(`${value} ${value === "1" ? "day" : "days"}`, `${value} ${value === "1" ? "día" : "días"}`);

type Line = ConversionLine & { key: string; label: string; muted: boolean };

/** Difference to the rate of all entries, in percentage points. */
const points = (rate: number, overall: number) => {
  const diff = (rate - overall) * 100;
  return `${diff > 0 ? "+" : ""}${decimal(diff, 1)} ${tr("pp", "pp")}`;
};

export const CampaignConversion = ({
  appId,
  days,
  model,
  goal,
}: {
  appId: string;
  days: number;
  model: AttributionModel;
  goal: string;
}) => {
  const [stored, setWindowDays] = useStored("pulso:attribution:window", "");
  const windowDays = WINDOWS[model].includes(stored) ? stored : "";
  const params = new URLSearchParams({ days: String(days), model });
  if (goal) params.set("goal", goal);
  if (windowDays) params.set("windowDays", windowDays);
  const { data, error } = useApi<ConversionReport>(`/api/apps/${appId}/attribution/conversion?${params}`);

  const session = model === "session";
  // The session model compares sessions; the first-user model compares users.
  const rateOf = (l: ConversionLine) => (session ? l.sessionConversion : l.conversion);
  const lines: Line[] = data
    ? [
        ...data.rows.map((r) => ({
          ...r,
          key: JSON.stringify([r.source, r.medium, r.campaign]),
          label: [r.source, r.medium, r.campaign].map((v) => v ?? "—").join(" / "),
          muted: false,
        })),
        {
          ...data.unattributed,
          key: "\0unattributed",
          label: tr("Direct or unattributed", "Directo o sin atribuir"),
          muted: true,
        },
      ]
    : [];
  const overall = data?.conversion?.rate ?? null;
  const columns = [
    {
      key: "campaign",
      label: tr("Source / medium / campaign", "Fuente / medio / campaña"),
      render: (r: Line) => (r.muted ? <span className="muted">{r.label}</span> : <strong>{r.label}</strong>),
    },
    {
      key: "users",
      label: tr("Users", "Usuarios"),
      num: true,
      render: (r: Line) => (
        <>
          {int(r.users)}
          {r.smallSample && r.users > 0 && (
            <>
              {" "}
              <span
                className="badge warn"
                title={tr(
                  `Fewer than ${data?.minUsers ?? 30} users: the interval is wide`,
                  `Menos de ${data?.minUsers ?? 30} usuarios: el intervalo es amplio`,
                )}
              >
                {tr("small sample", "muestra pequeña")}
              </span>
            </>
          )}
        </>
      ),
    },
    ...(session ? [{ key: "sessions", label: tr("Sessions", "Sesiones"), num: true, render: (r: Line) => int(r.sessions) }] : []),
    ...(data?.goal
      ? [
          {
            key: "converted",
            label: session
              ? tr("Converted sessions", "Sesiones con conversión")
              : tr("Converted users", "Usuarios con conversión"),
            num: true,
            render: (r: Line) => `${int(session ? r.convertedSessions : r.converters)} / ${int(session ? r.sessions : r.users)}`,
          },
          {
            key: "rate",
            label: tr("Conversion (95% CI)", "Conversión (IC 95 %)"),
            num: true,
            render: (r: Line) => {
              const rate = rateOf(r);
              return rate ? (
                <>
                  {pct(rate.rate)} <span className="muted">{`${pct(rate.low)}–${pct(rate.high)}`}</span>
                </>
              ) : (
                "—"
              );
            },
          },
          {
            key: "diff",
            label: tr("vs. all", "frente al total"),
            num: true,
            render: (r: Line) => {
              const rate = rateOf(r);
              return rate && overall !== null ? points(rate.rate, overall) : "—";
            },
          },
        ]
      : []),
    { key: "revenue", label: tr("Net revenue", "Ingresos netos"), num: true, render: (r: Line) => money(r.revenue) },
    { key: "paying", label: tr("Paying users", "Usuarios de pago"), num: true, render: (r: Line) => int(r.payingUsers) },
    {
      key: "perUser",
      label: tr("Revenue per user", "Ingresos por usuario"),
      num: true,
      render: (r: Line) => money(r.revenuePerUser),
    },
  ];

  return (
    <section className="card" aria-label={tr("Conversion and revenue by campaign", "Conversión e ingresos por campaña")}>
      <div className="card-head">
        <h2>{tr("Conversion and revenue by campaign", "Conversión e ingresos por campaña")}</h2>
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
        {data?.otherRows ? (
          <span className="sub">
            {tr(`${int(data.otherRows)} more campaigns not shown`, `${int(data.otherRows)} campañas más sin mostrar`)}
          </span>
        ) : null}
      </div>
      {error && <div className="error-box">{error}</div>}
      {data &&
        (data.total === 0 ? (
          <div className="empty">{tr("No sessions in this period.", "Sin sesiones en este periodo.")}</div>
        ) : (
          <>
            <DataTable rows={lines} columns={columns} />
            <p className="sub">
              {[
                data.goal
                  ? tr(
                      `${int(data.converted)} of ${int(data.total)} ${session ? "sessions" : "new users"} reached ${data.goal} (${pct(overall)}).`,
                      `${int(data.converted)} de ${int(data.total)} ${session ? "sesiones" : "usuarios nuevos"} llegaron a ${data.goal} (${pct(overall)}).`,
                    )
                  : tr(
                      "Pick a conversion event above to see conversion rates.",
                      "Elige un evento de conversión arriba para ver las tasas de conversión.",
                    ),
                data.revenueTracked
                  ? tr(
                      "Revenue is production RevenueCat revenue net of refunds, inside the same window.",
                      "Los ingresos son los de producción de RevenueCat, netos de reembolsos, dentro de la misma ventana.",
                    )
                  : tr(
                      "No production revenue from RevenueCat yet, so revenue is not shown.",
                      "Aún no hay ingresos de producción de RevenueCat, así que no se muestran ingresos.",
                    ),
                tr(
                  "Rows describe what happened after each campaign; they do not show that a campaign caused it.",
                  "Las filas describen lo que pasó después de cada campaña; no muestran que la campaña lo causara.",
                ),
              ].join(" ")}
            </p>
          </>
        ))}
    </section>
  );
};
