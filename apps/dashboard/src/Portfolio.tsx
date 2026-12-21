import { IncidentCenter } from "./IncidentCenter.tsx";
import { tr } from "./locale.ts";
import { useEffect, useId, useRef, useState } from "react";
import { type AppInfo, api, type Portfolio as PortfolioData } from "./api.ts";
import { ChartCard, type Column, CopyField, DataTable, Health, Hero, LineChart, slot, Tile } from "./charts.tsx";
import { CsvButton, CsvScope, ratioHeader, usdHeader } from "./CsvButton.tsx";
import { spanOf } from "./csv.ts";
import { compact, int, money, moneyCompact } from "./format.ts";
import { go, useApi, useDays } from "./hooks.ts";
import { Dialog } from "./Dialog.tsx";
import { RangeFilter } from "./RangeFilter.tsx";
import { Loading, PageHead, Period } from "./section.tsx";
import { useAccess } from "./session.tsx";
import { PortfolioShell } from "./shell.tsx";

/** Form and result of one creation; it mounts with the dialog, so reopening starts clean. */
const NewAppForm = ({ titleId, onCreated, onClose }: { titleId: string; onCreated: () => void; onClose: () => void }) => {
  const [name, setName] = useState("");
  const [created, setCreated] = useState<AppInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  // The Create button unmounts with the form: move focus to the new heading so it is not lost.
  useEffect(() => {
    if (created) heading.current?.focus();
  }, [created]);
  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      setCreated(await api<AppInfo>("/api/apps", { method: "POST", body: { name } }));
      onCreated();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };
  return created ? (
    <>
      <h2 id={titleId} ref={heading} tabIndex={-1}>
        {tr("“", "«")}
        {created.name}
        {tr("” created", "» creada")}
      </h2>
      <CopyField label={tr("Public key (SDK)", "Clave pública (SDK)")} value={created.publicKey} />
      <CopyField label={tr("RevenueCat webhook", "Webhook de RevenueCat")} value={created.revenueCat.webhookUrl} />
      {created.revenueCat.authorizationHeader && (
        <CopyField
          label={tr("Webhook authorization header", "Authorization header del webhook")}
          value={created.revenueCat.authorizationHeader}
        />
      )}
      <div className="row">
        <button type="button" className="primary" onClick={() => go(`/apps/${created.id}/settings`)}>
          {tr("View setup instructions", "Ver instrucciones de instalación")}
        </button>
        <button type="button" onClick={onClose}>
          {tr("Close", "Cerrar")}
        </button>
      </div>
    </>
  ) : (
    <form className="stack" onSubmit={create}>
      <h2 id={titleId}>{tr("New app", "Nueva app")}</h2>
      <input
        data-autofocus
        value={name}
        onChange={(e) => setName(e.target.value)}
        placeholder={tr("App name", "Nombre de la app")}
        aria-label={tr("App name", "Nombre de la app")}
      />
      {error && (
        <div className="error-box" role="alert">
          {error}
        </div>
      )}
      <div className="row">
        <button className="primary" disabled={!name.trim()}>
          {tr("Create", "Crear")}
        </button>
        <button type="button" onClick={onClose}>
          {tr("Cancel", "Cancelar")}
        </button>
      </div>
    </form>
  );
};

const NewApp = ({ onCreated }: { onCreated: () => void }) => {
  const [open, setOpen] = useState(false);
  const titleId = useId();
  const close = () => setOpen(false);
  // The button stays mounted while the dialog is open, so the dialog can give focus back to it.
  return (
    <>
      <button type="button" className="primary" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        {tr("New app", "Nueva app")}
      </button>
      {open && (
        <Dialog labelledBy={titleId} onClose={close}>
          <NewAppForm titleId={titleId} onCreated={onCreated} onClose={close} />
        </Dialog>
      )}
    </>
  );
};

