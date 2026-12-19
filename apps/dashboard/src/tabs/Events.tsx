import { useState } from "react";
import type { TabProps } from "../AppView.tsx";
import type { EventDetail, EventStat } from "../api.ts";
import { BarList, ChartCard, DataTable, LineChart } from "../charts.tsx";
import { ago, compact, int } from "../format.ts";
import { go, useApi } from "../hooks.ts";

const Detail = ({ appId, name, days }: { appId: string; name: string; days: number }) => {
  const [prop, setProp] = useState("");
  const { data, error, loading } = useApi<EventDetail>(
    `/api/apps/${appId}/events/${encodeURIComponent(name)}?days=${days}${prop ? `&prop=${encodeURIComponent(prop)}` : ""}`,
  );
  if (error) return <div className="error-box">{error}</div>;
  if (!data) return <div className="empty">Cargando…</div>;
  return (
    <div className={`stack${loading ? " loading" : ""}`}>
      <div className="row">
        <button onClick={() => go(`/apps/${appId}/eventos`)}>← Eventos</button>
        <h2>{name}</h2>
      </div>
      <ChartCard
        title="Ocurrencias"
        subtitle="por día"
        table={{
          rows: data.daily,
          columns: [
            { key: "d", label: "Día", render: (r) => r.day },
            { key: "c", label: "Veces", num: true, render: (r) => int(r.count) },
            { key: "u", label: "Usuarios", num: true, render: (r) => int(r.users) },
          ],
        }}
      >
        <LineChart
          data={data.daily}
          series={[
            { key: "count", label: "Veces", color: "var(--series-1)" },
            { key: "users", label: "Usuarios", color: "var(--series-2)" },
          ]}
          format={(v) => int(v)}
        />
      </ChartCard>
      <section className="card">
        <div className="card-head">
          <h2>Desglose por propiedad</h2>
          <span className="spacer" />
          <select value={prop} onChange={(e) => setProp(e.target.value)} aria-label="Propiedad">
            <option value="">Elige una propiedad…</option>
            {data.props.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </div>
        {data.props.length === 0 ? (
          <div className="empty">Este evento no tiene propiedades</div>
        ) : prop ? (
          <BarList rows={data.values} label={(r) => String(r.value)} value={(r) => r.count} format={compact} detail={(r) => `${int(r.count)} veces · ${int(r.users)} usuarios`} />
        ) : (
          <div className="empty">Elige una propiedad para ver sus valores</div>
        )}
      </section>
    </div>
  );
};

export const EventsTab = ({ app, days, sub }: TabProps) => {
  const { data, error, loading } = useApi<{ track: EventStat[]; screen: EventStat[] }>(sub[0] ? null : `/api/apps/${app.id}/events?days=${days}`);
  if (sub[0]) return <Detail appId={app.id} name={sub[0]} days={days} />;
  if (error) return <div className="error-box">{error}</div>;
  if (!data) return <div className="empty">Cargando…</div>;
  const columns = [
    { key: "n", label: "Nombre", render: (r: EventStat) => r.name },
    { key: "c", label: "Veces", num: true, render: (r: EventStat) => int(r.count) },
    { key: "u", label: "Usuarios", num: true, render: (r: EventStat) => int(r.users) },
    { key: "l", label: "Último", num: true, render: (r: EventStat) => ago(r.last_seen) },
  ];
  const open = (r: EventStat) => go(`/apps/${app.id}/eventos/${encodeURIComponent(r.name)}`);
  return (
    <div className={`grid cols-2${loading ? " loading" : ""}`}>
      <section className="card">
        <div className="card-head">
          <h2>Eventos</h2>
          <span className="sub">track</span>
        </div>
        <DataTable rows={data.track} columns={columns} onRowClick={open} />
      </section>
      <section className="card">
        <div className="card-head">
          <h2>Pantallas</h2>
          <span className="sub">screen</span>
        </div>
        <DataTable rows={data.screen} columns={columns} onRowClick={open} />
      </section>
    </div>
  );
};
