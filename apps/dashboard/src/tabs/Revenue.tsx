import "./metrics.css";
import { Coverage, CoverageLine, Definitions } from "../definitions.tsx";
import { tr } from "../locale.ts";
import { useState } from "react";
import { type TabProps, UserLink } from "../AppView.tsx";
import type { Revenue } from "../api.ts";
import { BarList, ChartCard, ColumnChart, DataTable, Tile } from "../charts.tsx";
import { CsvButton, usdHeader } from "../CsvButton.tsx";
import { spanOf } from "../csv.ts";
import { date, int, money, moneyCompact, pct } from "../format.ts";
import { useApi } from "../hooks.ts";
import { MetricList } from "./MetricList.tsx";
import { RevenueLtv } from "./RevenueLtv.tsx";

const TYPE: Record<string, string> = {
  INITIAL_PURCHASE: tr("Initial purchase", "Compra inicial"),
  RENEWAL: tr("Renewal", "Renovación"),
  CANCELLATION: tr("Cancellation", "Cancelación"),
  UNCANCELLATION: tr("Reactivation", "Reactivación"),
  NON_RENEWING_PURCHASE: tr("One-time purchase", "Compra única"),
  EXPIRATION: tr("Expiration", "Expiración"),
  BILLING_ISSUE: tr("Billing issue", "Problema de cobro"),
  PRODUCT_CHANGE: tr("Product change", "Cambio de producto"),
  SUBSCRIPTION_PAUSED: tr("Pause", "Pausa"),
  SUBSCRIPTION_EXTENDED: tr("Extension", "Extensión"),
  TRANSFER: tr("Transfer", "Transferencia"),
  REFUND_REVERSED: tr("Refund reversed", "Reembolso revertido"),
};

