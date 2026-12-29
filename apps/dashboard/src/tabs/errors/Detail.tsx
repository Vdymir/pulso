// One error: the verdict, where it happens and its latest event.
import { useEffect, useRef, useState } from "react";
import { type TabProps, UserLink } from "../../AppView.tsx";
import { api, type Issue, type IssueDetail, type PayerAlert } from "../../api.ts";
import { latestReleases, QUIET_AFTER } from "../../attention.ts";
import { BarList, type Column, DataTable } from "../../charts.tsx";
import { CsvButton } from "../../CsvButton.tsx";
import { spanOf } from "../../csv.ts";
import { ago, counted, date, int, pct, platformName } from "../../format.ts";
import { useApi, useExtra, useReleases } from "../../hooks.ts";
import { Level, type Urgency } from "../../level.tsx";
import { locale, tr } from "../../locale.ts";
import { modulesOf } from "../../modules.ts";
import { type Channel, Recorder } from "../../recorder.tsx";
import { Facts, Loading, type Reading, Readings, Section } from "../../section.tsx";
import { useAccess } from "../../session.tsx";
import type { ReleaseHealth } from "../Releases.tsx";
import { Diagnostic } from "./Diagnostic.tsx";
import { Fixes } from "./Fixes.tsx";
import { DAY, Failed, STATUS, WhoCounts } from "./who.tsx";
import { Requests } from "./Requests.tsx";
import { ServiceIncidents } from "./ServiceIncidents.tsx";
import { isList, place } from "./Issues.tsx";
import { StackTrace } from "./StackTrace.tsx";
import { clock } from "../../preferences.ts";

export interface IssueVerdict {
  level: Urgency;
  word: string;
  /** The first sentence, which matters most. */
  lead: string;
  text: string;
}

/** The server lists the ten versions with most events. With that many, a missing one proves nothing. */
const VERSIONS_LISTED = 10;

/**
 * One sentence on whether the issue needs someone: which releases have it, when it was last seen and what happens
 * next. `health` may be missing, and then nothing is said about the latest release.
 */
export const issueVerdict = (
  { issue, versions, platforms }: Pick<IssueDetail, "issue" | "versions" | "platforms">,
  health: ReleaseHealth | null,
  now = Date.now(),
): IssueVerdict => {
  const quietFor = now - issue.last_seen;
  const quiet = quietFor > QUIET_AFTER;
  const on = versions.map((v) => v.value).filter((v) => v !== "unknown");
  const where = new Set(platforms.map((p) => p.value));
  const latest = [
    ...new Set((health ? latestReleases(health) : []).filter((l) => where.has(l.platform)).map((l) => l.release.version)),
  ];
  const latestNames = latest.join(tr(" or ", " ni en la "));
  const complete = versions.length < VERSIONS_LISTED && versions.every((v) => v.value !== "unknown");
  const absent = complete && latest.length > 0 && latest.every((v) => !on.includes(v));
  const present = latest.find((v) => on.includes(v));
  const only = on.length === 1 && complete ? on[0] : undefined;

  const scope = only
    ? only === present
      ? tr(`Only on ${only}, your latest release.`, `Solo en la ${only}, tu última versión.`)
      : tr(`Only on ${only}.`, `Solo en la ${only}.`)
    : present
      ? tr(`It happens on ${present}, your latest release.`, `Ocurre en la ${present}, tu última versión.`)
      : absent
        ? tr(`On ${on.length} earlier releases.`, `En ${on.length} versiones anteriores.`)
        : issue.last_release
          ? tr(`Last seen on ${issue.last_release}.`, `Visto por última vez en la ${issue.last_release}.`)
          : "";
  const gone =
    absent &&
    tr(
      `It has not happened on ${latestNames}, your latest ${latest.length === 1 ? "release" : "releases"}.`,
      `No ha ocurrido en la ${latestNames}, ${latest.length === 1 ? "tu última versión" : "tus últimas versiones"}.`,
    );
  // A sentence has room for the whole word that a table shortens to "d".
  const days = Math.round(quietFor / DAY);
  const since = days > 1 ? tr(`${days} days ago`, `hace ${days} días`) : ago(issue.last_seen, now);
  const when = tr(`It was last seen ${since}.`, `Se vio por última vez ${since}.`);
  const regression = tr(
    "If it comes back after you resolve it, Pulso marks it as a regression.",
    "Si vuelve después de resolverla, Pulso la marca como regresión.",
  );
  const say = (...parts: (string | false)[]) => parts.filter(Boolean).join(" ");

  if (issue.status === "regressed")
    return {
      level: "act",
      word: STATUS.regressed as string,
      lead: tr("It came back after it was resolved.", "Ha vuelto después de resolverse."),
      text: say(scope, when),
    };
  if (issue.status === "resolved")
    return {
      level: "ok",
      word: STATUS.resolved as string,
      lead: scope || when,
      text: say(
        gone,
        scope && when,
        tr("If it comes back, Pulso marks it as a regression.", "Si vuelve, Pulso la marca como regresión."),
      ),
    };
  if (issue.status === "ignored")
    return {
      level: "quiet",
      word: STATUS.ignored as string,
      lead: scope || when,
      text: say(
        gone,
        scope && when,
        tr("Pulso keeps counting it but does not ask for attention.", "Pulso la sigue contando, pero no pide atención."),
      ),
    };
  if (issue.fatal_count > 0 && quietFor <= 2 * DAY)
    return {
      level: "act",
      word: tr("Act now", "Actúa ya"),
      lead: tr("It is closing the app.", "Está cerrando la app."),
      text: say(scope, when),
    };
  return {
    level: quiet ? "quiet" : "watch",
    word: quiet ? tr("Quiet", "En calma") : tr("Watch", "Vigila"),
    lead: scope || when,
    text: say(gone, scope && when, quiet && regression),
  };
};

