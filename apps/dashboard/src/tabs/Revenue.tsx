import "./metrics.css";
import "../styles/decide.css";
import { type ReactNode, useMemo, useState } from "react";
import type { AppInfo, Overview, Revenue } from "../api.ts";
import { type TabProps, UserLink } from "../AppView.tsx";
import { BarList, type Column, CopyField, DataTable } from "../charts.tsx";
import { CsvButton, CsvMenu, usdHeader } from "../CsvButton.tsx";
import { spanOf } from "../csv.ts";
import { Coverage, CoverageLine, Definitions } from "../definitions.tsx";
import { counted, date, int, money, moneyCompact, netOf, pct, platformName } from "../format.ts";
import { useApi, useExtra, useReleases } from "../hooks.ts";
import { locale, tr } from "../locale.ts";
import { daysToCompare, splitDaily } from "../period.ts";
import { Recorder } from "../recorder.tsx";
import { Change, Facts, Loading, Readings, Section, Tabs, useCompared } from "../section.tsx";
import { RevenueLtv } from "./RevenueLtv.tsx";

type Day = Revenue["daily"][number];
type Transaction = Revenue["recent"][number];
type Keyed = Revenue["byStore"][number];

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

const PERIOD: Record<string, string> = {
  NORMAL: tr("Paid", "De pago"),
  TRIAL: tr("Trial", "Prueba"),
  INTRO: tr("Introductory offer", "Oferta de bienvenida"),
  PROMOTIONAL: tr("Promotional", "Promocional"),
  PREPAID: tr("Prepaid", "Prepago"),
};
const STORE: Record<string, string> = {
  APP_STORE: "App Store",
  MAC_APP_STORE: "Mac App Store",
  PLAY_STORE: "Play Store",
  AMAZON: "Amazon Appstore",
  STRIPE: "Stripe",
  PADDLE: "Paddle",
  RC_BILLING: "RevenueCat Billing",
  PROMOTIONAL: tr("Promotional", "Promocional"),
};
/** RevenueCat may send a value newer than these lists: it is shown as it came. */
const named = (names: Record<string, string>, key: string) => (Object.hasOwn(names, key) ? (names[key] as string) : key);

const regions = new Intl.DisplayNames(locale, { type: "region" });
/** "Mexico" for "MX". Anything that is not a country code stays as it is. */
export const countryName = (code: string) => (/^[A-Z]{2}$/.test(code) ? (regions.of(code) ?? code) : code);

/** A refund arrives as a cancellation with a negative price. */
export const transactionType = ({ type, price_usd, cancel_reason }: Transaction) => {
  const name = type === "CANCELLATION" && (price_usd ?? 0) < 0 ? tr("Refund", "Reembolso") : named(TYPE, type);
  return `${name}${cancel_reason ? ` (${cancel_reason})` : ""}`;
};

const isRevenue = (x: unknown): x is Revenue => Array.isArray((x as Revenue | null)?.daily);
const isOverview = (x: unknown): x is Overview => Array.isArray((x as Overview | null)?.daily);
const total = (days: readonly Day[], value: (day: Day) => number) => days.reduce((sum, day) => sum + value(day), 0);
const salesOf = (d: Day) => d.revenue ?? 0;

// ───────── Not connected ─────────

const Connect = ({ app, toggle }: { app: AppInfo; toggle: ReactNode }) => {
  const { webhookUrl, authorizationHeader } = app.revenueCat;
  return (
    <Section
      title={tr("Connect RevenueCat", "Conecta RevenueCat")}
      note={tr("This app has no purchases yet", "Esta app aún no tiene compras")}
      tools={toggle}
    >
      <div className="stack connect">
        <ol>
          <li>
            {tr(
              "In RevenueCat, open Project settings → Integrations → Webhooks → Add new configuration.",
              "En RevenueCat, abre Project settings → Integrations → Webhooks → Add new configuration.",
            )}
          </li>
          <li>
            {tr(
              "Paste the URL and authorization header below. Choose production, sandbox or both.",
              "Pega la URL y el Authorization header de abajo. Elige producción, sandbox o ambos.",
            )}
          </li>
          <li>{tr("Click “Send test event” and check for a 200 response.", "Pulsa «Send test event»: debe responder 200.")}</li>
          <li>
            {tr("In your app, use the same user ID in", "En la app, usa el mismo ID de usuario en")}{" "}
            <code>Purchases.logIn(userId)</code> {tr("and", "y")} <code>pulso.identify(userId)</code>
            {tr(", so that revenue is linked to usage.", ", para relacionar los ingresos con el uso.")}
          </li>
        </ol>
        {webhookUrl && <CopyField label="Webhook URL" value={webhookUrl} />}
        {authorizationHeader ? (
          <CopyField label="Authorization header" value={authorizationHeader} />
        ) : (
          <p className="sub">
            {tr(
              "Only people who can manage apps see the authorization header. Ask an admin to set up the webhook.",
              "Solo quien puede gestionar apps ve el Authorization header. Pide a un administrador que configure el webhook.",
            )}
          </p>
        )}
        <p>
          <a href={`#/apps/${app.id}/settings`}>{tr("Open Settings", "Abrir Ajustes")}</a>{" "}
          {tr("to add an optional signing secret.", "para añadir una firma opcional.")}
        </p>
      </div>
    </Section>
  );
};

