import "../styles/explore.css";
import { Download } from "lucide-react";
import { useState } from "react";
import { api, apiDownload, type CohortDefinition, type CohortMembership, type UserTimeline } from "../api.ts";
import type { TabProps } from "../AppView.tsx";
import { DataTable } from "../charts.tsx";
import { ago, counted, date, int, list, money, platformName } from "../format.ts";
import { go, useApi, useExtra } from "../hooks.ts";
import { LevelIcon } from "../level.tsx";
import { locale, tr } from "../locale.ts";
import { Facts, Loading, Readings, Section, Tabs } from "../section.tsx";
import { useAccess } from "../session.tsx";
import { CohortLinks, CohortList, CohortPage } from "./Cohorts.tsx";
import { Feed, RecentSessions, Sent, sessionPath, SessionTimeline, userPath } from "./Sessions.tsx";
import { clock } from "../preferences.ts";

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
        <div className="error-box user-export-error" role="alert">
          {error}
        </div>
      )}
    </>
  );
};

/** Finds a user by their exact ID, which is the only way the server can look one up. */
const UserSearch = ({ appId, initial = "" }: { appId: string; initial?: string }) => {
  const [value, setValue] = useState(initial);
  return (
    <form
      className="explore-toolbar"
      onSubmit={(e) => {
        e.preventDefault();
        if (value.trim()) go(userPath(appId, value.trim()));
      }}
    >
      <label className="field user-search">
        <span>{tr("Find a user by ID", "Busca un usuario por su ID")}</span>
        <input
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder={tr("userId or anon:<id>", "userId o anon:<id>")}
        />
      </label>
      <button type="submit" className="primary">
        {tr("Open user", "Abrir usuario")}
      </button>
    </form>
  );
};

/**
 * Users: people and saved cohorts as two tabs, a user at /users/:userKey, and cohorts at
 * /users/cohorts/:cohortId[/edit]. Reserve deeper user session paths even when the user ID is "cohorts".
 */
export const UsersTab = ({ app, sub }: TabProps) => {
  const [first, second, third] = sub;
  if (first === "cohorts" && second && second !== "sessions")
    return <CohortPage key={sub.slice(1).join("/")} appId={app.id} cohortId={second} editing={third === "edit"} />;
  if (first && !(first === "cohorts" && !second)) {
    // /users/:userKey/sessions/:sessionId opens one session of the user instead of their whole timeline.
    if (second === "sessions" && third)
      return (
        <SessionTimeline
          key={`${first}/${third}`}
          appId={app.id}
          userKey={first}
          sessionId={third}
          search={<UserSearch appId={app.id} initial={first} />}
        />
      );
    return <UserPage key={first} appId={app.id} userKey={first} />;
  }
  return (
    <div className="stack">
      <Tabs
        label={tr("Users", "Usuarios")}
        current={first ? "cohorts" : "people"}
        items={[
          { id: "people", label: tr("People", "Personas"), href: `#/apps/${app.id}/users` },
          { id: "cohorts", label: tr("Cohorts", "Cohortes"), href: `#/apps/${app.id}/users/cohorts` },
        ]}
      />
      {first ? <CohortList appId={app.id} /> : <People appId={app.id} />}
    </div>
  );
};

/** Everyone with a session in the last 30 days: first seen within a year, or before it. */
const RECENT: CohortDefinition = {
  match: "any",
  activeDays: 30,
  conditions: [
    { type: "first_seen", op: "within", days: 365 },
    { type: "first_seen", op: "before", days: 365 },
  ],
};
const isMembership = (x: unknown): x is CohortMembership => Array.isArray((x as CohortMembership | null)?.members);

