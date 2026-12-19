import { useState } from "react";
import type { TabProps } from "../AppView.tsx";
import { api, type UserTimeline } from "../api.ts";
import { DataTable } from "../charts.tsx";
import { date, int, money } from "../format.ts";
import { go, useApi } from "../hooks.ts";

const KIND: Record<string, string> = {
  track: "Evento",
  screen: "Pantalla",
  error: "Error",
  crash: "Crash",
  revenue: "Compra",
  feedback: "Feedback",
};

export const UsersTab = ({ app, sub }: TabProps) => {
  const userKey = sub[0];
  const [value, setValue] = useState(userKey ?? "");
  const { data, error, loading } = useApi<UserTimeline>(
    userKey ? `/api/apps/${app.id}/users/${encodeURIComponent(userKey)}` : null,
  );
  return (
    <div className="stack">
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          if (value.trim()) go(`/apps/${app.id}/usuarios/${encodeURIComponent(value.trim())}`);
        }}
      >
        <input
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder="userId o anon:<id>"
          style={{ minWidth: 280 }}
          aria-label="Usuario"
        />
        <button className="primary">Ver línea de tiempo</button>
      </form>
      {!userKey && (
        <div className="card empty">Busca un usuario para ver todo lo que hizo: eventos, errores, compras y feedback.</div>
      )}
      {error && <div className="error-box">{error}</div>}
      {userKey && data && (
        <div className={`stack${loading ? " loading" : ""}`}>
          <section className="card stack">
            <h2>{data.userKey}</h2>
            <button
              disabled={loading || data.userKey !== userKey}
              onClick={async () => {
                if (
                  prompt(
                    "Se borrarán los datos de Pulso, incluidos ingresos asociados. Escribe el identificador para confirmar.",
                  ) !== userKey
                )
                  return;
                try {
                  await api("/api/apps/" + app.id + "/users/" + encodeURIComponent(userKey), {
                    method: "DELETE",
                    body: { confirm: userKey },
                  });
                  setValue("");
                  go("/apps/" + app.id + "/usuarios");
                } catch {
                  alert("No se pudo completar el borrado.");
                }
              }}
            >
              Eliminar datos de este usuario
            </button>
            <dl className="kv">
              <dt>Sesiones</dt>
              <dd>
                {int(data.summary.sessions)} ({int(data.summary.crashes ?? 0)} con crash)
              </dd>
              <dt>Primera vez</dt>
              <dd>{date(data.summary.first_seen)}</dd>
              <dt>Última vez</dt>
              <dd>{date(data.summary.last_seen)}</dd>
              <dt>Plataformas</dt>
              <dd>{data.summary.platforms ?? "—"}</dd>
              <dt>Versiones</dt>
              <dd>{data.summary.versions ?? "—"}</dd>
              <dt>Ingresos (LTV)</dt>
              <dd>{money(data.summary.ltv)}</dd>
              {Object.entries(data.traits).map(([k, v]) => (
                <div key={k} style={{ display: "contents" }}>
                  <dt>{k}</dt>
                  <dd>{typeof v === "string" ? v : JSON.stringify(v)}</dd>
                </div>
              ))}
            </dl>
            {data.subscriptions.length > 0 && (
              <DataTable
                rows={data.subscriptions}
                columns={[
                  { key: "p", label: "Producto", render: (s) => s.productId ?? "—" },
                  { key: "s", label: "Estado", render: (s) => <span className="badge">{s.status}</span> },
                  { key: "r", label: "Renueva", render: (s) => (s.willRenew ? "Sí" : "No") },
                  { key: "e", label: "Expira", render: (s) => date(s.expiresAt) },
                  { key: "pr", label: "Precio", num: true, render: (s) => money(s.lastPrice) },
                ]}
              />
            )}
          </section>
          <section className="card">
            <div className="card-head">
              <h2>Línea de tiempo</h2>
              <span className="sub">últimos 300 sucesos</span>
            </div>
            <DataTable
              rows={data.timeline}
              onRowClick={(t) => {
                if ((t.kind === "error" || t.kind === "crash") && t.detail) go(`/apps/${app.id}/errores/${t.detail}`);
              }}
              columns={[
                { key: "t", label: "Fecha", render: (t) => date(t.ts) },
                { key: "k", label: "Tipo", render: (t) => <span className="badge">{KIND[t.kind] ?? t.kind}</span> },
                { key: "ti", label: "Detalle", render: (t) => t.title },
                {
                  key: "d",
                  label: "",
                  render: (t) =>
                    t.kind === "track" || t.kind === "screen" ? (
                      <code className="muted small">{t.detail ?? ""}</code>
                    ) : t.kind === "revenue" ? (
                      money(Number(t.detail))
                    ) : null,
                },
              ]}
            />
          </section>
        </div>
      )}
    </div>
  );
};
