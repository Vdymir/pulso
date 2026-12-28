// The audit log, grouped by day.
import { useEffect, useRef, useState } from "react";
import type { AppInfo, AuditEntry } from "../api.ts";
import { ago } from "../format.ts";
import { useApi } from "../hooks.ts";
import { locale, tr } from "../locale.ts";
import { LevelIcon } from "../level.tsx";
import { Loading, Section } from "../section.tsx";
import { describeEntry, str, word } from "./describe-entry.ts";
import { fullDate } from "./text.ts";
import { CATEGORIES, useAuditFeed } from "./use-audit-feed.ts";
import { clock } from "../preferences.ts";

const ACTOR_KINDS: Record<string, string> = {
  owner: tr("admin token", "token de administrador"),
  member: tr("member", "miembro"),
  token: tr("API token", "token de API"),
};

const Who = ({ entry }: { entry: AuditEntry }) => {
  const actor = entry.actor;
  // Pulso does these by itself: deliveries that fail, and the pauses that a policy allows.
  if (!actor && ["alert.failed", "ota.rollout.auto_pause"].includes(entry.action)) return <strong>Pulso</strong>;
  if (!actor) return <span>{tr("Unknown", "Desconocido")}</span>;
  const kind = word(ACTOR_KINDS, actor.kind);
  const name = actor.kind === "owner" ? tr("Owner", "Propietario") : (actor.name ?? actor.id ?? kind);
  return (
    <span>
      <strong>{name}</strong> ({kind}
      {actor.via === "bearer" ? `, ${tr("via API", "vía API")}` : ""})
    </span>
  );
};

const DAY = 86_400_000;
/** "Today", "Yesterday" or the date, in the reader's time zone. */
export const dayOf = (ts: number, now = Date.now()) => {
  const start = (t: number) => new Date(t).setHours(0, 0, 0, 0);
  // Rounded, because a day has 23 or 25 hours when the clock changes.
  const days = Math.round((start(now) - start(ts)) / DAY);
  if (days <= 0) return tr("Today", "Hoy");
  if (days === 1) return tr("Yesterday", "Ayer");
  return new Date(ts).toLocaleDateString(locale, { dateStyle: "full" });
};

const Entry = ({ entry, appName }: { entry: AuditEntry; appName: (id: string) => string | null }) => {
  const alert = ["auth.login_failed", "auth.password_failed", "access.denied"].includes(entry.action);
  const app = entry.appId
    ? (appName(entry.appId) ?? (entry.action === "app.delete" ? str(entry.details?.name) : null) ?? entry.appId)
    : null;
  return (
    <div className="set-entry">
      <time className="sub" dateTime={new Date(entry.at).toISOString()} title={fullDate(entry.at)}>
        {Date.now() - entry.at < DAY
          ? ago(entry.at)
          : new Date(entry.at).toLocaleTimeString(locale, { timeStyle: "short", ...clock() })}
        <span className="visually-hidden">, {fullDate(entry.at)}</span>
      </time>
      <p className="audit-text">
        {alert && <LevelIcon level="watch" size={12} />}
        {describeEntry(entry, appName)}
      </p>
      <p className="sub">
        <Who entry={entry} />
        {app && (
          <>
            {" · "}
            <span>
              <span className="visually-hidden">{tr("App:", "App:")} </span>
              {app}
            </span>
          </>
        )}
        {entry.client && (
          <>
            {" · "}
            <span>{tr(`from ${entry.client}`, `desde ${entry.client}`)}</span>
          </>
        )}
      </p>
    </div>
  );
};

export const ActivityLog = ({ initialCategory }: { initialCategory: string | undefined }) => {
  const [category, setCategory] = useState(
    CATEGORIES.some((c) => c.id === initialCategory) ? (initialCategory as string) : "all",
  );
  const [appId, setAppId] = useState("");
  const { data: apps } = useApi<AppInfo[]>("/api/apps");
  const feed = useAuditFeed(category, appId);
  const firstNew = useRef<HTMLLIElement>(null);
  const appName = (id: string) => apps?.find((a) => a.id === id)?.name ?? null;

  useEffect(() => {
    // "Load more" may disappear once everything is loaded: keep keyboard users on the new entries.
    if (feed.firstNew !== null) firstNew.current?.focus();
  }, [feed.firstNew]);

  return (
    <Section
      id="security-activity"
      title={tr("Activity log", "Registro de actividad")}
      note={tr(
        "Who changed what and from where, newest first. Entries are kept for one year.",
        "Quién cambió qué y desde dónde, de lo más reciente a lo más antiguo. Se conserva un año.",
      )}
      tools={
        <>
          <span className="set-filters">
            <select value={category} aria-label={tr("Category", "Categoría")} onChange={(e) => setCategory(e.target.value)}>
              {CATEGORIES.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </select>
            <select value={appId} aria-label="App" onChange={(e) => setAppId(e.target.value)}>
              <option value="">{tr("All apps", "Todas las apps")}</option>
              {(apps ?? []).map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </span>
          <button type="button" aria-disabled={feed.loading || undefined} onClick={feed.refresh}>
            {tr("Refresh", "Actualizar")}
          </button>
        </>
      }
    >
      <p className="visually-hidden" role="status">
        {feed.loading ? tr("Loading activity…", "Cargando actividad…") : feed.announcement}
      </p>
      {feed.error && (
        <div className="error-box" role="alert">
          {feed.error}
        </div>
      )}
      {feed.entries.length === 0 ? (
        feed.loading ? (
          <Loading />
        ) : (
          !feed.error && (
            <p className="empty">
              {category === "all" && !appId
                ? tr("No activity recorded yet.", "Aún no hay actividad registrada.")
                : tr("No activity matches these filters.", "Ninguna actividad coincide con estos filtros.")}
            </p>
          )
        )
      ) : (
        <ol className={`set-log${feed.loading ? " loading" : ""}`} aria-label={tr("Activity", "Actividad")}>
          {feed.entries.map((entry, i) => {
            const day = dayOf(entry.at);
            const before = feed.entries[i - 1];
            const isNew = i === feed.firstNew;
            return (
              <li key={entry.id} ref={isNew ? firstNew : undefined} tabIndex={isNew ? -1 : undefined}>
                {(!before || dayOf(before.at) !== day) && <h3>{day}</h3>}
                <Entry entry={entry} appName={appName} />
              </li>
            );
          })}
        </ol>
      )}
      {feed.more && (
        <button
          type="button"
          className="more"
          aria-disabled={feed.loading || undefined}
          onClick={() => {
            if (!feed.loading) feed.loadMore();
          }}
        >
          {feed.error ? tr("Try again", "Reintentar") : tr("Load more", "Cargar más")}
        </button>
      )}
    </Section>
  );
};
