// The list of errors.
import { useState } from "react";
import type { TabProps } from "../../AppView.tsx";
import type { Issue, Overview, PayerAlert } from "../../api.ts";
import { QUIET_AFTER } from "../../attention.ts";
import { type Column, DataTable } from "../../charts.tsx";
import { CsvButton } from "../../CsvButton.tsx";
import { spanOf } from "../../csv.ts";
import { ago, counted, int, pct } from "../../format.ts";
import { useApi, usePrevious, useReleases } from "../../hooks.ts";
import { LevelIcon } from "../../level.tsx";
import { tr } from "../../locale.ts";
import { modulesOf } from "../../modules.ts";
import { type Channel, Recorder, RecorderTable } from "../../recorder.tsx";
import { Change, Loading, Section, useCompared, useSectionCounts } from "../../section.tsx";
import { crashNote, Failed, STATUS, WhoCounts } from "./who.tsx";

export const isList = <T,>(x: unknown): x is T[] => Array.isArray(x);
export const place = (culprit: string) => culprit.replace(/^at /, "");

const WhenItBreaks = ({ app, data, loading }: { app: TabProps["app"]; data: Overview; loading: boolean }) => {
  const { daily, kpis } = data;
  const days = daily.length;
  const releases = useReleases(app.id, days);
  const previous = usePrevious(app.id, days);
  const change = previous?.change.errors;
  useCompared(!!change);
  useSectionCounts({
    errors: {
      n: kpis.openIssues ?? 0,
      label: counted(kpis.openIssues, tr("open issue", "incidencia abierta"), tr("open issues", "incidencias abiertas")),
    },
    feedback: { n: kpis.newFeedback ?? 0, label: tr(`${int(kpis.newFeedback)} new`, `${int(kpis.newFeedback)} sin leer`) },
  });
  // Without sessions, "no crashed sessions" would read as good news that nobody measured.
  const sessions = modulesOf(app).includes("analytics") || kpis.sessions > 0;
  const channels: Channel[] = [
    ...(sessions
      ? [
          {
            name: tr("Crashed sessions", "Sesiones con cierre"),
            href: `#/apps/${app.id}/releases`,
            kind: "bars" as const,
            tone: "critical" as const,
            values: daily.map((d) => d.crashed),
            before: previous?.before.map((d) => d?.crashed ?? null),
            format: int,
            reading: int(daily.reduce((sum, d) => sum + d.crashed, 0)),
            note: crashNote(daily),
          },
        ]
      : []),
    {
      name: tr("All errors", "Todos los errores"),
      kind: "bars",
      values: daily.map((d) => d.errors),
      before: previous?.before.map((d) => d?.errors ?? null),
      format: int,
      reading: int(daily.reduce((sum, d) => sum + d.errors, 0)),
      change: <Change now={change?.now} before={change?.before} days={days} worse="up" />,
      note: tr("handled ones included", "incluidos los controlados"),
    },
  ];
  const dates = daily.map((d) => d.day);
  type Day = Overview["daily"][number];
  const columns: Column<Day>[] = [
    { key: "d", label: tr("Day", "Día"), render: (r) => r.day, value: (r) => r.day },
    { key: "e", label: tr("Errors", "Errores"), num: true, render: (r) => int(r.errors), value: (r) => r.errors },
    ...(sessions
      ? [
          {
            key: "c",
            label: tr("Sessions with crashes", "Sesiones con fallos"),
            num: true,
            render: (r: Day) => int(r.crashed),
            value: (r: Day) => r.crashed,
          },
        ]
      : []),
  ];
  return (
    <Section
      className={loading ? "loading" : undefined}
      title={tr("When it breaks", "Cuándo falla")}
      table={<RecorderTable days={dates} channels={channels} />}
      tools={
        <CsvButton
          report="errors"
          title={tr("Errors", "Errores")}
          columns={columns}
          rows={daily}
          range={spanOf(daily)}
          disabled={loading}
        />
      }
    >
      <Recorder
        days={dates}
        channels={channels}
        releases={releases.flags}
        label={
          sessions
            ? tr("Crashed sessions and errors per day", "Sesiones con cierre y errores por día")
            : tr("Errors per day", "Errores por día")
        }
      />
    </Section>
  );
};

