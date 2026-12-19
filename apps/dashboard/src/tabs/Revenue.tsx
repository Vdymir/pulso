import { useState } from "react";
import { type TabProps, UserLink } from "../AppView.tsx";
import type { Revenue } from "../api.ts";
import { BarList, ChartCard, ColumnChart, DataTable, Tile } from "../charts.tsx";
import { date, int, money, moneyCompact, pct } from "../format.ts";
import { useApi } from "../hooks.ts";

const TYPE: Record<string, string> = {
  INITIAL_PURCHASE: "Compra inicial",
  RENEWAL: "Renovación",
  CANCELLATION: "Cancelación",
  UNCANCELLATION: "Reactivación",
  NON_RENEWING_PURCHASE: "Compra única",
  EXPIRATION: "Expiración",
  BILLING_ISSUE: "Problema de cobro",
  PRODUCT_CHANGE: "Cambio de producto",
  SUBSCRIPTION_PAUSED: "Pausa",
  SUBSCRIPTION_EXTENDED: "Extensión",
  TRANSFER: "Transferencia",
  REFUND_REVERSED: "Reembolso revertido",
};

export const RevenueTab = ({ app, days }: TabProps) => {
  const [sandbox, setSandbox] = useState(false);
  const { data, error, loading } = useApi<Revenue>(`/api/apps/${app.id}/revenue?days=${days}${sandbox ? "&sandbox=1" : ""}`);
  if (error) return <div className="error-box">{error}</div>;
  if (!data) return <div className="empty">Cargando…</div>;
  const k = data.kpis;
  const sandboxToggle = (
    <label className="row small">
      <input type="checkbox" checked={sandbox} onChange={(e) => setSandbox(e.target.checked)} /> Incluir sandbox
    </label>
  );
  if (data.recent.length === 0)
    return (
      <div className="card stack">
        <div className="row">
          <h2>Ingresos (RevenueCat)</h2>
          <span className="spacer" />
          {sandboxToggle}
        </div>
        <p className="muted" style={{ margin: 0 }}>
          Aún no han llegado eventos de RevenueCat para esta app. Conecta el webhook en RevenueCat (Project settings → Integrations → Webhooks) con la URL y el
          Authorization header de <a href={`#/apps/${app.id}/ajustes`}>Ajustes</a>, y usa el mismo id de usuario en <code>Purchases.logIn(userId)</code> y{" "}
          <code>pulso.identify(userId)</code> para cruzar ingresos con uso.
        </p>
      </div>
    );
  const byKey = (rows: { key: string; revenue: number | null }[]) => (
    <BarList rows={rows} label={(r) => r.key} value={(r) => r.revenue ?? 0} format={money} />
  );
  return (
    <div className={`stack${loading ? " loading" : ""}`}>
      <div className="row">
        <span className="muted small">Datos de los webhooks de RevenueCat · precios en USD</span>
        <span className="spacer" />
        {sandboxToggle}
      </div>
      <div className="grid tiles">
        <Tile label="Ingresos netos" value={moneyCompact(k.netRevenue)} hint={`Brutos ${money(k.grossRevenue)} · reembolsos ${money(k.refunds)}`} />
        <Tile label="Proceeds (estimado)" value={moneyCompact(k.proceeds)} hint="tras comisión de la tienda e impuestos" />
        <Tile label="MRR" value={moneyCompact(k.mrr)} hint={`ARR ${moneyCompact(k.arr)}`} />
        <Tile label="Suscripciones activas" value={int(k.activeSubscriptions)} hint={`${int(k.activeTrials)} trials activos`} />
        <Tile label="MRR en riesgo" value={moneyCompact(k.atRiskMrr)} hint={`${int(k.billingIssues)} con problema de cobro · ${int(k.cancelledButActive)} canceladas aún activas`} />
        <Tile label="Nuevas de pago" value={int(k.newPaidSubscriptions)} hint={`${int(k.churned)} bajas (churn)`} />
        <Tile label="Trials" value={int(k.trialsStarted)} hint={`${int(k.trialConversions)} conversiones`} />
        <Tile label="ARPU / ARPPU" value={`${money(k.arpu)} / ${money(k.arppu)}`} hint={`${int(k.payingUsers)} pagadores`} />
        <Tile label="Conversión a pago" value={pct(k.payerConversion)} hint="pagadores / usuarios activos" />
        <Tile label="Pagadores con crashes" value={int(k.payersWithCrashes)} hint="suscriptores activos con una sesión fallida" />
      </div>
      <ChartCard
        title="Ingresos por día"
        subtitle="ventas brutas"
        table={{
          rows: data.daily,
          columns: [
            { key: "d", label: "Día", render: (r) => r.day },
            { key: "r", label: "Ventas", num: true, render: (r) => money(r.revenue) },
            { key: "f", label: "Reembolsos", num: true, render: (r) => money(r.refunds) },
          ],
        }}
      >
        <ColumnChart data={data.daily} valueKey="revenue" label="Ventas" format={money} />
      </ChartCard>
      <div className="grid cols-2">
        <ChartCard title="Por producto">
          <BarList
            rows={data.byProduct}
            label={(r) => r.product}
            value={(r) => r.revenue ?? 0}
            format={money}
            detail={(r) => `${money(r.revenue)} · ${int(r.transactions)} transacciones`}
          />
        </ChartCard>
        <ChartCard title="Por plataforma" subtitle="según el uso de cada pagador">
          {byKey(data.byPlatform)}
        </ChartCard>
        <ChartCard title="Por tienda">{byKey(data.byStore)}</ChartCard>
        <ChartCard title="Por país">{byKey(data.byCountry)}</ChartCard>
      </div>
      <section className="card">
        <div className="card-head">
          <h2>Transacciones recientes</h2>
        </div>
        <DataTable
          rows={data.recent}
          columns={[
            { key: "t", label: "Fecha", render: (r) => date(r.ts) },
            { key: "ty", label: "Tipo", render: (r) => `${TYPE[r.type] ?? r.type}${r.cancel_reason ? ` (${r.cancel_reason})` : ""}` },
            { key: "u", label: "Usuario", render: (r) => <UserLink appId={app.id} userKey={r.user_key ?? r.app_user_id} /> },
            { key: "p", label: "Producto", render: (r) => r.product_id ?? "—" },
            { key: "pt", label: "Periodo", render: (r) => r.period_type ?? "—" },
            { key: "s", label: "Tienda", render: (r) => `${r.store ?? "—"}${r.environment === "SANDBOX" ? " · sandbox" : ""}` },
            { key: "c", label: "País", render: (r) => r.country ?? "—" },
            { key: "pr", label: "Precio", num: true, render: (r) => money(r.price_usd) },
          ]}
        />
      </section>
    </div>
  );
};
