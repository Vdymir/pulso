import { tr, locale } from "../locale.ts";
import { useState } from "react";
import { type TabProps, UserLink } from "../AppView.tsx";
import { api, type Issue, type IssueDetail, type PayerAlert } from "../api.ts";
import { BarList, ChartCard, ColumnChart, DataTable } from "../charts.tsx";
import { ago, date, int, pct } from "../format.ts";
import { go, useApi } from "../hooks.ts";
import { spanOf } from "../csv.ts";
import { SymbolicationNote } from "../DebugFiles.tsx";
import { useAccess } from "../session.tsx";

const STATUS: Record<string, string> = {
  open: tr("Open", "Abierta"),
  regressed: tr("Regressed", "Regresión"),
  resolved: tr("Resolved", "Resuelta"),
  ignored: tr("Ignored", "Ignorada"),
};

const Json = ({ value }: { value: unknown }) =>
  value && typeof value === "object" && Object.keys(value).length > 0 ? (
    <pre>{JSON.stringify(value, null, 2)}</pre>
  ) : (
    <span className="muted">—</span>
  );

const Detail = ({ appId, issueId, days }: { appId: string; issueId: string; days: number }) => {
  const { data, error, loading, reload } = useApi<IssueDetail>(
    `/api/apps/${appId}/issues/${encodeURIComponent(issueId)}?days=${days}`,
  );
  const [busy, setBusy] = useState(false);
  const canWrite = useAccess().can("write");
  if (error) return <div className="error-box">{error}</div>;
  if (!data) return <div className="empty">{tr("Loading…", "Cargando…")}</div>;
  const setStatus = async (status: string) => {
    setBusy(true);
    try {
      await api(`/api/apps/${appId}/issues/${issueId}`, { method: "PATCH", body: { status } });
      reload();
    } finally {
      setBusy(false);
    }
  };
  const { issue, latest } = data;
  return (
    <div className={`stack${loading ? " loading" : ""}`}>
      <div className="row">
        <button onClick={() => go(`/apps/${appId}/errors`)}>{tr("← Errors", "← Errores")}</button>
        <span className="badge">{STATUS[issue.status] ?? issue.status}</span>
        <span className="spacer" />
        {canWrite && issue.status !== "resolved" && (
          <button disabled={busy} onClick={() => setStatus("resolved")}>
            {tr("Resolve", "Resolver")}
          </button>
        )}
        {canWrite && issue.status !== "ignored" && (
          <button disabled={busy} onClick={() => setStatus("ignored")}>
            {tr("Ignore", "Ignorar")}
          </button>
        )}
        {canWrite && issue.status !== "open" && (
          <button disabled={busy} onClick={() => setStatus("open")}>
            {tr("Reopen", "Reabrir")}
          </button>
        )}
      </div>
      <section className="card stack">
        <h2>
          {issue.type}: {issue.message}
        </h2>
        {issue.status === "regressed" && (
          <strong>
            {tr("This issue returned after it was resolved", "Regresión detectada tras marcar la incidencia como resuelta")}
          </strong>
        )}
        {data.releases.map((r) => (
          <div key={JSON.stringify([r.version, r.ota])}>
            {r.version ?? tr("Unknown version", "Sin versión")} · {r.ota ?? tr("No OTA update", "Sin OTA")} · {r.events}{" "}
            {tr("errors ·", "errores ·")} {r.users} {tr("users ·", "usuarios ·")} {date(r.firstSeen)} – {date(r.lastSeen)}
          </div>
        ))}
        {issue.culprit && <code className="muted">{issue.culprit}</code>}
        <dl className="kv">
          <dt>{tr("Events", "Eventos")}</dt>
          <dd>
            {int(issue.count)} ({int(issue.fatal_count)} {tr("fatal)", "fatales)")}
          </dd>
          <dt>{tr("Affected users", "Usuarios afectados")}</dt>
          <dd>{int(data.users)}</dd>
          <dt>{tr("Active subscribers affected", "Suscriptores activos afectados")}</dt>
          <dd title={tr("Paid subscription covered the error", "Con suscripción de pago vigente en el momento del error")}>
            {data.activeSubscribers === undefined ? "—" : int(data.activeSubscribers)}
          </dd>
          <dt>{tr("Buyers affected (any time)", "Compradores afectados (cualquier fecha)")}</dt>
          <dd>{int(data.payingUsers)}</dd>
          <dt>{tr("Events with a user ID", "Eventos con ID de usuario")}</dt>
          <dd>{pct(data.identifiedShare)}</dd>
          <dt>{tr("First seen", "Primera vez")}</dt>
          <dd>
            {date(issue.first_seen)} · {issue.first_release ?? "—"}
          </dd>
          <dt>{tr("Last seen", "Última vez")}</dt>
          <dd>
            {date(issue.last_seen)} · {issue.last_release ?? "—"}
          </dd>
        </dl>
      </section>
      <div className="grid cols-2">
        <ChartCard
          title={tr("Events", "Eventos")}
          subtitle={tr("per day", "por día")}
          csv={{ report: "issue-events", range: spanOf(data.daily), disabled: loading }}
          table={{
            rows: data.daily,
            columns: [
              { key: "d", label: tr("Day", "Día"), render: (r) => r.day, value: (r) => r.day },
              { key: "e", label: tr("Events", "Eventos"), num: true, render: (r) => int(r.events), value: (r) => r.events },
              { key: "u", label: tr("Users", "Usuarios"), num: true, render: (r) => int(r.users), value: (r) => r.users },
            ],
          }}
        >
          <ColumnChart data={data.daily} valueKey="events" label={tr("Events", "Eventos")} format={int} />
        </ChartCard>
        <section className="card stack">
          <h2>{tr("Versions", "Versiones")}</h2>
          <BarList rows={data.versions} label={(r) => r.value} value={(r) => r.events} format={int} />
          <h2>{tr("Platforms", "Plataformas")}</h2>
          <BarList rows={data.platforms} label={(r) => r.value} value={(r) => r.events} format={int} />
        </section>
      </div>
      {latest && (
        <section className="card stack">
          <div className="card-head" style={{ margin: 0 }}>
            <h2>{tr("Latest event", "Último evento")}</h2>
            <span className="sub">
              {date(latest.ts)} · {latest.platform ?? "—"} {latest.app_version ?? ""} ·{" "}
              {latest.handled ? tr("handled", "controlado") : tr("unhandled", "no controlado")}
            </span>
          </div>
          <div className="row">
            <span className="muted">{tr("User:", "Usuario:")}</span> <UserLink appId={appId} userKey={latest.user_key} />
          </div>
          <h3>Stack trace</h3>
          {latest.symbolication && <SymbolicationNote value={latest.symbolication} />}
          {latest.rawStack && latest.stack !== latest.rawStack && (
            <details>
              <summary>{tr("Original stack trace", "Traza original")}</summary>
              <pre>{latest.rawStack}</pre>
            </details>
          )}
          {latest.stack ? <pre>{latest.stack}</pre> : <span className="muted">{tr("No stack trace", "Sin stack")}</span>}
          <h3>Breadcrumbs</h3>
          {latest.breadcrumbs?.length ? (
            <DataTable
              rows={latest.breadcrumbs}
              columns={[
                { key: "t", label: tr("Time", "Hora"), render: (b) => new Date(b.ts).toLocaleTimeString(locale) },
                { key: "c", label: tr("Category", "Categoría"), render: (b) => b.category },
                { key: "m", label: tr("Message", "Mensaje"), render: (b) => b.message },
              ]}
            />
          ) : (
            <span className="muted">—</span>
          )}
          <div className="grid cols-2">
            <div>
              <h3>Tags</h3>
              <Json value={latest.tags} />
            </div>
            <div>
              <h3>{tr("Device", "Dispositivo")}</h3>
              <Json value={latest.device} />
            </div>
          </div>
          <h3>Extra</h3>
          <Json value={latest.extra} />
        </section>
      )}
    </div>
  );
};

export const ErrorsTab = ({ app, days, sub }: TabProps) => {
  const [status, setStatus] = useState("");
  const { data, error, loading } = useApi<Issue[]>(
    sub[0] ? null : `/api/apps/${app.id}/issues?days=${days}${status ? `&status=${status}` : ""}`,
  );
  const alerts = useApi<PayerAlert[]>(sub[0] ? null : `/api/apps/${app.id}/payer-alerts?days=${days}`);
  if (sub[0]) return <Detail appId={app.id} issueId={sub[0]} days={days} />;
  if (error) return <div className="error-box">{error}</div>;
  return (
    <section className={`card${loading ? " loading" : ""}`}>
      <div className="card-head">
        <h2>{tr("Issues", "Incidencias")}</h2>
        <span className="sub">{tr("Sorted by fatal events and affected users", "Por eventos fatales y usuarios afectados")}</span>
        <span className="spacer" />
        <select value={status} onChange={(e) => setStatus(e.target.value)} aria-label={tr("Status", "Estado")}>
          <option value="">{tr("All statuses", "Todos los estados")}</option>
          {Object.entries(STATUS).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
      </div>
      {alerts.data && alerts.data.length > 0 && (
        <div className="payer-alerts">
          <h3>{tr("Open issues reaching paying users", "Incidencias abiertas que afectan a clientes de pago")}</h3>
          <ul>
            {alerts.data.map((a) => (
              <li key={a.id}>
                <a href={`#/apps/${app.id}/errors/${a.id}`}>
                  {a.type}
                  {a.activeSubscribers !== undefined && (
                    <span>
                      <strong>{int(a.activeSubscribers)}</strong> {tr("active subscribers", "suscriptores activos")} ·
                    </span>
                  )}
                  <span>
                    <strong>{int(a.buyers ?? a.users)}</strong> {tr("buyers", "compradores")}
                  </span>
                  {a.identifiedShare !== undefined && a.identifiedShare !== null && a.identifiedShare < 1 && (
                    <span className="muted">
                      ({pct(a.identifiedShare)} {tr("of events identified", "de eventos identificados")})
                    </span>
                  )}
                </a>
              </li>
            ))}
          </ul>
          <p className="muted small">
            {tr(
              "Active subscribers had a paid subscription when the error happened. Buyers made a production purchase at any time, which does not prove lost revenue. Errors without a user ID cannot be matched to purchases.",
              "Los suscriptores activos tenían una suscripción de pago vigente al producirse el error. Los compradores hicieron alguna compra de producción en cualquier fecha, lo que no demuestra pérdida de ingresos. Los errores sin ID de usuario no se pueden asociar a compras.",
            )}
          </p>
        </div>
      )}
      {!data ? (
        <div className="empty">{tr("Loading…", "Cargando…")}</div>
      ) : (
        <DataTable
          rows={data}
          onRowClick={(i) => go(`/apps/${app.id}/errors/${i.id}`)}
          columns={[
            {
              key: "m",
              label: "Error",
              render: (i) => (
                <div className="issue-description">
                  <strong>{i.type}</strong>: {i.message.slice(0, 140)}
                  {i.culprit && <div className="muted small">{i.culprit}</div>}
                </div>
              ),
            },
            {
              key: "s",
              label: tr("Status", "Estado"),
              render: (i) => <span className="badge">{STATUS[i.status] ?? i.status}</span>,
            },
            { key: "e", label: tr("Events", "Eventos"), num: true, render: (i) => int(i.events) },
            { key: "f", label: tr("Fatal", "Fatales"), num: true, render: (i) => int(i.fatal) },
            { key: "u", label: tr("Users", "Usuarios"), num: true, render: (i) => int(i.users) },
            { key: "v", label: tr("Latest version", "Última versión"), render: (i) => i.last_release ?? "—" },
            { key: "l", label: tr("Last seen", "Última vez"), num: true, render: (i) => ago(i.last_seen) },
          ]}
        />
      )}
    </section>
  );
};