const People = ({ appId }: { appId: string }) => {
  // There is no list of users to ask for, but a cohort of everyone answers with the people seen last.
  const recent = useExtra(`/api/apps/${encodeURIComponent(appId)}/cohorts/preview`, isMembership, {
    definition: RECENT,
    limit: 50,
  });
  const members = recent.data?.members ?? [];
  return (
    <>
      <UserSearch appId={appId} />
      <div className="cols wide-left">
        <Section
          title={tr("Seen lately", "Vistos hace poco")}
          note={
            recent.data &&
            tr(
              `${counted(recent.data.size, "user", "users")} in the last 30 days, the latest first`,
              `${counted(recent.data.size, "usuario", "usuarios")} en los últimos 30 días, del más reciente al más antiguo`,
            )
          }
        >
          {!recent.settled ? (
            <Loading rows={10} />
          ) : members.length === 0 ? (
            <p className="empty">
              {tr(
                "Find a user to see their sessions, events, errors, purchases and feedback.",
                "Busca un usuario para ver sus sesiones, eventos, errores, compras y feedback.",
              )}
            </p>
          ) : (
            <DataTable
              rows={members}
              limit={10}
              columns={[
                {
                  key: "u",
                  label: tr("User", "Usuario"),
                  render: (m) => (
                    <a className="go" href={`#${userPath(appId, m.userKey)}`}>
                      <code>{m.userKey}</code>
                    </a>
                  ),
                },
                { key: "l", label: tr("Last seen", "Última vez"), num: true, render: (m) => ago(m.lastSeen) },
                { key: "s", label: tr("Sessions", "Sesiones"), num: true, render: (m) => int(m.sessions) },
                { key: "f", label: tr("First seen", "Primera vez"), num: true, render: (m) => ago(m.firstSeen) },
              ]}
            />
          )}
        </Section>
        <CohortLinks appId={appId} />
      </div>
    </>
  );
};

// ───────── One user ─────────

type Subscription = UserTimeline["subscriptions"][number];

/** What someone pays for and how it stands, in words. Only a failed payment needs attention. */
export const subscriptionText = (s: Subscription) => {
  const product = s.productId ?? tr("a subscription", "una suscripción");
  const until = s.expiresAt ? new Date(s.expiresAt).toLocaleDateString(locale, { dateStyle: "medium" }) : null;
  switch (s.status) {
    case "billing_issue":
      return tr(`The last payment of ${product} failed`, `Falló el último pago de ${product}`);
    case "trial":
      return until
        ? tr(`On a trial of ${product} until ${until}`, `En prueba de ${product} hasta el ${until}`)
        : tr(`On a trial of ${product}`, `En prueba de ${product}`);
    case "active":
      if (!until) return tr(`Has ${product}`, `Tiene ${product}`);
      return s.willRenew
        ? tr(`Subscribed to ${product}, renews on ${until}`, `Con suscripción a ${product}, se renueva el ${until}`)
        : tr(`Subscribed to ${product}, ends on ${until}`, `Con suscripción a ${product}, termina el ${until}`);
    case "expired":
      return until
        ? tr(`${product} ended on ${until}`, `${product} terminó el ${until}`)
        : tr(`${product} has ended`, `${product} ha terminado`);
    default:
      return `${product}: ${s.status}`;
  }
};

const STATUS: Record<string, string> = {
  active: tr("Active", "Activa"),
  trial: tr("Trial", "Prueba"),
  billing_issue: tr("Payment failed", "Pago fallido"),
  expired: tr("Ended", "Terminada"),
};

/** Consecutive rows of the same day in the reader's time zone, which is the one their times are shown in. */
export const byDay = <T extends { ts: number }>(rows: readonly T[]) => {
  const days: { day: string; rows: T[] }[] = [];
  for (const row of rows) {
    const day = new Date(row.ts).toDateString();
    const last = days.at(-1);
    if (last?.day === day) last.rows.push(row);
    else days.push({ day, rows: [row] });
  }
  return days;
};

const FIRST_ROWS = 40;

