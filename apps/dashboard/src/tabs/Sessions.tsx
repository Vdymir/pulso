import { locale, tr } from "../locale.ts";
import { useEffect, useState } from "react";
import { api } from "../api.ts";
import { DataTable } from "../charts.tsx";
import { date, int, seconds } from "../format.ts";
import { go, useApi } from "../hooks.ts";

export type SessionItemKind = "track" | "screen" | "error" | "crash" | "perf" | "feedback";

export interface SessionItem {
  key: string;
  ts: number;
  kind: SessionItemKind;
  title: string;
  detail: string | null;
  ref: string | null;
}

export interface SessionTimelineData {
  userKey: string;
  sessionId: string;
  session: {
    id: string;
    startedAt: number;
    lastSeen: number;
    durationMs: number;
    platform: string | null;
    appVersion: string | null;
    events: number;
    crashed: boolean;
  } | null;
  window: { from: number; to: number };
  counts: Record<SessionItemKind | "total", number>;
  detachedCrashes: number;
  items: SessionItem[];
  next: { ts: number; key: string } | null;
}

export interface UserSessions {
  userKey: string;
  sessions: {
    id: string;
    startedAt: number;
    lastSeen: number;
    items: number;
    crashed: boolean;
    platform: string | null;
    appVersion: string | null;
  }[];
  truncated: boolean;
}

/** Session items happen seconds apart, so their time shows seconds. */
const timeFmt = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", second: "2-digit" });

const KIND: Record<SessionItemKind, string> = {
  track: tr("Event", "Evento"),
  screen: tr("Screen", "Pantalla"),
  error: "Error",
  crash: "Crash",
  perf: tr("Performance", "Rendimiento"),
  feedback: "Feedback",
};

/** Dashboard path of one session of one user. Both IDs are single encoded segments. */
export const sessionPath = (appId: string, userKey: string, sessionId: string) =>
  `/apps/${appId}/users/${encodeURIComponent(userKey)}/sessions/${encodeURIComponent(sessionId)}`;

const base = (appId: string, userKey: string) =>
  `/api/apps/${encodeURIComponent(appId)}/users/${encodeURIComponent(userKey)}/sessions`;

/** The user's latest sessions; each row opens its timeline. */
export const RecentSessions = ({ appId, userKey }: { appId: string; userKey: string }) => {
  const { data, error } = useApi<UserSessions>(`${base(appId, userKey)}?limit=20`);
  return (
    <section className="card">
      <div className="card-head">
        <h2>{tr("Recent sessions", "Sesiones recientes")}</h2>
        <span className="sub">{tr("newest first", "de la más reciente a la más antigua")}</span>
      </div>
      {error && <div className="error-box">{error}</div>}
      {data && (
        <DataTable
          rows={data.sessions}
          onRowClick={(s) => go(sessionPath(appId, userKey, s.id))}
          columns={[
            { key: "s", label: tr("Started", "Inicio"), render: (s) => date(s.startedAt) },
            { key: "d", label: tr("Length", "Duración"), num: true, render: (s) => seconds((s.lastSeen - s.startedAt) / 1000) },
            { key: "n", label: tr("Items", "Elementos"), num: true, render: (s) => int(s.items) },
            { key: "p", label: tr("Platform", "Plataforma"), render: (s) => s.platform ?? "—" },
            { key: "v", label: tr("Version", "Versión"), render: (s) => s.appVersion ?? "—" },
            {
              key: "c",
              label: "",
              render: (s) => (s.crashed ? <span className="badge">{tr("Crashed", "Con crash")}</span> : null),
            },
          ]}
        />
      )}
    </section>
  );
};

/**
 * One session of one user, oldest first. Only the user's own rows are shown, detached crashes are
 * counted apart and never placed in the session, and further pages load on demand.
 */
