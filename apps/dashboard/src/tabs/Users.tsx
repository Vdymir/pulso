import { tr } from "../locale.ts";
import { Download } from "lucide-react";
import { useState } from "react";
import type { TabProps } from "../AppView.tsx";
import { RecentSessions, SessionTimeline, sessionPath } from "./Sessions.tsx";
import { api, apiDownload, type UserTimeline } from "../api.ts";
import { DataTable } from "../charts.tsx";
import { date, int, list, money } from "../format.ts";
import { go, useApi } from "../hooks.ts";
import { useAccess } from "../session.tsx";
import { CohortList, CohortPage } from "./Cohorts.tsx";

/** Downloads everything Pulso stores about one user, for access and portability requests. */
const ExportButton = ({ appId, userKey, disabled }: { appId: string; userKey: string; disabled: boolean }) => {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const download = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await apiDownload(
        `/api/apps/${encodeURIComponent(appId)}/users/${encodeURIComponent(userKey)}/export`,
        `pulso-${appId}-${userKey.replace(/[^\w.-]+/g, "_").slice(0, 80)}.json`,
      );
    } catch (err) {
      setError(
        tr("Could not download the user’s data: ", "No se pudieron descargar los datos del usuario: ") +
          (err instanceof Error ? err.message : String(err)),
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <button
        type="button"
        className="with-icon"
        disabled={disabled}
        aria-disabled={busy || undefined}
        onClick={() => void download()}
      >
        <Download size={16} aria-hidden="true" />
        {busy ? tr("Preparing download…", "Preparando la descarga…") : tr("Download data (JSON)", "Descargar datos (JSON)")}
      </button>
      {error && (
        <div className="error-box" role="alert" style={{ flexBasis: "100%", order: 1 }}>
          {error}
        </div>
      )}
    </>
  );
};

const KIND: Record<string, string> = {
  track: tr("Event", "Evento"),
  screen: tr("Screen", "Pantalla"),
  error: "Error",
  crash: "Crash",
  revenue: tr("Purchase", "Compra"),
  feedback: "Feedback",
};

/**
 * Users: the user search and saved cohorts, a user's timeline at /users/:userKey, and cohorts at
 * /users/cohorts/:cohortId[/edit]. Reserve deeper user session paths even when the user ID is "cohorts".
 */
export const UsersTab = (props: TabProps) =>
  props.sub[0] === "cohorts" && props.sub[1] && !(props.sub[1] === "sessions" && props.sub[2]) ? (
    <CohortPage
      key={props.sub.slice(1).join("/")}
      appId={props.app.id}
      cohortId={props.sub[1]}
      editing={props.sub[2] === "edit"}
    />
  ) : (
    <UserSearch {...props} />
  );