const Timeline = ({ appId, userKey, rows }: { appId: string; userKey: string; rows: UserTimeline["timeline"] }) => {
  const [shown, setShown] = useState(FIRST_ROWS);
  const left = rows.length - shown;
  const time = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", ...clock() });
  const heading = new Intl.DateTimeFormat(locale, { weekday: "long", day: "numeric", month: "long" });
  return (
    <Section
      title={tr("Timeline", "Cronología")}
      note={
        rows.length >= 300
          ? tr(
              "The last 300 things that happened, newest first",
              "Lo último que pasó, hasta 300, de lo más reciente a lo más antiguo",
            )
          : tr("Newest first", "De lo más reciente a lo más antiguo")
      }
    >
      {rows.length === 0 && <p className="empty">{tr("Nothing recorded yet.", "Todavía no hay nada registrado.")}</p>}
      {byDay(rows.slice(0, shown)).map(({ day, rows: happened }, d) => {
        const title = heading.format(happened[0]!.ts);
        return (
          <div className="feed-day" key={`${day}-${d}`}>
            <h3>{title}</h3>
            <Feed
              label={title}
              rows={happened.map((t, i) => ({
                key: String(i),
                time: time.format(t.ts),
                kind: t.kind,
                title: t.title,
                detail:
                  t.kind === "track" || t.kind === "screen" ? (
                    <Sent props={t.detail} />
                  ) : t.kind === "revenue" ? (
                    <span className="explore-detail">{money(Number(t.detail))}</span>
                  ) : null,
                href:
                  (t.kind === "error" || t.kind === "crash") && t.detail
                    ? `#/apps/${appId}/errors/${encodeURIComponent(t.detail)}`
                    : undefined,
                // Once per run of rows of the same session, so that a long session is not a column of equal links.
                more: t.session_id && t.session_id !== happened[i - 1]?.session_id && (
                  <a
                    className="feed-session"
                    href={`#${sessionPath(appId, userKey, t.session_id)}`}
                    title={tr("Open this session", "Abrir esta sesión")}
                  >
                    {tr("Session", "Sesión")}
                  </a>
                ),
              }))}
            />
          </div>
        );
      })}
      {left > 0 && (
        <button type="button" className="feed-more" onClick={() => setShown(shown + FIRST_ROWS)}>
          {tr(`Show ${Math.min(FIRST_ROWS, left)} more`, `Mostrar ${Math.min(FIRST_ROWS, left)} más`)}
        </button>
      )}
    </Section>
  );
};

const PersonalData = ({ appId, userKey, disabled }: { appId: string; userKey: string; disabled: boolean }) => {
  const remove = async () => {
    const typed = prompt(
      tr(
        "This will delete the user’s Pulso data, including associated revenue. Enter their ID to confirm.",
        "Se borrarán los datos de Pulso, incluidos ingresos asociados. Escribe el identificador para confirmar.",
      ),
    );
    if (typed !== userKey) return;
    try {
      await api(`/api/apps/${appId}/users/${encodeURIComponent(userKey)}`, { method: "DELETE", body: { confirm: userKey } });
      go(`/apps/${appId}/users`);
    } catch {
      alert(tr("Could not delete user data.", "No se pudo completar el borrado."));
    }
  };
  return (
    <Section
      title={tr("Personal data", "Datos personales")}
      note={tr(
        "For when someone asks for what you store about them, or to be forgotten",
        "Para cuando alguien pide lo que guardas sobre él o que lo olvides",
      )}
    >
      <div className="row">
        <ExportButton appId={appId} userKey={userKey} disabled={disabled} />
        <button type="button" className="quiet explore-danger" disabled={disabled} onClick={() => void remove()}>
          {tr("Delete this user’s data", "Borrar datos de este usuario")}
        </button>
      </div>
    </Section>
  );
};