// ───────── Where it comes from ─────────

const Sources = ({ data, disabled }: { data: Revenue; disabled: boolean }) => {
  const [by, setBy] = useState("country");
  const range = spanOf(data.daily);
  /** The download of one list, with its rows exactly as the server ranked them. */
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
      disabled={disabled}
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
  const list = (rows: Keyed[], label: (key: string) => string) => (
    <BarList rows={rows} label={(r) => label(r.key)} value={(r) => r.revenue ?? 0} format={money} />
  );
  return (
    <Section
      title={tr("Where it comes from", "De dónde viene")}
      note={tr("Sales before refunds", "Ventas antes de reembolsos")}
      tools={
        <CsvMenu>
          {download(
            "revenue-by-product",
            tr("By product", "Por producto"),
            tr("Product", "Producto"),
            data.byProduct,
            (r) => r.product,
            (r) => r.transactions,
          )}
          {download(
            "revenue-by-platform",
            tr("By platform", "Por plataforma"),
            tr("Platform", "Plataforma"),
            data.byPlatform,
            (r) => r.key,
          )}
          {download("revenue-by-store", tr("By store", "Por tienda"), tr("Store", "Tienda"), data.byStore, (r) => r.key)}
          {download("revenue-by-country", tr("By country", "Por país"), tr("Country", "País"), data.byCountry, (r) => r.key)}
        </CsvMenu>
      }
    >
      <Tabs
        label={tr("Sales by", "Ventas por")}
        current={by}
        onSelect={setBy}
        items={[
          { id: "country", label: tr("Country", "País") },
          { id: "product", label: tr("Product", "Producto") },
          { id: "platform", label: tr("Platform", "Plataforma") },
          { id: "store", label: tr("Store", "Tienda") },
        ]}
      >
        {by === "country" && list(data.byCountry, countryName)}
        {by === "product" && (
          <BarList
            rows={data.byProduct}
            label={(r) => r.product}
            value={(r) => r.revenue ?? 0}
            format={money}
            detail={(r) => counted(r.transactions, tr("transaction", "transacción"), tr("transactions", "transacciones"))}
          />
        )}
        {by === "platform" && (
          <>
            {list(data.byPlatform, (key) => (key === "No usage data" ? tr(key, "Sin datos de uso") : platformName(key)))}
            <p className="sub">
              {tr("The platform each payer last used the app on.", "La última plataforma en la que cada pagador usó la app.")}
            </p>
          </>
        )}
        {by === "store" && list(data.byStore, (key) => named(STORE, key))}
      </Tabs>
    </Section>
  );
};

// ───────── Screen ─────────

const dayColumns: Column<Day>[] = [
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
];

