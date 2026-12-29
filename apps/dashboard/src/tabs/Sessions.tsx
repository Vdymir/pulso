import "../styles/explore.css";
import {
  CircleAlert,
  CreditCard,
  Gauge,
  type LucideIcon,
  MessageSquare,
  MousePointerClick,
  OctagonX,
  Smartphone,
} from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { api } from "../api.ts";
import { DataTable } from "../charts.tsx";
import { ago, counted, date, int, platformName, seconds } from "../format.ts";
import { go, useApi } from "../hooks.ts";
import { Level, LevelIcon } from "../level.tsx";
import { locale, tr } from "../locale.ts";
import { Facts, Loading, Section } from "../section.tsx";
import { traceLink } from "./services/backend-text.ts";

export type SessionItemKind = "track" | "screen" | "error" | "crash" | "perf" | "feedback";

export interface SessionItem {
  key: string;
  ts: number;
  kind: SessionItemKind;
  title: string;
  detail: string | null;
  ref: string | null;
  /** Of a request that a backend may have continued. */
  traceId?: string;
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

/**
 * Dashboard path of everything about one user. "users/cohorts" is the list of cohorts, so a user whose ID is "cohorts"
 * is reached through their sessions.
 */
export const userPath = (appId: string, userKey: string) =>
  `/apps/${appId}/users/${encodeURIComponent(userKey)}${userKey === "cohorts" ? "/sessions" : ""}`;

/** Dashboard path of one session of one user. Both IDs are single encoded segments. */
export const sessionPath = (appId: string, userKey: string, sessionId: string) =>
  `/apps/${appId}/users/${encodeURIComponent(userKey)}/sessions/${encodeURIComponent(sessionId)}`;

/** Whole seconds that have passed, as on the rows of a session. Rounding would count one that has not. */
const lengthOf = (ms: number) => seconds(Math.floor(ms / 1000));

const base = (appId: string, userKey: string) =>
  `/api/apps/${encodeURIComponent(appId)}/users/${encodeURIComponent(userKey)}/sessions`;

const device = (platform: string | null, version: string | null) =>
  platform || version ? [platform && platformName(platform), version].filter(Boolean).join(" ") : "—";

// ───────── What happened, as rows ─────────

const KINDS: Record<string, { label: string; Icon: LucideIcon }> = {
  track: { label: tr("Event", "Evento"), Icon: MousePointerClick },
  screen: { label: tr("Screen", "Pantalla"), Icon: Smartphone },
  error: { label: "Error", Icon: CircleAlert },
  crash: { label: tr("Crash", "Cierre"), Icon: OctagonX },
  perf: { label: tr("Performance", "Rendimiento"), Icon: Gauge },
  feedback: { label: "Feedback", Icon: MessageSquare },
  revenue: { label: tr("Purchase", "Compra"), Icon: CreditCard },
};

export interface FeedRow {
  key: string;
  time: string;
  kind: string;
  title: string;
  detail?: ReactNode;
  /** Where the title leads, such as the issue of a crash. */
  href?: string;
  /** A link at the end of the row. */
  more?: ReactNode;
}

/** Things that happened, one per row: when, what kind, what it was. */
export const Feed = ({ rows, label }: { rows: FeedRow[]; label?: string }) => (
  <ol className="feed" aria-label={label}>
    {rows.map((row) => {
      const kind = KINDS[row.kind];
      return (
        <li key={row.key} className={row.kind === "crash" ? "crash" : undefined}>
          <time>{row.time}</time>
          <span className="feed-kind">
            {kind && <kind.Icon size={14} aria-hidden="true" />}
            {kind?.label ?? row.kind}
          </span>
          <span className="feed-text">
            {row.href ? (
              <a className="go" href={row.href}>
                {row.title}
              </a>
            ) : (
              <span>{row.title}</span>
            )}
            {row.detail}
          </span>
          {row.more}
        </li>
      );
    })}
  </ol>
);

/** The properties of an event, as sent. A measurement is rounded: "1802.5142197136697 ms" says no more than "1,803 ms". */
export const Sent = ({ props }: { props: string | null }) => {
  const measured = /^(\d+\.\d+) ms$/.exec(props ?? "");
  return props && props !== "{}" ? (
    <code className="explore-detail">{measured ? `${int(Math.round(Number(measured[1])))} ms` : props}</code>
  ) : null;
};

// ───────── Sessions of a user ─────────

const DAY = 86_400_000;
const STRIP_DAYS = 30;

/** Where a session falls in the last 30 days, from 0 to 1, or null when it is older. */
export const stripPosition = (startedAt: number, now: number) => {
  const at = 1 - (now - startedAt) / (STRIP_DAYS * DAY);
  return at < 0 ? null : Math.min(1, at);
};

/** One mark per session over the last 30 days: the rhythm of someone's visits, and where they went wrong. */
const Strip = ({ sessions, now }: { sessions: UserSessions["sessions"]; now: number }) => {
  const marks = sessions.flatMap((s) => {
    const at = stripPosition(s.startedAt, now);
    return at === null ? [] : { id: s.id, at, crashed: s.crashed };
  });
  const crashed = marks.filter((m) => m.crashed).length;
  const day = (back: number) => new Date(now - back * DAY).toLocaleDateString(locale, { day: "numeric", month: "short" });
  const total = counted(marks.length, tr("session", "sesión"), tr("sessions", "sesiones"));
  return (
    <figure className="strip">
      <figcaption>
        {tr(`${total} in the last ${STRIP_DAYS} days`, `${total} en los últimos ${STRIP_DAYS} días`)}
        {crashed > 0 && (
          <span className="status act">
            <LevelIcon level="act" />
            {tr(`${int(crashed)} with a crash`, `${int(crashed)} con cierre inesperado`)}
          </span>
        )}
      </figcaption>
      <div className="strip-track" aria-hidden="true">
        {marks.map((m) => (
          <span key={m.id} className={m.crashed ? "crash" : undefined} style={{ left: `${m.at * 100}%` }} />
        ))}
      </div>
      <div className="strip-axis" aria-hidden="true">
        <span>{day(STRIP_DAYS)}</span>
        <span>{day(STRIP_DAYS / 2)}</span>
        <span>{tr("Today", "Hoy")}</span>
      </div>
    </figure>
  );
};

/** The user's latest sessions; each row opens its timeline. */
export const RecentSessions = ({ appId, userKey }: { appId: string; userKey: string }) => {
  const { data, error } = useApi<UserSessions>(`${base(appId, userKey)}?limit=100`);
  return (
    <Section
      title={tr("Recent sessions", "Sesiones recientes")}
      note={
        data?.truncated
          ? tr(`The newest ${data.sessions.length}`, `Las ${data.sessions.length} más recientes`)
          : tr("Newest first", "De la más reciente a la más antigua")
      }
    >
      {error && <div className="error-box">{error}</div>}
      {!data && !error && <Loading rows={4} />}
      {data?.sessions.length === 0 && (
        <p className="empty">{tr("No sessions from this user.", "No hay sesiones de este usuario.")}</p>
      )}
      {data && data.sessions.length > 0 && (
        <>
          <Strip sessions={data.sessions} now={Date.now()} />
          <DataTable
            rows={data.sessions}
            limit={10}
            onRowClick={(s) => go(sessionPath(appId, userKey, s.id))}
            columns={[
              {
                key: "s",
                label: tr("Started", "Inicio"),
                render: (s) => (
                  <a className="go" href={`#${sessionPath(appId, userKey, s.id)}`} onClick={(e) => e.stopPropagation()}>
                    {date(s.startedAt)}
                  </a>
                ),
              },
              {
                key: "c",
                label: tr("Result", "Resultado"),
                render: (s) =>
                  s.crashed ? (
                    <Level level="act">{tr("Crashed", "Con cierre")}</Level>
                  ) : (
                    <span className="muted">{tr("No crash", "Sin cierre")}</span>
                  ),
              },
              {
                key: "d",
                label: tr("Length", "Duración"),
                num: true,
                render: (s) => lengthOf(s.lastSeen - s.startedAt),
              },
              { key: "n", label: tr("Items", "Elementos"), num: true, render: (s) => int(s.items) },
              { key: "p", label: tr("Device", "Dispositivo"), num: true, render: (s) => device(s.platform, s.appVersion) },
            ]}
          />
        </>
      )}
    </Section>
  );
};

// ───────── One session ─────────

/** Time since the session started, as on a stopwatch: "0:05", "12:40", "1:02:03". */
export const sinceStart = (ms: number) => {
  const total = Math.max(0, Math.floor(ms / 1000));
  const two = (n: number) => String(n).padStart(2, "0");
  const minutes = Math.floor(total / 60);
  return minutes < 60 ? `${minutes}:${two(total % 60)}` : `${Math.floor(minutes / 60)}:${two(minutes % 60)}:${two(total % 60)}`;
};

/**
 * One session of one user, oldest first. Only the user's own rows are shown, detached crashes are
 * counted apart and never placed in the session, and further pages load on demand.
 */
export const SessionTimeline = ({
  appId,
  userKey,
  sessionId,
  search,
}: {
  appId: string;
  userKey: string;
  sessionId: string;
  /** A way to look for the user when the session cannot be shown. */
  search: ReactNode;
}) => {
  const url = `${base(appId, userKey)}/${encodeURIComponent(sessionId)}`;
  const { data, error, loading, reload } = useApi<SessionTimelineData>(url);
  const [more, setMore] = useState<{ items: SessionItem[]; next: SessionTimelineData["next"] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);
  useEffect(() => {
    setMore(null);
    setMoreError(null);
  }, [url]);

  if (error)
    return (
      <div className="stack">
        <div className="error-box" role="alert">
          {error}{" "}
          <button type="button" onClick={reload}>
            {tr("Retry", "Reintentar")}
          </button>
        </div>
        {search}
      </div>
    );
  if (!data || data.sessionId !== sessionId || data.userKey !== userKey) return <Loading rows={10} />;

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
  const { counts, session, window: span } = data;
  const crashed = session?.crashed || counts.crash > 0;
  const crash = items.find((item) => item.kind === "crash");
  const length = lengthOf(span.to - span.from);
  // A session can go on after a crash, for example when the app starts again, so its length is not when it crashed.
  const result = crash
    ? tr(
        `Crashed after ${lengthOf(crash.ts - span.from)}. The session lasted ${length}.`,
        `Se cerró tras ${lengthOf(crash.ts - span.from)}. La sesión duró ${length}.`,
      )
    : tr(`Had a crash. The session lasted ${length}.`, `Tuvo un cierre inesperado. La sesión duró ${length}.`);
  return (
    <div className={`stack${loading ? " loading" : ""}`}>
      <div className="explore-intro">
        <a className="explore-back" href={`#${userPath(appId, userKey)}`}>
          {tr("← All about this user", "← Todo sobre este usuario")}
        </a>
        <h2 className="explore-title">
          {tr("Session of", "Sesión del")} {date(span.from)}
        </h2>
        <p className="explore-lead">
          {crashed ? (
            <Level level="act">{result}</Level>
          ) : (
            tr(`Lasted ${length}, without crashes.`, `Duró ${length}, sin cierres inesperados.`)
          )}
        </p>
        <p className="sub">
          <code>{userKey}</code>
          {session && <>, {device(session.platform, session.appVersion)}</>}. {tr("Session", "Sesión")} <code>{sessionId}</code>
        </p>
      </div>
      {!session && (
        <p className="muted small explore-prose">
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
            `${int(data.detachedCrashes)} informes de cierre de este usuario llegaron sin sesión durante este tiempo. Los SDK los envían en el siguiente arranque, desvinculados a propósito, así que no se colocan en esta sesión. `,
          )}
          <a href={`#/apps/${appId}/errors`}>{tr("See errors", "Ver errores")}</a>
        </div>
      )}
      <Section
        title={tr("Timeline", "Cronología")}
        note={tr(
          `${int(items.length)} of ${int(counts.total)}, oldest first`,
          `${int(items.length)} de ${int(counts.total)}, del más antiguo al más reciente`,
        )}
      >
        <Feed
          rows={items.map((t) => ({
            key: t.key,
            time: sinceStart(t.ts - span.from),
            kind: t.kind,
            title: t.title,
            detail: <Sent props={t.detail} />,
            href:
              (t.kind === "error" || t.kind === "crash") && t.ref
                ? `#/apps/${appId}/errors/${encodeURIComponent(t.ref)}`
                : t.kind === "feedback"
                  ? `#/apps/${appId}/feedback`
                  : t.traceId
                    ? traceLink(appId, t.traceId)
                    : undefined,
          }))}
        />
        {moreError && (
          <div className="error-box" role="alert">
            {moreError}
          </div>
        )}
        {next && (
          <button type="button" className="feed-more" aria-disabled={busy} onClick={() => void loadMore()}>
            {busy ? tr("Loading…", "Cargando…") : tr("Load more", "Cargar más")}
          </button>
        )}
      </Section>
      <Section title={tr("In this session", "En esta sesión")}>
        <Facts
          items={[
            { label: tr("Started", "Inicio"), value: date(span.from) },
            { label: tr("Last activity", "Última actividad"), value: `${date(span.to)} (${ago(span.to)})` },
            { label: tr("Screens", "Pantallas"), value: int(counts.screen) },
            { label: tr("Events", "Eventos"), value: int(counts.track) },
            { label: tr("Errors", "Errores"), value: int(counts.error) },
            { label: tr("Crashes", "Cierres"), value: int(counts.crash) },
            { label: tr("Performance samples", "Mediciones de rendimiento"), value: int(counts.perf) },
            { label: "Feedback", value: int(counts.feedback) },
          ]}
        />
      </Section>
    </div>
  );
};