export const Portfolio = () => {
  const { canCreateApps } = useAccess();
  const [days, setDays] = useDays();
  const { data, error, loading, reload } = useApi<PortfolioData>(`/api/portfolio?days=${days}`);
  const apps = data?.apps ?? [];
  // Una fila por día con una columna por app (color = posición fija de la app, nunca su ranking).
  const merged = (apps[0]?.daily ?? []).map((d, i) => {
    const row: Record<string, number | string> = { day: d.day };
    for (const a of apps) {
      row[`rev_${a.id}`] = a.daily[i]?.revenue ?? 0;
      row[`users_${a.id}`] = a.daily[i]?.users ?? 0;
    }
    return row as { day: string } & Record<string, number>;
  });
  const shown = apps.slice(0, 8);
  const folded = apps.length > 8;
  const range = spanOf(merged);
  type App = (typeof apps)[number];
  const count = (key: string, label: string, value: (a: App) => number): Column<App> => ({
    key,
    label,
    num: true,
    render: (a) => int(value(a)),
    value,
  });
  const amount = (key: string, label: string, value: (a: App) => number | null): Column<App> => ({
    key,
    label,
    num: true,
    render: (a) => money(value(a)),
    csvLabel: usdHeader(label),
    value,
  });
  const appColumns: Column<App>[] = [
    { key: "name", label: "App", render: (a) => <strong>{a.name}</strong>, value: (a) => a.name },
    count("au", tr("Active users", "Usuarios activos"), (a) => a.activeUsers),
    count("mau", "MAU", (a) => a.mau),
    amount("rev", tr("Net revenue", "Ingresos netos"), (a) => a.netRevenue),
    amount("mrr", "MRR", (a) => a.mrr),
    count("subs", tr("Subscriptions", "Suscripciones"), (a) => a.activeSubscriptions),
    amount("arpu", "ARPU", (a) => a.arpu),
    {
      key: "cf",
      label: tr("Crash-free sessions", "Sesiones sin fallos"),
      render: (a) => <Health value={a.crashFreeSessions} />,
      csvLabel: ratioHeader(tr("Crash-free sessions", "Sesiones sin fallos")),
      value: (a) => a.crashFreeSessions,
    },
    count("iss", tr("Open issues", "Incidencias abiertas"), (a) => a.openIssues),
    count("fb", tr("New feedback", "Feedback nuevo"), (a) => a.newFeedback),
  ];

  return (
    <PortfolioShell current="portfolio" apps={data?.apps ?? null}>
      <PageHead title={tr("Portfolio", "Portafolio")}>
        <Period days={days} />
        <RangeFilter days={days} onChange={setDays} />
        {canCreateApps && <NewApp onCreated={reload} />}
      </PageHead>
      {error && <div className="error-box">{error}</div>}
      {!data && !error && <Loading rows={6} />}
      {data && apps.length === 0 && (
        <div className="card empty">
          {canCreateApps
            ? tr(
                "No apps yet. Select “New app” and connect the SDK using its public key.",
                "Aún no hay apps. Crea la primera con «Nueva app» y conecta el SDK con su clave pública.",
              )
            : tr(
                "You do not have access to any app yet. Ask an admin to add you to one.",
                "Aún no tienes acceso a ninguna app. Pide a un administrador que te dé acceso.",
              )}
        </div>
      )}
      {data && apps.length > 0 && (
        <div className={`stack${loading ? " loading" : ""}`}>
          <div className="portfolio-summary">
            <Hero
              label={`${tr("Net revenue · last ", "Ingresos netos · últimos ")}${days}${tr(" days", " días")}`}
              value={money(data.totals.netRevenue)}
              hint={apps.length === 1 ? "1 app" : `${apps.length} apps`}
            />
            <Tile label={tr("Total MRR", "MRR total")} value={moneyCompact(data.totals.mrr)} />
            <Tile label={tr("Active users", "Usuarios activos")} value={compact(data.totals.activeUsers)} />
            <Tile label={tr("Active subscriptions", "Suscripciones activas")} value={compact(data.totals.activeSubscriptions)} />
          </div>
          <section className="card">
            <div className="card-head">
              <h2>Apps</h2>
              <span className="spacer" />
              <CsvScope value="portfolio">
                <CsvButton report="apps" title="Apps" columns={appColumns} rows={apps} range={range} disabled={loading} />
              </CsvScope>
            </div>
            <DataTable rows={apps} onRowClick={(a) => go(`/apps/${a.id}/overview`)} columns={appColumns} />
          </section>
          <IncidentCenter key={days} days={days} />
          <CsvScope value="portfolio">
            <div className="grid cols-2">
              <ChartCard
                title={tr("Net revenue by app", "Ingresos netos por app")}
                subtitle={folded ? tr("First 8 apps", "8 primeras apps") : tr("per day", "por día")}
                csv={{ report: "revenue-by-app", range, disabled: loading }}
                table={{
                  rows: merged,
                  columns: [
                    { key: "day", label: tr("Day", "Día"), render: (r) => r.day, value: (r) => r.day },
                    ...shown.map((a) => ({
                      key: a.id,
                      label: a.name,
                      num: true,
                      render: (r: (typeof merged)[number]) => money(r[`rev_${a.id}`]),
                      csvLabel: usdHeader(a.name),
                      value: (r: (typeof merged)[number]) => r[`rev_${a.id}`],
                    })),
                  ],
                }}
              >
                <LineChart
                  data={merged}
                  series={shown.map((a, i) => ({ key: `rev_${a.id}`, label: a.name, color: slot(i) }))}
                  format={(v) => money(v)}
                />
              </ChartCard>
              <ChartCard
                title={tr("Active users by app", "Usuarios activos por app")}
                subtitle={folded ? tr("First 8 apps", "8 primeras apps") : tr("per day", "por día")}
                csv={{ report: "users-by-app", range, disabled: loading }}
                table={{
                  rows: merged,
                  columns: [
                    { key: "day", label: tr("Day", "Día"), render: (r) => r.day, value: (r) => r.day },
                    ...shown.map((a) => ({
                      key: a.id,
                      label: a.name,
                      num: true,
                      render: (r: (typeof merged)[number]) => int(r[`users_${a.id}`]),
                      value: (r: (typeof merged)[number]) => r[`users_${a.id}`],
                    })),
                  ],
                }}
              >
                <LineChart
                  data={merged}
                  series={shown.map((a, i) => ({ key: `users_${a.id}`, label: a.name, color: slot(i) }))}
                  format={(v) => int(v)}
                />
              </ChartCard>
            </div>
          </CsvScope>
        </div>
      )}
    </PortfolioShell>
  );
};
