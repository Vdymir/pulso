import { DataTable } from "../charts.tsx";
import { CsvButton, ratioHeader, usdHeader } from "../CsvButton.tsx";
import { lastDays } from "../csv.ts";
import { int, money, pct } from "../format.ts";
import { useApi } from "../hooks.ts";
import { decimal, tr } from "../locale.ts";
import { Loading, Section } from "../section.tsx";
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
export const WINDOWS: Record<AttributionModel, string[]> = { first_user: ["1", "7", "", "90"], session: ["", "1", "7", "30"] };
export const windowLabel = (model: AttributionModel, value: string) =>
  value === ""
    ? model === "session"
      ? tr("the same session", "la misma sesión")
      : tr("30 days", "30 días")
    : tr(`${value} ${value === "1" ? "day" : "days"}`, `${value} ${value === "1" ? "día" : "días"}`);

type Line = ConversionLine & { key: string; label: string; muted: boolean };

/** Difference to the rate of all entries, in percentage points. */
const points = (rate: number, overall: number) => {
  const diff = (rate - overall) * 100;
  return `${diff > 0 ? "+" : ""}${decimal(diff, 1)} ${tr("pp", "p. p.")}`;
};

export const CampaignConversion = ({
  appId,
  days,
  model,
  goal,
  windowDays,
}: {
  appId: string;
  days: number;
  model: AttributionModel;
  goal: string;
  /** The window shared with the attribution table, chosen above both; empty for the model's default. */
  windowDays: string;
}) => {
  const params = new URLSearchParams({ days: String(days), model });
  if (goal) params.set("goal", goal);
  if (windowDays) params.set("windowDays", windowDays);
  const { data, error, loading, reload } = useApi<ConversionReport>(`/api/apps/${appId}/attribution/conversion?${params}`);

  const session = (data?.model ?? model) === "session";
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
      value: (r: Line) => r.label,
    },
    {
      key: "users",
      label: tr("Users", "Usuarios"),
      num: true,
      value: (r: Line) => r.users,
      extra: [{ label: tr("Small sample", "Muestra pequeña"), value: (r: Line) => r.smallSample }],
      render: (r: Line) => (
        <>
          {int(r.users)}
          {r.smallSample && r.users > 0 && (
            <>
              {" "}
              <span
                className="tag"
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
    ...(session
      ? [
          {
            key: "sessions",
            label: tr("Sessions", "Sesiones"),
            num: true,
            render: (r: Line) => int(r.sessions),
            value: (r: Line) => r.sessions,
          },
        ]
      : []),
    ...(data?.goal
      ? [
          {
            key: "converted",
            label: session
              ? tr("Converted sessions", "Sesiones con conversión")
              : tr("Converted users", "Usuarios con conversión"),
            num: true,
            render: (r: Line) => `${int(session ? r.convertedSessions : r.converters)} / ${int(session ? r.sessions : r.users)}`,
            // The total it is out of is the users or sessions column.
            value: (r: Line) => (session ? r.convertedSessions : r.converters),
            csvLabel: session
              ? tr("Converted sessions", "Sesiones con conversión")
              : tr("Converted users", "Usuarios con conversión"),
          },
          {
            key: "rate",
            label: tr("Conversion (95% CI)", "Conversión (IC 95 %)"),
            num: true,
            csvLabel: ratioHeader(tr("Conversion", "Conversión")),
            value: (r: Line) => rateOf(r)?.rate,
            extra: [
              {
                label: ratioHeader(tr("Conversion CI 95% low", "Conversión IC 95 % inferior")),
                value: (r: Line) => rateOf(r)?.low,
              },
              {
                label: ratioHeader(tr("Conversion CI 95% high", "Conversión IC 95 % superior")),
                value: (r: Line) => rateOf(r)?.high,
              },
            ],
            render: (r: Line) => {
              const rate = rateOf(r);
              return rate ? (
                <>
                  {pct(rate.rate)} <span className="muted small">{`${pct(rate.low)}–${pct(rate.high)}`}</span>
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
            csvLabel: ratioHeader(tr("Difference vs. all", "Diferencia frente al total")),
            value: (r: Line) => {
              const rate = rateOf(r);
              return rate && overall !== null ? rate.rate - overall : null;
            },
            render: (r: Line) => {
              const rate = rateOf(r);
              return rate && overall !== null ? points(rate.rate, overall) : "—";
            },
          },
        ]
      : []),
    {
      key: "revenue",
      label: tr("Net revenue", "Ingresos netos"),
      num: true,
      render: (r: Line) => money(r.revenue),
      csvLabel: usdHeader(tr("Net revenue", "Ingresos netos")),
      value: (r: Line) => r.revenue,
    },
    {
      key: "paying",
      label: tr("Paying users", "Usuarios de pago"),
      num: true,
      render: (r: Line) => int(r.payingUsers),
      value: (r: Line) => r.payingUsers,
    },
    {
      key: "perUser",
      label: tr("Revenue per user", "Ingresos por usuario"),
      num: true,
      render: (r: Line) => money(r.revenuePerUser),
      csvLabel: usdHeader(tr("Revenue per user", "Ingresos por usuario")),
      value: (r: Line) => r.revenuePerUser,
    },
  ];

  const title = tr("Conversion and revenue by campaign", "Conversión e ingresos por campaña");
  return (
    <Section
      label={title}
      title={title}
      note={
        data &&
        data.otherRows > 0 &&
        tr(`${int(data.otherRows)} more campaigns not shown`, `${int(data.otherRows)} campañas más sin mostrar`)
      }
      tools={
        data &&
        data.total > 0 && (
          <CsvButton
            report="campaign-conversion"
            title={title}
            columns={columns}
            rows={lines}
            range={lastDays(days)}
            disabled={loading || !!error}
          />
        )
      }
    >
      {error && (
        <div className="error-box" role="alert">
          {error}{" "}
          <button type="button" onClick={reload}>
            {tr("Retry", "Reintentar")}
          </button>
        </div>
      )}
      {!data && !error && <Loading rows={5} />}
      {data &&
        (data.total === 0 ? (
          <p className="empty">{tr("No sessions in this period.", "Sin sesiones en este periodo.")}</p>
        ) : (
          <>
            <DataTable rows={lines} columns={columns} limit={10} />
            <p className="sub attribution-note">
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
    </Section>
  );
};