export const SessionTimeline = ({ appId, userKey, sessionId }: { appId: string; userKey: string; sessionId: string }) => {
  const url = `${base(appId, userKey)}/${encodeURIComponent(sessionId)}`;
  const { data, error, loading } = useApi<SessionTimelineData>(url);
  const [more, setMore] = useState<{ items: SessionItem[]; next: SessionTimelineData["next"] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);
  useEffect(() => {
    setMore(null);
    setMoreError(null);
  }, [url]);

  const back = (
    <button onClick={() => go(`/apps/${appId}/users/${encodeURIComponent(userKey)}`)}>
      {tr("← User timeline", "← Línea de tiempo del usuario")}
    </button>
  );
  if (error)
    return (
      <div className="stack">
        <div className="row">{back}</div>
        <div className="error-box">{error}</div>
      </div>
    );
  if (!data || data.sessionId !== sessionId || data.userKey !== userKey)
    return <div className="empty">{tr("Loading…", "Cargando…")}</div>;

  const items = more ? [...data.items, ...more.items] : data.items;
  const next = more ? more.next : data.next;
  const loadMore = async () => {
    if (!next || busy) return;
    setBusy(true);
    setMoreError(null);
    try {
      const page = await api<SessionTimelineData>(`${url}?afterTs=${next.ts}&afterKey=${encodeURIComponent(next.key)}`);
      setMore((m) => ({ items: [...(m?.items ?? []), ...page.items], next: page.next }));
    } catch (err) {
      setMoreError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  const { counts, session } = data;
  return (
    <div className={`stack${loading ? " loading" : ""}`}>
      <div className="row">{back}</div>
      <section className="card stack">
        <h2>
          {tr("Session", "Sesión")} <code className="small">{sessionId}</code>
        </h2>
        <dl className="kv">
          <dt>{tr("User", "Usuario")}</dt>
          <dd>{userKey}</dd>
          <dt>{tr("From", "Desde")}</dt>
          <dd>{date(data.window.from)}</dd>
          <dt>{tr("To", "Hasta")}</dt>
          <dd>{date(data.window.to)}</dd>
          <dt>{tr("Length", "Duración")}</dt>
          <dd>{seconds((data.window.to - data.window.from) / 1000)}</dd>
          {session && (
            <>
              <dt>{tr("Platform", "Plataforma")}</dt>
              <dd>{session.platform ?? "—"}</dd>
              <dt>{tr("Version", "Versión")}</dt>
              <dd>{session.appVersion ?? "—"}</dd>
            </>
          )}
          <dt>{tr("Items", "Elementos")}</dt>
          <dd>
            {int(counts.total)} · {int(counts.screen)} {tr("screens", "pantallas")} · {int(counts.track)}{" "}
            {tr("events", "eventos")} · {int(counts.error)} {tr("errors", "errores")} · {int(counts.crash)} crashes ·{" "}
            {int(counts.perf)} {tr("performance samples", "mediciones de rendimiento")} · {int(counts.feedback)} feedback
          </dd>
        </dl>
        {!session && (
          <p className="muted small">
            {tr(
              "The stored session summary belongs to someone who signed in later on this device, so only this user’s own activity is shown.",
              "El resumen guardado de la sesión pertenece a alguien que inició sesión después en este dispositivo, así que solo se muestra la actividad de este usuario.",
            )}
          </p>
        )}
        {data.detachedCrashes > 0 && (
          <div className="notice" role="note">
            {tr(
              `${int(data.detachedCrashes)} crash reports from this user arrived without a session during this time. SDKs send crashes on the next launch, detached on purpose, so they are not placed in this session. `,
              `${int(data.detachedCrashes)} crashes de este usuario llegaron sin sesión durante este tiempo. Los SDK los envían en el siguiente arranque, desvinculados a propósito, así que no se colocan en esta sesión. `,
            )}
            <a href={`#/apps/${appId}/errors`}>{tr("See errors", "Ver errores")}</a>
          </div>
        )}
      </section>
      <section className="card">
        <div className="card-head">
          <h2>{tr("Timeline", "Línea de tiempo")}</h2>
          <span className="sub">
            {tr(
              `${int(items.length)} of ${int(counts.total)}, oldest first`,
              `${int(items.length)} de ${int(counts.total)}, del más antiguo al más reciente`,
            )}
          </span>
        </div>
        <DataTable
          rows={items}
          onRowClick={(t) => {
            if ((t.kind === "error" || t.kind === "crash") && t.ref) go(`/apps/${appId}/errors/${t.ref}`);
            else if (t.kind === "feedback") go(`/apps/${appId}/feedback`);
          }}
          columns={[
            { key: "t", label: tr("Time", "Hora"), render: (t) => timeFmt.format(t.ts) },
            { key: "k", label: tr("Type", "Tipo"), render: (t) => <span className="badge">{KIND[t.kind] ?? t.kind}</span> },
            { key: "ti", label: tr("Details", "Detalle"), render: (t) => t.title },
            { key: "d", label: "", render: (t) => (t.detail ? <code className="muted small">{t.detail}</code> : null) },
          ]}
        />
        {moreError && <div className="error-box">{moreError}</div>}
        {next && (
          <div className="row">
            <button disabled={busy} onClick={() => void loadMore()}>
              {busy ? tr("Loading…", "Cargando…") : tr("Load more", "Cargar más")}
            </button>
          </div>
        )}
      </section>
    </div>
  );
};