/** "3.1.0 to 3.2.1": the first and the last version that sent it. */
const seenIn = (i: Issue) =>
  i.first_release && i.last_release && i.first_release !== i.last_release
    ? tr(`${i.first_release} to ${i.last_release}`, `${i.first_release} a ${i.last_release}`)
    : (i.last_release ?? i.first_release ?? "—");

/** Open issues by whether they still happen. Closed ones go apart: "happening now" would not be true of them. */
const groupIssues = (issues: Issue[], now: number) => {
  const open = issues.filter((i) => i.status === "open" || i.status === "regressed");
  const quiet = (i: Issue) => now - i.last_seen > QUIET_AFTER;
  return [
    { title: tr("Happening now", "Ocurren ahora"), rows: open.filter((i) => !quiet(i)) },
    { title: tr("Quiet for 7 days or more", "Sin ocurrir desde hace 7 días o más"), rows: open.filter(quiet) },
    { title: tr("Resolved or ignored", "Resueltas o ignoradas"), rows: issues.filter((i) => !open.includes(i)) },
  ].filter((group) => group.rows.length > 0);
};

const PayerLine = ({ appId, alert: a }: { appId: string; alert: PayerAlert }) => (
  <li>
    <a href={`#/apps/${appId}/errors/${a.id}`}>
      <strong>{a.type}</strong>:{" "}
      {a.activeSubscribers !== undefined && (
        <>
          {int(a.activeSubscribers)} {tr("active subscribers", "suscriptores activos")},{" "}
        </>
      )}
      {int(a.buyers ?? a.users)} {tr("buyers", "compradores")}
      {a.identifiedShare !== undefined && a.identifiedShare !== null && a.identifiedShare < 1 && (
        <>
          , {pct(a.identifiedShare)} {tr("of events identified", "de eventos identificados")}
        </>
      )}
    </a>
  </li>
);