const isPlain = (value: unknown): value is string | number | boolean =>
  typeof value === "string" || typeof value === "number" || typeof value === "boolean";
const YES_NO = (value: boolean) => (value ? tr("Yes", "Sí") : tr("No", "No"));

/** Splits free-form data into rows for its plain values and JSON for what nests. */
const rowsOf = (record: Record<string, unknown> | null) => {
  const entries = Object.entries(record ?? {}).filter(([, value]) => value !== null && value !== undefined && value !== "");
  return {
    plain: entries.filter((entry): entry is [string, string | number | boolean] => isPlain(entry[1])),
    nested: entries.filter(([, value]) => !isPlain(value)),
  };
};

const LatestEvent = ({ appId, latest }: { appId: string; latest: NonNullable<IssueDetail["latest"]> }) => {
  // The mechanism and the OTA update travel as tags, but they have a name of their own here.
  const { mechanism, updateId, ...otherTags } = latest.tags ?? {};
  const sources = [
    { from: tr("Device", "Dispositivo"), ...rowsOf(latest.device) },
    { from: tr("Tag", "Etiqueta"), ...rowsOf(otherTags) },
    { from: "Extra", ...rowsOf(latest.extra) },
  ];
  const device = [latest.platform && platformName(latest.platform), latest.app_version].filter(Boolean).join(", ");
  return (
    <Section title={tr("Latest event", "Último evento")} note={date(latest.ts)}>
      <Facts
        items={[
          { label: tr("User", "Usuario"), value: <UserLink appId={appId} userKey={latest.user_key} /> },
          { label: tr("Platform and version", "Plataforma y versión"), value: device || "—" },
          ...(mechanism ? [{ label: tr("Mechanism", "Mecanismo"), value: mechanism }] : []),
          { label: tr("Handled by your code", "Controlado por tu código"), value: YES_NO(!!latest.handled) },
          { label: tr("Update (OTA)", "Actualización (OTA)"), value: updateId ?? tr("None", "Ninguna") },
          ...sources.flatMap(({ from, plain }) =>
            plain.map(([key, value]) => ({
              label: `${from}: ${key}`,
              value: typeof value === "boolean" ? YES_NO(value) : String(value),
            })),
          ),
        ]}
      />
      {sources.flatMap(({ from, nested }) =>
        nested.map(([key, value]) => (
          <details className="nested" key={`${from}-${key}`}>
            <summary>{`${from}: ${key}`}</summary>
            <pre>{JSON.stringify(value, null, 2)}</pre>
          </details>
        )),
      )}
    </Section>
  );
};