export const RevenueTab = ({ app, days: asked }: TabProps) => {
  const [sandbox, setSandbox] = useState(false);
  const suffix = sandbox ? "&sandbox=1" : "";
  const { data, error, loading, reload } = useApi<Revenue>(`/api/apps/${app.id}/revenue?days=${asked}${suffix}`);
  // The days on screen, which lag behind the range while a new one loads. Everything extra follows them.
  const days = data?.recent.length ? data.daily.length : 0;
  const ready = days > 0 && !loading;
  const longer = useExtra(ready ? `/api/apps/${app.id}/revenue?days=${daysToCompare(days)}${suffix}` : null, isRevenue).data;
  // Whether the app was already in use then. Sales alone cannot tell: many apps go days without one.
  const usage = useExtra(days > 0 ? `/api/apps/${app.id}/overview?days=${daysToCompare(days)}` : null, isOverview).data;
  const split = useMemo(() => {
    if (!longer || !usage) return null;
    const used = new Set(usage.daily.filter((d) => d.users > 0 || d.sessions > 0).map((d) => d.day));
    return splitDaily(longer.daily, days, (d) => used.has(d.day) || !!d.revenue || !!d.refunds);
  }, [longer, usage, days]);
  const releases = useReleases(app.id, days > 0 ? days : null);
  const compared = split?.comparable ? split : null;
  useCompared(!!compared);

  const failure = error && (
    <div className="error-box" role="alert">
      {error}{" "}
      <button type="button" onClick={reload}>
        {tr("Retry", "Reintentar")}
      </button>
    </div>
  );
  if (!data)
    return (
      failure || (
        <div className="stack">
          <section className="sec">
            <Loading rows={1} height={82} />
          </section>
          <Section title={tr("Sales and refunds", "Ventas y reembolsos")}>
            <Loading rows={1} height={250} />
          </Section>
        </div>
      )
    );

  const sandboxToggle = (
    <label className="tool-check">
      <input type="checkbox" checked={sandbox} onChange={(e) => setSandbox(e.target.checked)} />
      {tr("Include sandbox", "Incluir sandbox")}
    </label>
  );
  if (data.recent.length === 0)
    return (
      <div className="stack">
        {failure}
        <Connect app={app} toggle={sandboxToggle} />
      </div>
    );

  const k = data.kpis;
  const refunds = Math.abs(k.refunds ?? 0);
  const change = (value: (day: Day) => number) =>
    compared && <Change now={total(compared.recent, value)} before={total(compared.earlier, value)} days={days} />;
  const net = change(netOf);
  return (
    <div className={`stack${loading ? " loading" : ""}`}>
      {failure}
      {sandbox && (
        <p className="sub">
          {tr(
            "Test purchases from the sandbox count in every figure on this page, except lifetime value.",
            "Las compras de prueba del sandbox cuentan en todas las cifras de esta página, salvo en el LTV.",
          )}
        </p>
      )}
      <section className="sec lead-fit" aria-label={tr("Summary", "Resumen")}>
        <Readings
          lead
          items={[
            {
              label: tr("Net revenue", "Ingresos netos"),
              value: moneyCompact(k.netRevenue),
              change: net,
              note: net ? (
                <span aria-hidden="true">{tr(`on the ${days} days before`, `respecto a los ${days} días anteriores`)}</span>
              ) : (
                tr("after refunds, before store fees", "tras reembolsos, antes de comisiones")
              ),
            },
            {
              label: tr("MRR now", "MRR ahora"),
              value: moneyCompact(k.mrr),
              note: tr(`${money(k.arr)} a year`, `${money(k.arr)} al año`),
            },
            {
              label: tr("Active subscriptions now", "Suscripciones activas ahora"),
              value: int(k.activeSubscriptions),
              note: tr(`${int(k.activeTrials)} more on trial`, `${int(k.activeTrials)} más en prueba`),
            },
            {
              label: tr("MRR at risk now", "MRR en riesgo ahora"),
              value: moneyCompact(k.atRiskMrr),
              note: `${counted(k.billingIssues, tr("billing issue", "problema de cobro"), tr("billing issues", "problemas de cobro"))}, ${tr(
                `${int(k.cancelledButActive)} canceled`,
                counted(k.cancelledButActive, "cancelada", "canceladas"),
              )}`,
            },
          ]}
        />
      </section>

      <Section
        title={tr("Sales and refunds", "Ventas y reembolsos")}
        note={tr("USD, from RevenueCat", "USD, desde RevenueCat")}
        table={<DataTable rows={data.daily} columns={dayColumns} />}
        tools={
          <CsvButton
            report="daily-revenue"
            title={tr("Daily revenue", "Ingresos por día")}
            columns={dayColumns}
            rows={data.daily}
            range={spanOf(data.daily)}
            disabled={loading}
          />
        }
      >
        {data.daily.length > 0 && (
          <Recorder
            days={data.daily.map((d) => d.day)}
            releases={releases.flags}
            label={tr("Sales and refunds per day", "Ventas y reembolsos por día")}
            channels={[
              {
                name: tr("Sales", "Ventas"),
                kind: "bars",
                values: data.daily.map((d) => d.revenue),
                before: compared?.before.map((d) => d && d.revenue),
                format: money,
                reading: moneyCompact(k.grossRevenue),
                change: change(salesOf),
                note: tr("before refunds and store fees", "antes de reembolsos y comisiones"),
                height: 132,
              },
              {
                name: tr("Refunds", "Reembolsos"),
                kind: "bars",
                tone: "critical",
                values: data.daily.map((d) => d.refunds && Math.abs(d.refunds)),
                format: money,
                reading: moneyCompact(refunds),
                note:
                  !!k.grossRevenue &&
                  tr(`${pct(refunds / k.grossRevenue)} of sales`, `${pct(refunds / k.grossRevenue)} de las ventas`),
                height: 56,
              },
            ]}
          />
        )}
      </Section>

      <div className="cols">
        <Section title={tr("From trial to paid", "De la prueba al pago")} note={tr(`in ${days} days`, `en ${days} días`)}>
          {/* Not a funnel: a trial that converted may have started before the period, so nothing is divided here. */}
          <dl className="flow">
            <div>
              <dt>{tr("trials started", "pruebas iniciadas")}</dt>
              <dd className="figure">{int(k.trialsStarted)}</dd>
            </div>
            <div>
              <dt>{tr("became paid", "pasaron a pago")}</dt>
              <dd className="figure">{int(k.trialConversions)}</dd>
            </div>
            <div>
              <dt>{tr("subscriptions ended", "suscripciones terminadas")}</dt>
              <dd className="figure">{int(k.churned)}</dd>
            </div>
          </dl>
          <Facts
            items={[
              {
                label: tr("New paid subscriptions, with or without a trial", "Nuevas suscripciones de pago, con o sin prueba"),
                value: int(k.newPaidSubscriptions),
              },
              { label: tr("Active users who pay", "Usuarios activos que pagan"), value: pct(k.payerConversion) },
              {
                label: tr("Net revenue per active user (ARPU)", "Ingreso neto por usuario activo (ARPU)"),
                value: money(k.arpu),
              },
              {
                label: tr(
                  `Net revenue per paying user (ARPPU), ${int(k.payingUsers)} paying`,
                  `Ingreso neto por pagador (ARPPU), ${int(k.payingUsers)} pagadores`,
                ),
                value: money(k.arppu),
              },
              {
                label: tr("Estimated proceeds after fees and taxes", "Ganancia estimada tras comisiones e impuestos"),
                value: moneyCompact(k.proceeds),
              },
              {
                label: tr("Active subscribers who had a crash", "Suscriptores activos con un cierre inesperado"),
                value: k.payersWithCrashes ? (
                  <a href={`#/apps/${app.id}/errors`}>{int(k.payersWithCrashes)}</a>
                ) : (
                  int(k.payersWithCrashes)
                ),
              },
            ]}
          />
        </Section>
        <Sources data={data} disabled={loading} />
      </div>

      <RevenueLtv appId={app.id} />

      <Section
        title={tr("Recent transactions", "Transacciones recientes")}
        note={tr("The last 50, of any date", "Las últimas 50, de cualquier fecha")}
        tools={sandboxToggle}
      >
        <DataTable
          limit={10}
          rows={data.recent}
          columns={[
            { key: "t", label: tr("When", "Cuándo"), render: (r) => date(r.ts) },
            {
              key: "ty",
              label: tr("Type", "Tipo"),
              render: (r) =>
                r.type === "BILLING_ISSUE" ? <span className="status watch">{transactionType(r)}</span> : transactionType(r),
            },
            {
              key: "u",
              label: tr("User", "Usuario"),
              render: (r) => <UserLink appId={app.id} userKey={r.user_key ?? r.app_user_id} />,
            },
            { key: "p", label: tr("Product", "Producto"), render: (r) => r.product_id ?? "—" },
            { key: "pt", label: tr("Period", "Periodo"), render: (r) => (r.period_type ? named(PERIOD, r.period_type) : "—") },
            {
              key: "s",
              label: tr("Store", "Tienda"),
              render: (r) =>
                [r.store && named(STORE, r.store), r.country, r.environment === "SANDBOX" && "sandbox"]
                  .filter(Boolean)
                  .join(", ") || "—",
            },
            { key: "pr", label: tr("Price", "Precio"), num: true, render: (r) => (r.price_usd ? money(r.price_usd) : "—") },
          ]}
        />
      </Section>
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