export const RevenueTab = ({ app, days }: TabProps) => {
  const [sandbox, setSandbox] = useState(false);
  const { data, error, loading } = useApi<Revenue>(`/api/apps/${app.id}/revenue?days=${days}${sandbox ? "&sandbox=1" : ""}`);
  if (error) return <div className="error-box">{error}</div>;
  if (!data) return <div className="empty">{tr("Loading…", "Cargando…")}</div>;
  const k = data.kpis;
  const sandboxToggle = (
    <label className="row small">
      <input type="checkbox" checked={sandbox} onChange={(e) => setSandbox(e.target.checked)} />{" "}
      {tr("Include sandbox", "Incluir sandbox")}
    </label>
  );
  if (data.recent.length === 0)
    return (
      <div className="card stack">
        <div className="row">
          <h2>{tr("Revenue (RevenueCat)", "Ingresos (RevenueCat)")}</h2>
          <span className="spacer" />
          {sandboxToggle}
        </div>
        <p className="muted" style={{ margin: 0 }}>
          {tr(
            "This app has no RevenueCat events yet. Set up a webhook in RevenueCat (Project settings → Integrations → Webhooks) using the URL and authorization header from",
            "Aún no han llegado eventos de RevenueCat para esta app. Conecta el webhook en RevenueCat (Project settings → Integrations → Webhooks) con la URL y el Authorization header de",
          )}{" "}
          <a href={`#/apps/${app.id}/settings`}>{tr("Settings", "Ajustes")}</a>
          {tr(", then use the same user ID in", ", y usa el mismo id de usuario en")} <code>Purchases.logIn(userId)</code>{" "}
          {tr("and", "y")} <code>pulso.identify(userId)</code> {tr("to link revenue to usage.", "para cruzar ingresos con uso.")}
        </p>
      </div>
    );
  const range = spanOf(data.daily);
  /** The download of one "revenue by …" list, with its rows exactly as the server ranked them. */
  const download = <T extends { revenue: number | null }>(
    report: string,
    title: string,
    label: string,
    rows: T[],
    name: (row: T) => string,
    transactions?: (row: T) => number,
  ) => (
    <CsvButton
      report={report}
      title={title}
      rows={rows}
      range={range}
      disabled={loading}
      columns={[
        { key: "k", label, render: name, value: name },
        {
          key: "r",
          label: usdHeader(tr("Revenue", "Ingresos")),
          render: (r) => money(r.revenue),
          value: (r) => r.revenue,
          extra: transactions ? [{ label: tr("Transactions", "Transacciones"), value: transactions }] : [],
        },
      ]}
    />
  );
  const byKey = (rows: { key: string; revenue: number | null }[]) => (
    <BarList rows={rows} label={(r) => r.key} value={(r) => r.revenue ?? 0} format={money} />
  );
  return (
    <div className={`stack metrics${loading ? " loading" : ""}`}>
      <div className="row">
        <span className="muted small">{tr("RevenueCat · Prices in USD", "RevenueCat · Precios en USD")}</span>
        <span className="spacer" />
        {sandboxToggle}
      </div>
      <section className="metrics-kpis" aria-label={tr("Summary", "Resumen")}>
        <Tile
          label={tr("Net revenue", "Ingresos netos")}
          value={moneyCompact(k.netRevenue)}
          hint={`${tr("Gross ", "Brutos ")}${money(k.grossRevenue)}${tr(" · refunds ", " · reembolsos ")}${money(k.refunds)}`}
        />
        <Tile
          label={tr("Recurring revenue (MRR)", "Ingreso recurrente (MRR)")}
          value={moneyCompact(k.mrr)}
          hint={`ARR ${moneyCompact(k.arr)}`}
        />
        <Tile
          label={tr("Active subscriptions", "Suscripciones activas")}
          value={int(k.activeSubscriptions)}
          hint={`${int(k.activeTrials)}${tr(" active trials", " pruebas gratuitas activas")}`}
        />
        <Tile
          label={tr("MRR at risk", "MRR en riesgo")}
          value={moneyCompact(k.atRiskMrr)}
          hint={`${int(k.billingIssues)}${tr(" with billing issues · ", " con problema de cobro · ")}${int(k.cancelledButActive)}${tr(" canceled but still active", " canceladas aún activas")}`}
        />
      </section>
      <div className="metrics-lead">
        <ChartCard
          title={tr("Daily revenue", "Ingresos por día")}
          subtitle={tr("gross sales", "ventas brutas")}
          csv={{ report: "daily-revenue", range, disabled: loading }}
          table={{
            rows: data.daily,
            columns: [
              { key: "d", label: tr("Day", "Día"), render: (r) => r.day, value: (r) => r.day },
              {
                key: "r",
                label: tr("Sales", "Ventas"),
                num: true,
                render: (r) => money(r.revenue),
                csvLabel: usdHeader(tr("Sales", "Ventas")),
                value: (r) => r.revenue,
              },
              {
                key: "f",
                label: tr("Refunds", "Reembolsos"),
                num: true,
                render: (r) => money(r.refunds),
                csvLabel: usdHeader(tr("Refunds", "Reembolsos")),
                value: (r) => r.refunds,
              },
            ],
          }}
        >
          <ColumnChart data={data.daily} valueKey="revenue" label={tr("Sales", "Ventas")} format={money} height={372} />
        </ChartCard>
        <section className="card">
          <div className="card-head">
            <h2>{tr("More indicators", "Más indicadores")}</h2>
          </div>
          <MetricList
            items={[
              {
                label: tr("Estimated proceeds", "Ganancia estimada"),
                value: moneyCompact(k.proceeds),
                hint: tr("After store fees and taxes", "Tras comisión de la tienda e impuestos"),
              },
              {
                label: tr("New paid subscriptions", "Nuevas suscripciones de pago"),
                value: int(k.newPaidSubscriptions),
                hint: `${int(k.churned)}${tr(" churned", " bajas")}`,
              },
              {
                label: tr("Trials started", "Pruebas gratuitas iniciadas"),
                value: int(k.trialsStarted),
                hint: `${int(k.trialConversions)}${tr(" converted to paid", " pasaron a pago")}`,
              },
              {
                label: tr("Paid conversion", "Conversión a pago"),
                value: pct(k.payerConversion),
                hint: tr("Paying users / active users", "Pagadores / usuarios activos"),
              },
              {
                label: tr("Revenue per active user (ARPU)", "Ingreso por usuario activo (ARPU)"),
                value: money(k.arpu),
                hint: tr("Net revenue / active users", "Ingresos netos / usuarios activos"),
              },
              {
                label: tr("Revenue per paying user (ARPPU)", "Ingreso por pagador (ARPPU)"),
                value: money(k.arppu),
                hint: `${tr("Net revenue / ", "Ingresos netos / ")}${int(k.payingUsers)}${tr(" paying users", " pagadores")}`,
              },
              {
                label: tr("Paying users with crashes", "Pagadores con fallos"),
                value: int(k.payersWithCrashes),
                hint: tr("Active subscribers who experienced a crash", "Suscriptores activos con una sesión fallida"),
              },
            ]}
          />
        </section>
      </div>
      <div className="grid cols-2">
        <ChartCard
          title={tr("By product", "Por producto")}
          actions={download(
            "revenue-by-product",
            tr("By product", "Por producto"),
            tr("Product", "Producto"),
            data.byProduct,
            (r) => r.product,
            (r) => r.transactions,
          )}
        >
          <BarList
            rows={data.byProduct}
            label={(r) => r.product}
            value={(r) => r.revenue ?? 0}
            format={money}
            detail={(r) => `${money(r.revenue)} · ${int(r.transactions)}${tr(" transactions", " transacciones")}`}
          />
        </ChartCard>
        <ChartCard
          title={tr("By platform", "Por plataforma")}
          subtitle={tr("based on each payer’s usage", "según el uso de cada pagador")}
          actions={download(
            "revenue-by-platform",
            tr("By platform", "Por plataforma"),
            tr("Platform", "Plataforma"),
            data.byPlatform,
            (r) => r.key,
          )}
        >
          {byKey(data.byPlatform)}
        </ChartCard>
        <ChartCard
          title={tr("By store", "Por tienda")}
          actions={download("revenue-by-store", tr("By store", "Por tienda"), tr("Store", "Tienda"), data.byStore, (r) => r.key)}
        >
          {byKey(data.byStore)}
        </ChartCard>
        <ChartCard
          title={tr("By country", "Por país")}
          actions={download(
            "revenue-by-country",
            tr("By country", "Por país"),
            tr("Country", "País"),
            data.byCountry,
            (r) => r.key,
          )}
        >
          {byKey(data.byCountry)}
        </ChartCard>
      </div>
      <RevenueLtv appId={app.id} />
      <section className="card">
        <div className="card-head">
          <h2>{tr("Recent transactions", "Transacciones recientes")}</h2>
        </div>
        <DataTable
          rows={data.recent}
          columns={[
            { key: "t", label: tr("Date", "Fecha"), render: (r) => date(r.ts) },
            {
              key: "ty",
              label: tr("Type", "Tipo"),
              render: (r) => `${TYPE[r.type] ?? r.type}${r.cancel_reason ? ` (${r.cancel_reason})` : ""}`,
            },
            {
              key: "u",
              label: tr("User", "Usuario"),
              render: (r) => <UserLink appId={app.id} userKey={r.user_key ?? r.app_user_id} />,
            },
            { key: "p", label: tr("Product", "Producto"), render: (r) => r.product_id ?? "—" },
            { key: "pt", label: tr("Period", "Periodo"), render: (r) => r.period_type ?? "—" },
            {
              key: "s",
              label: tr("Store", "Tienda"),
              render: (r) => `${r.store ?? "—"}${r.environment === "SANDBOX" ? " · sandbox" : ""}`,
            },
            { key: "c", label: tr("Country", "País"), render: (r) => r.country ?? "—" },
            { key: "pr", label: tr("Price", "Precio"), num: true, render: (r) => money(r.price_usd) },
          ]}
        />
      </section>
      <Definitions metrics={["netRevenue", "mrr", "activeSubscriptions", "arpu", "payerConversion", "ltv", "ltvMaturity"]}>
        {data.coverage && (
          <Coverage>
            <CoverageLine
              label={tr("Purchases matched to app usage", "Compras asociadas al uso de la app")}
              part={data.coverage.linkedRevenueEvents}
              total={data.coverage.revenueEvents}
            />
          </Coverage>
        )}
      </Definitions>
    </div>
  );
};