const UserPage = ({ appId, userKey }: { appId: string; userKey: string }) => {
  const { can } = useAccess();
  const { data, error, loading, reload } = useApi<UserTimeline>(`/api/apps/${appId}/users/${encodeURIComponent(userKey)}`);
  const back = (
    <a className="explore-back" href={`#/apps/${appId}/users`}>
      {tr("← All users", "← Todos los usuarios")}
    </a>
  );
  if (error)
    return (
      <div className="stack">
        {back}
        <div className="error-box" role="alert">
          {error}{" "}
          <button type="button" onClick={reload}>
            {tr("Retry", "Reintentar")}
          </button>
        </div>
        <UserSearch appId={appId} initial={userKey} />
      </div>
    );
  if (!data)
    return (
      <div className="stack">
        {back}
        <Loading rows={8} />
      </div>
    );
  const { summary, subscriptions } = data;
  const traits = Object.entries(data.traits);
  // The one that says the most about them now.
  const current =
    subscriptions.find((s) => s.status === "billing_issue") ??
    subscriptions.find((s) => s.status === "active" || s.status === "trial") ??
    subscriptions[0];
  // The server answers for any ID, so an unknown one is a page without anything on it.
  if (summary.sessions === 0 && data.timeline.length === 0 && traits.length === 0)
    return (
      <div className="stack">
        <div className="explore-intro">
          {back}
          <h2 className="explore-title explore-code">{data.userKey}</h2>
          <p className="explore-lead">
            {tr(
              "Pulso has nothing with this ID. IDs must match exactly.",
              "Pulso no tiene nada con este ID. Tiene que coincidir exactamente.",
            )}
          </p>
        </div>
        <UserSearch appId={appId} initial={userKey} />
      </div>
    );
  const crashes = summary.crashes ?? 0;
  const platforms = (summary.platforms ?? "").split(",").filter(Boolean).map(platformName).join(", ");
  return (
    <div className={`stack${loading ? " loading" : ""}`}>
      <div className="explore-intro">
        {back}
        <h2 className="explore-title explore-code">{data.userKey}</h2>
        {current && (
          <p className={`explore-lead${current.status === "billing_issue" ? " status watch" : ""}`}>
            {current.status === "billing_issue" && <LevelIcon level="watch" />}
            {subscriptionText(current)}
          </p>
        )}
      </div>
      <Section title={tr("Since the first session", "Desde la primera sesión")}>
        <Readings
          items={[
            {
              label: tr("Sessions", "Sesiones"),
              value: int(summary.sessions),
              note:
                crashes > 0
                  ? tr(`${int(crashes)} with crashes`, `${int(crashes)} con cierre inesperado`)
                  : tr("none with crashes", "ninguna con cierre inesperado"),
            },
            { label: tr("Revenue (LTV)", "Ingresos (LTV)"), value: money(summary.ltv) },
            { label: tr("Last seen", "Última vez"), value: ago(summary.last_seen), note: date(summary.last_seen) },
            { label: tr("First seen", "Primera vez"), value: ago(summary.first_seen), note: date(summary.first_seen) },
          ]}
        />
        <div className="user-facts">
          <Facts
            items={[
              { label: tr("Platforms", "Plataformas"), value: platforms || "—" },
              { label: tr("Versions", "Versiones"), value: list(summary.versions) },
              ...traits.map(([label, v]) => ({ label, value: typeof v === "string" ? v : JSON.stringify(v) })),
            ]}
          />
        </div>
      </Section>
      <RecentSessions appId={appId} userKey={userKey} />
      {subscriptions.length > 0 && (
        <Section title={tr("Subscriptions", "Suscripciones")}>
          <DataTable
            rows={subscriptions}
            columns={[
              { key: "p", label: tr("Product", "Producto"), render: (s) => s.productId ?? "—" },
              { key: "s", label: tr("Status", "Estado"), render: (s) => STATUS[s.status] ?? s.status },
              { key: "r", label: tr("Renews", "Renueva"), render: (s) => (s.willRenew ? tr("Yes", "Sí") : "No") },
              { key: "e", label: tr("Expires", "Expira"), render: (s) => date(s.expiresAt) },
              { key: "pr", label: tr("Price", "Precio"), num: true, render: (s) => money(s.lastPrice) },
            ]}
          />
        </Section>
      )}
      <Timeline appId={appId} userKey={userKey} rows={data.timeline} />
      {can("manage") && <PersonalData appId={appId} userKey={userKey} disabled={loading || data.userKey !== userKey} />}
    </div>
  );
};