const Issues = ({ app, days }: { app: TabProps["app"]; days: number }) => {
  const [status, setStatus] = useState("");
  const { data, error, loading, reload } = useApi<Issue[]>(
    `/api/apps/${app.id}/issues?days=${days}${status ? `&status=${status}` : ""}`,
  );
  const alerts = useApi<PayerAlert[]>(
    modulesOf(app).includes("revenue") ? `/api/apps/${app.id}/payer-alerts?days=${days}` : null,
  );
  const payers = isList<PayerAlert>(alerts.data) ? alerts.data : [];
  const reach = new Map(payers.map((p) => [p.id, p.activeSubscribers]));
  const issues = data ?? [];
  const unlisted = data ? payers.filter((p) => !issues.some((i) => i.id === p.id)) : [];
  const identified = payers.reduce((sum, p) => sum + (p.identifiedEvents ?? 0), 0);
  const events = payers.reduce((sum, p) => sum + (p.events ?? 0), 0);
  const columns: Column<Issue>[] = [
    {
      key: "issue",
      label: tr("Issue", "Incidencia"),
      render: (i) => (
        <div className="issue-cell">
          <a className="go" href={`#/apps/${app.id}/errors/${i.id}`}>
            {i.type}
          </a>{" "}
          {i.status === "regressed" ? (
            <span className="status act">
              <LevelIcon level="act" size={12} />
              {STATUS.regressed}
            </span>
          ) : (
            i.status !== "open" && <span className="muted">{STATUS[i.status] ?? i.status}</span>
          )}
          <p>{i.message.slice(0, 140)}</p>
          {i.culprit && <code className="muted">{place(i.culprit)}</code>}
        </div>
      ),
    },
    ...(issues.some((i) => reach.get(i.id) !== undefined)
      ? [
          {
            key: "subscribers",
            label: tr("Active subscribers", "Suscriptores activos"),
            num: true,
            // The answer only names the five issues that reach most of them, so the others are unknown, not zero.
            render: (i: Issue) => <strong>{int(reach.get(i.id))}</strong>,
          },
        ]
      : []),
    { key: "users", label: tr("Users", "Usuarios"), num: true, render: (i) => int(i.users) },
    { key: "events", label: tr("Events", "Eventos"), num: true, render: (i) => int(i.events) },
    { key: "crashes", label: tr("Crashes", "Cierres"), num: true, render: (i) => int(i.fatal) },
    { key: "in", label: tr("Seen in", "Visto en"), num: true, render: seenIn },
    { key: "last", label: tr("Last seen", "Última vez"), num: true, render: (i) => ago(i.last_seen) },
  ];
  return (
    <Section
      title={tr("Issues", "Incidencias")}
      note={tr("Sorted by crashes, then people affected", "Por cierres de la app y después por personas afectadas")}
      tools={
        <select value={status} onChange={(e) => setStatus(e.target.value)} aria-label={tr("Status", "Estado")}>
          <option value="">{tr("All statuses", "Todos los estados")}</option>
          {Object.entries(STATUS).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
      }
    >
      <div className={`issue-groups${loading && data ? " loading" : ""}`}>
        {error ? (
          <Failed error={error} retry={reload} />
        ) : !data ? (
          <Loading rows={3} height={76} />
        ) : issues.length === 0 ? (
          status ? (
            <div className="empty">
              <p>
                {tr(
                  `No issue in this period is ${(STATUS[status] ?? status).toLowerCase()}.`,
                  `Ninguna incidencia de este periodo tiene el estado «${STATUS[status] ?? status}».`,
                )}
              </p>
              <button type="button" className="more" onClick={() => setStatus("")}>
                {tr("Clear filters", "Quitar filtros")}
              </button>
            </div>
          ) : (
            <div className="empty">
              <h3>{tr("No errors in this period", "Sin errores en este periodo")}</h3>
              <p>
                {tr(
                  "Crashes and errors that the SDK reports are grouped here, with the people and releases they reach.",
                  "Aquí se agrupan los cierres y errores que envía el SDK, con las personas y versiones a las que llegan.",
                )}
              </p>
            </div>
          )
        ) : (
          groupIssues(issues, Date.now()).map((group) => (
            <div className="issue-group" key={group.title}>
              <h3>{group.title}</h3>
              <DataTable rows={group.rows} columns={columns} limit={10} />
            </div>
          ))
        )}
        {unlisted.length > 0 && (
          <div className="unlisted">
            <h3>
              {tr("Also reaching paying users, outside this list", "También afectan a clientes de pago, fuera de esta lista")}
            </h3>
            <ul>
              {unlisted.map((a) => (
                <PayerLine key={a.id} appId={app.id} alert={a} />
              ))}
            </ul>
          </div>
        )}
        {payers.length > 0 && (
          <WhoCounts>
            {events > 0 &&
              tr(
                `In the issues that reach buyers, ${pct(identified / events)} of events carry one.`,
                `En las incidencias que llegan a compradores, lo tienen el ${pct(identified / events)} de los eventos.`,
              )}
          </WhoCounts>
        )}
      </div>
    </Section>
  );
};

export const List = ({ app, days }: { app: TabProps["app"]; days: number }) => {
  const overview = useApi<Overview>(`/api/apps/${app.id}/overview?days=${days}`);
  const drawable = isList(overview.data?.daily) && overview.data.daily.length > 0;
  return (
    <div className="stack">
      {overview.data && drawable && !overview.error ? (
        <WhenItBreaks app={app} data={overview.data} loading={overview.loading} />
      ) : (
        (overview.error || !overview.data) && (
          <Section title={tr("When it breaks", "Cuándo falla")}>
            {overview.error ? <Failed error={overview.error} retry={overview.reload} /> : <Loading rows={2} height={88} />}
          </Section>
        )
      )}
      <Issues app={app} days={days} />
    </div>
  );
};