const Before = ({ latest, type }: { latest: NonNullable<IssueDetail["latest"]>; type: string }) => {
  const time = (ts: number) => new Date(ts).toLocaleTimeString(locale, clock());
  return (
    <Section
      title={tr("What happened before", "Qué pasó antes")}
      note={tr(`Latest event, ${date(latest.ts)}`, `Último evento, ${date(latest.ts)}`)}
    >
      <ol className="crumbs">
        {(latest.breadcrumbs ?? []).map((b, i) => (
          <li key={i}>
            <time dateTime={new Date(b.ts).toISOString()}>{time(b.ts)}</time>
            <span>{b.category}</span>
            <b>{b.message}</b>
          </li>
        ))}
        <li className={latest.fatal ? "crash" : undefined}>
          <time dateTime={new Date(latest.ts).toISOString()}>{time(latest.ts)}</time>
          <span>{latest.fatal ? tr("crash", "cierre") : tr("error", "error")}</span>
          <b>{type}</b>
        </li>
      </ol>
      {!latest.breadcrumbs?.length && (
        <p className="empty">
          {tr("The SDK sent no steps before this error.", "El SDK no envió ningún paso previo a este error.")}
        </p>
      )}
    </Section>
  );
};

type ReleaseRow = IssueDetail["releases"][number];

/** Bars of one breakdown, under a heading of their own. */
const Where = ({ data, days }: { data: IssueDetail; days: number }) => {
  const updates = new Map<string, number>();
  for (const r of data.releases) if (r.ota) updates.set(r.ota, (updates.get(r.ota) ?? 0) + r.events);
  type Bar = { value: string; events: number };
  const list = (rows: Bar[], label: (value: string) => string) => (
    <BarList rows={rows} label={(r) => label(r.value)} value={(r) => r.events} format={int} />
  );
  return (
    <Section title={tr("Where", "Dónde")} note={tr("Events, all time", "Eventos, desde el principio")} className="where">
      <h3>{tr("Platforms", "Plataformas")}</h3>
      {list(data.platforms, platformName)}
      <h3>{tr("Versions", "Versiones")}</h3>
      {list(data.versions, (v) => (v === "unknown" ? tr("Unknown", "Desconocida") : v))}
      {updates.size > 0 && (
        <>
          <h3>{tr(`OTA updates, last ${days} days`, `Actualizaciones OTA, últimos ${days} días`)}</h3>
          {list(
            [...updates].map(([value, events]) => ({ value, events })).sort((a, b) => b.events - a.events),
            (v) => v,
          )}
        </>
      )}
    </Section>
  );
};

const day = (ts: number) =>
  new Date(ts).toLocaleDateString(locale, {
    day: "numeric",
    month: "short",
    ...(new Date(ts).getFullYear() !== new Date().getFullYear() && { year: "numeric" }),
  });

/**
 * The figures of the selected period. The detail only counts people since the issue was first seen, so those come from
 * the list and the subscriber alerts. When they do not say, the all-time figure is shown with that label instead.
 */
const usePeriod = (appId: string, data: IssueDetail, days: number, purchases: boolean) => {
  const issues = useExtra(`/api/apps/${appId}/issues?days=${days}`, isList<Issue>).data;
  const payers = useExtra(purchases ? `/api/apps/${appId}/payer-alerts?days=${days}` : null, isList<PayerAlert>).data;
  const events = data.daily.reduce((sum, d) => sum + d.events, 0);
  if (events === 0) return { events, users: 0, crashes: 0, subscribers: 0 };
  const listed = issues?.find((i) => i.id === data.issue.id);
  return {
    events,
    users: listed?.users,
    crashes: data.issue.fatal_count === data.issue.count ? events : data.issue.fatal_count === 0 ? 0 : listed?.fatal,
    subscribers: payers?.find((p) => p.id === data.issue.id)?.activeSubscribers,
  };
};