const UserSearch = ({ app, sub }: TabProps) => {
  const userKey = sub[0];
  const { can } = useAccess();
  const [value, setValue] = useState(userKey ?? "");
  // /users/:userKey/sessions/:sessionId opens one session of the user instead of their whole timeline.
  const sessionId = sub[1] === "sessions" ? sub[2] : undefined;
  const { data, error, loading } = useApi<UserTimeline>(
    userKey && !sessionId ? `/api/apps/${app.id}/users/${encodeURIComponent(userKey)}` : null,
  );
  return (
    <div className="stack">
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          if (value.trim()) go(`/apps/${app.id}/users/${encodeURIComponent(value.trim())}`);
        }}
      >
        <input
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder={tr("userId or anon:<id>", "userId o anon:<id>")}
          style={{ minWidth: "min(280px, 100%)" }}
          aria-label={tr("User", "Usuario")}
        />
        <button className="primary">{tr("View timeline", "Ver línea de tiempo")}</button>
      </form>
      {!userKey && (
        <div className="card empty">
          {tr(
            "Find a user to see their events, errors, purchases and feedback.",
            "Busca un usuario para ver todo lo que hizo: eventos, errores, compras y feedback.",
          )}
        </div>
      )}
      {!userKey && <CohortList appId={app.id} />}
      {error && <div className="error-box">{error}</div>}
      {userKey && sessionId && <SessionTimeline appId={app.id} userKey={userKey} sessionId={sessionId} />}
      {userKey && !sessionId && data && (
        <div className={`stack${loading ? " loading" : ""}`}>
          <section className="card stack">
            <h2>{data.userKey}</h2>
            {can("manage") && (
              <div className="row">
                <ExportButton appId={app.id} userKey={userKey} disabled={loading || data.userKey !== userKey} />
                <button
                  disabled={loading || data.userKey !== userKey}
                  onClick={async () => {
                    if (
                      prompt(
                        tr(
                          "This will delete the user’s Pulso data, including associated revenue. Enter their ID to confirm.",
                          "Se borrarán los datos de Pulso, incluidos ingresos asociados. Escribe el identificador para confirmar.",
                        ),
                      ) !== userKey
                    )
                      return;
                    try {
                      await api("/api/apps/" + app.id + "/users/" + encodeURIComponent(userKey), {
                        method: "DELETE",
                        body: { confirm: userKey },
                      });
                      setValue("");
                      go("/apps/" + app.id + "/users");
                    } catch {
                      alert(tr("Could not delete user data.", "No se pudo completar el borrado."));
                    }
                  }}
                >
                  {tr("Delete this user’s data", "Eliminar datos de este usuario")}
                </button>
              </div>
            )}
            <dl className="kv">
              <dt>{tr("Sessions", "Sesiones")}</dt>
              <dd>
                {int(data.summary.sessions)} ({int(data.summary.crashes ?? 0)} {tr("with crashes)", "con crash)")}
              </dd>
              <dt>{tr("First seen", "Primera vez")}</dt>
              <dd>{date(data.summary.first_seen)}</dd>
              <dt>{tr("Last seen", "Última vez")}</dt>
              <dd>{date(data.summary.last_seen)}</dd>
              <dt>{tr("Platforms", "Plataformas")}</dt>
              <dd>{list(data.summary.platforms)}</dd>
              <dt>{tr("Versions", "Versiones")}</dt>
              <dd>{list(data.summary.versions)}</dd>
              <dt>{tr("Revenue (LTV)", "Ingresos (LTV)")}</dt>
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
                  { key: "p", label: tr("Product", "Producto"), render: (s) => s.productId ?? "—" },
                  { key: "s", label: tr("Status", "Estado"), render: (s) => <span className="badge">{s.status}</span> },
                  { key: "r", label: tr("Renews", "Renueva"), render: (s) => (s.willRenew ? tr("Yes", "Sí") : "No") },
                  { key: "e", label: tr("Expires", "Expira"), render: (s) => date(s.expiresAt) },
                  { key: "pr", label: tr("Price", "Precio"), num: true, render: (s) => money(s.lastPrice) },
                ]}
              />
            )}
          </section>
          <RecentSessions appId={app.id} userKey={userKey} />
          <section className="card">
            <div className="card-head">
              <h2>{tr("Timeline", "Línea de tiempo")}</h2>
              <span className="sub">{tr("last 300 events", "últimos 300 sucesos")}</span>
            </div>
            <DataTable
              rows={data.timeline}
              onRowClick={(t) => {
                if ((t.kind === "error" || t.kind === "crash") && t.detail) go(`/apps/${app.id}/errors/${t.detail}`);
                else if (t.session_id) go(sessionPath(app.id, userKey, t.session_id));
              }}
              columns={[
                { key: "t", label: tr("Date", "Fecha"), render: (t) => date(t.ts) },
                { key: "k", label: tr("Type", "Tipo"), render: (t) => <span className="badge">{KIND[t.kind] ?? t.kind}</span> },
                { key: "ti", label: tr("Details", "Detalle"), render: (t) => t.title },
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
                {
                  key: "s",
                  label: tr("Session", "Sesión"),
                  render: (t) =>
                    t.session_id ? (
                      <a
                        href={`#${sessionPath(app.id, userKey, t.session_id)}`}
                        onClick={(e) => e.stopPropagation()}
                        title={tr("Open this session", "Abrir esta sesión")}
                      >
                        {tr("Session", "Sesión")}
                      </a>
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
