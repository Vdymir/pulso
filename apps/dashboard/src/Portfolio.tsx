import { useState } from "react";
import { type AppInfo, api, type Portfolio as PortfolioData } from "./api.ts";
import { ChartCard, CopyField, DataTable, Health, Hero, LineChart, slot, Tile } from "./charts.tsx";
import { compact, int, money, moneyCompact } from "./format.ts";
import { go, useApi } from "./hooks.ts";
import { RangeFilter } from "./RangeFilter.tsx";

const NewApp = ({ onCreated }: { onCreated: () => void }) => {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [created, setCreated] = useState<AppInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      setCreated(await api<AppInfo>("/api/apps", { method: "POST", body: { name } }));
      onCreated();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };
  if (!open)
    return (
      <button className="primary" onClick={() => setOpen(true)}>
        Nueva app
      </button>
    );
  return (
    <div className="modal" onClick={(e) => e.target === e.currentTarget && setOpen(false)}>
      <div className="card stack">
        {created ? (
          <>
            <h2>«{created.name}» creada</h2>
            <CopyField label="Clave pública (SDK)" value={created.publicKey} />
            <CopyField label="Webhook de RevenueCat" value={created.revenueCat.webhookUrl} />
            <CopyField label="Authorization header del webhook" value={created.revenueCat.authorizationHeader} />
            <div className="row">
              <button className="primary" onClick={() => go(`/apps/${created.id}/ajustes`)}>
                Ver instrucciones de instalación
              </button>
              <button onClick={() => setOpen(false)}>Cerrar</button>
            </div>
          </>
        ) : (
          <form className="stack" onSubmit={create}>
            <h2>Nueva app</h2>
            <input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Nombre de la app" aria-label="Nombre de la app" />
            {error && <div className="error-box">{error}</div>}
            <div className="row">
              <button className="primary" disabled={!name.trim()}>
                Crear
              </button>
              <button type="button" onClick={() => setOpen(false)}>
                Cancelar
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};

export const Portfolio = () => {
  const [days, setDays] = useState(30);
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

  return (
    <div className="stack">
      <div className="row">
        <h1>Portafolio</h1>
        <span className="muted">Lo que genera cada app</span>
        <span className="spacer" />
        <RangeFilter days={days} onChange={setDays} />
        <NewApp onCreated={reload} />
      </div>
      {error && <div className="error-box">{error}</div>}
      {data && apps.length === 0 && (
        <div className="card empty">
          Aún no hay apps. Crea la primera con «Nueva app» y conecta el SDK con su clave pública.
        </div>
      )}
      {data && apps.length > 0 && (
        <div className={`stack${loading ? " loading" : ""}`}>
          <Hero label={`Ingresos netos · últimos ${days} días`} value={money(data.totals.netRevenue)} hint={`${apps.length} apps`} />
          <div className="grid tiles">
            <Tile label="MRR total" value={moneyCompact(data.totals.mrr)} />
            <Tile label="Usuarios activos" value={compact(data.totals.activeUsers)} />
            <Tile label="Suscripciones activas" value={compact(data.totals.activeSubscriptions)} />
          </div>
          <section className="card">
            <div className="card-head">
              <h2>Apps</h2>
            </div>
            <DataTable
              rows={apps}
              onRowClick={(a) => go(`/apps/${a.id}/resumen`)}
              columns={[
                { key: "name", label: "App", render: (a) => <strong>{a.name}</strong> },
                { key: "au", label: "Usuarios activos", num: true, render: (a) => int(a.activeUsers) },
                { key: "mau", label: "MAU", num: true, render: (a) => int(a.mau) },
                { key: "rev", label: "Ingresos netos", num: true, render: (a) => money(a.netRevenue) },
                { key: "mrr", label: "MRR", num: true, render: (a) => money(a.mrr) },
                { key: "subs", label: "Suscripciones", num: true, render: (a) => int(a.activeSubscriptions) },
                { key: "arpu", label: "ARPU", num: true, render: (a) => money(a.arpu) },
                { key: "cf", label: "Crash-free sesiones", render: (a) => <Health value={a.crashFreeSessions} /> },
                { key: "iss", label: "Incidencias abiertas", num: true, render: (a) => int(a.openIssues) },
                { key: "fb", label: "Feedback nuevo", num: true, render: (a) => int(a.newFeedback) },
              ]}
            />
          </section>
          <div className="grid cols-2">
            <ChartCard
              title="Ingresos netos por app"
              subtitle={folded ? "8 primeras apps" : "por día"}
              table={{
                rows: merged,
                columns: [
                  { key: "day", label: "Día", render: (r) => r.day },
                  ...shown.map((a) => ({ key: a.id, label: a.name, num: true, render: (r: (typeof merged)[number]) => money(r[`rev_${a.id}`]) })),
                ],
              }}
            >
              <LineChart data={merged} series={shown.map((a, i) => ({ key: `rev_${a.id}`, label: a.name, color: slot(i) }))} format={(v) => money(v)} />
            </ChartCard>
            <ChartCard
              title="Usuarios activos por app"
              subtitle={folded ? "8 primeras apps" : "por día"}
              table={{
                rows: merged,
                columns: [
                  { key: "day", label: "Día", render: (r) => r.day },
                  ...shown.map((a) => ({ key: a.id, label: a.name, num: true, render: (r: (typeof merged)[number]) => int(r[`users_${a.id}`]) })),
                ],
              }}
            >
              <LineChart data={merged} series={shown.map((a, i) => ({ key: `users_${a.id}`, label: a.name, color: slot(i) }))} format={(v) => int(v)} />
            </ChartCard>
          </div>
        </div>
      )}
    </div>
  );
};