const Loaded = ({
  app,
  data,
  loading,
  reload,
}: {
  app: TabProps["app"];
  data: IssueDetail;
  loading: boolean;
  reload: () => void;
}) => {
  const canWrite = useAccess().can("write");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const days = data.daily.length;
  const releases = useReleases(app.id, days);
  const purchases = modulesOf(app).includes("revenue");
  const period = usePeriod(app.id, data, days, purchases);
  const { issue, latest } = data;
  const verdict = issueVerdict(data, releases.data);

  // The pressed button goes away with the old status, so the focus moves to the issue it changed.
  const changed = useRef(false);
  useEffect(() => {
    if (changed.current) title.current?.focus();
    changed.current = false;
  }, [issue.status]);
  const setStatus = async (status: string) => {
    setBusy(true);
    setFailure(null);
    try {
      await api(`/api/apps/${app.id}/issues/${encodeURIComponent(issue.id)}`, { method: "PATCH", body: { status } });
      changed.current = true;
      reload();
    } catch (e) {
      setFailure(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  /** One figure of the period with the all-time one under it, or only that one when the period's is not known. */
  const reading = (name: string, inPeriod: number | undefined, always: number | undefined): Reading => {
    const since = tr("since first seen", "desde la primera vez");
    return inPeriod === undefined
      ? { label: name, value: int(always), note: since }
      : {
          label: tr(`${name}, ${days} days`, `${name}, ${days} días`),
          value: int(inPeriod),
          note: always === undefined ? undefined : `${int(always)} ${since}`,
        };
  };
  const allFatal = issue.fatal_count === issue.count;
  const channels: Channel[] = [
    {
      name: tr("Events", "Eventos"),
      kind: "bars",
      tone: allFatal ? "critical" : "trace",
      height: 96,
      values: data.daily.map((d) => d.events),
      format: int,
      reading: int(period.events),
      note: allFatal
        ? tr("every one closed the app", "todos cerraron la app")
        : period.crashes === undefined
          ? undefined
          : period.crashes === 0
            ? tr("none closed the app", "ninguno cerró la app")
            : tr(`${int(period.crashes)} closed the app`, `${int(period.crashes)} cerraron la app`),
    },
  ];
  type Day = IssueDetail["daily"][number];
  const dayColumns: Column<Day>[] = [
    { key: "d", label: tr("Day", "Día"), render: (r) => r.day, value: (r) => r.day },
    { key: "e", label: tr("Events", "Eventos"), num: true, render: (r) => int(r.events), value: (r) => r.events },
    { key: "u", label: tr("Users", "Usuarios"), num: true, render: (r) => int(r.users), value: (r) => r.users },
  ];
  const releaseColumns: Column<ReleaseRow>[] = [
    { key: "v", label: tr("Version", "Versión"), render: (r) => <strong>{r.version ?? tr("Unknown", "Desconocida")}</strong> },
    { key: "o", label: tr("Update (OTA)", "Actualización (OTA)"), render: (r) => r.ota ?? tr("None", "Ninguna") },
    { key: "e", label: tr("Events", "Eventos"), num: true, render: (r) => int(r.events) },
    { key: "u", label: tr("Users", "Usuarios"), num: true, render: (r) => int(r.users) },
    { key: "f", label: tr("First event", "Primer evento"), num: true, render: (r) => date(r.firstSeen) },
    { key: "l", label: tr("Last event", "Último evento"), num: true, render: (r) => date(r.lastSeen) },
  ];

  return (
    <div className={`stack${loading ? " loading" : ""}`}>
      <div className="detail-head">
        <div>
          <h2 className="detail-title" ref={title} tabIndex={-1}>
            {issue.type}
          </h2>
          <p>{issue.message}</p>
          {issue.culprit && <code className="muted">{place(issue.culprit)}</code>}
        </div>
        {canWrite && (
          <div className="detail-actions">
            {issue.status !== "resolved" && (
              <button type="button" className="primary" disabled={busy} onClick={() => setStatus("resolved")}>
                {tr("Resolve", "Resolver")}
              </button>
            )}
            {issue.status !== "open" && (
              <button type="button" disabled={busy} onClick={() => setStatus("open")}>
                {tr("Reopen", "Reabrir")}
              </button>
            )}
            {issue.status !== "ignored" && (
              <button type="button" disabled={busy} onClick={() => setStatus("ignored")}>
                {tr("Ignore", "Ignorar")}
              </button>
            )}
          </div>
        )}
      </div>
      {failure && (
        <div className="error-box" role="alert">
          {tr("The status did not change: ", "El estado no ha cambiado: ")}
          {failure}
        </div>
      )}

      <section className="sec" aria-label={tr("Summary", "Resumen")}>
        <div className="verdict">
          <Level level={verdict.level}>{verdict.word}</Level>
          <p>
            <strong>{verdict.lead}</strong> {verdict.text}
          </p>
        </div>
        <Readings
          items={[
            reading(tr("Users", "Usuarios"), period.users, data.users),
            reading(tr("Crashes", "Cierres"), period.crashes, issue.fatal_count),
            ...(purchases
              ? [reading(tr("Active subscribers", "Suscriptores activos"), period.subscribers, data.activeSubscribers)]
              : []),
            {
              label: tr("First seen", "Primera vez"),
              value: day(issue.first_seen),
              note: issue.first_release ? tr(`on ${issue.first_release}`, `en la ${issue.first_release}`) : undefined,
            },
          ]}
        />
        {purchases && (
          <WhoCounts>
            {tr(
              `Since it was first seen, this issue reached ${counted(data.payingUsers, "buyer", "buyers")}, and ${pct(data.identifiedShare)} of its events carry a user ID.`,
              `Desde la primera vez, esta incidencia ha llegado a ${counted(data.payingUsers, "comprador", "compradores")} y el ${pct(data.identifiedShare)} de sus eventos tiene ID de usuario.`,
            )}
          </WhoCounts>
        )}
      </section>

      <Section
        title={tr("Events", "Eventos")}
        table={<DataTable rows={data.daily.toReversed()} columns={dayColumns} />}
        tools={
          <CsvButton
            report="issue-events"
            title={tr("Events", "Eventos")}
            columns={dayColumns}
            rows={data.daily}
            range={spanOf(data.daily)}
            disabled={loading}
          />
        }
      >
        <Recorder
          days={data.daily.map((d) => d.day)}
          channels={channels}
          releases={releases.flags}
          label={tr("Events per day", "Eventos por día")}
        />
      </Section>

      <div className="cols wide-left issue-body">
        {latest && <StackTrace latest={latest} />}
        {latest && <Before latest={latest} type={issue.type} />}
        <div className="issue-side">
          <Where data={data} days={days} />
          {latest && <LatestEvent appId={app.id} latest={latest} />}
        </div>
      </div>

      {data.releases.length > 0 && (
        <Section
          title={tr("By version and update", "Por versión y actualización")}
          note={tr(`Last ${days} days`, `Últimos ${days} días`)}
        >
          <DataTable rows={data.releases} columns={releaseColumns} limit={10} />
        </Section>
      )}
      {latest && <Requests appId={app.id} latest={latest} />}
      <ServiceIncidents appId={app.id} issueId={issue.id} />
      <Fixes appId={app.id} issueId={issue.id} />
      <Diagnostic appId={app.id} issueId={issue.id} days={days} />
    </div>
  );
};

export const Detail = ({ app, issueId, days }: { app: TabProps["app"]; issueId: string; days: number }) => {
  const { data, error, loading, reload } = useApi<IssueDetail>(
    `/api/apps/${app.id}/issues/${encodeURIComponent(issueId)}?days=${days}`,
  );
  const current = data?.issue.id === issueId ? data : null;
  return (
    <>
      <p className="back">
        <a href={`#/apps/${app.id}/errors`}>{tr("All issues", "Todas las incidencias")}</a>
      </p>
      {/* A failed reload keeps what was on screen. */}
      {error && <Failed error={error} retry={reload} />}
      {current ? (
        <Loaded key={issueId} app={app} data={current} loading={loading} reload={reload} />
      ) : (
        !error && <Loading rows={4} height={88} />
      )}
    </>
  );
};
