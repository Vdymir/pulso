import "../styles/decide.css";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { type TabProps, UserLink } from "../AppView.tsx";
import { api, type Issue, type IssueDetail, type Overview, type PayerAlert } from "../api.ts";
import { latestReleases, QUIET_AFTER } from "../attention.ts";
import { BarList, type Column, DataTable, useCopy } from "../charts.tsx";
import { CsvButton } from "../CsvButton.tsx";
import { spanOf } from "../csv.ts";
import { SymbolicationNote } from "../DebugFiles.tsx";
import { ago, counted, date, int, pct, platformName, shortDay } from "../format.ts";
import { useApi, useExtra, usePrevious, useReleases } from "../hooks.ts";
import { Level, LevelIcon, type Urgency } from "../level.tsx";
import { locale, tr } from "../locale.ts";
import { type Channel, Recorder, RecorderTable } from "../recorder.tsx";
import { Change, Facts, Loading, type Reading, Readings, Section, useCompared, useSectionCounts } from "../section.tsx";
import { useAccess } from "../session.tsx";
import type { ReleaseHealth } from "./Releases.tsx";

const DAY = 86_400_000;

const STATUS: Record<string, string> = {
  open: tr("Open", "Abierta"),
  regressed: tr("Regressed", "Regresión"),
  resolved: tr("Resolved", "Resuelta"),
  ignored: tr("Ignored", "Ignorada"),
};

const isList = <T,>(x: unknown): x is T[] => Array.isArray(x);
const place = (culprit: string) => culprit.replace(/^at /, "");

const Failed = ({ error, retry }: { error: string; retry: () => void }) => (
  <div className="error-box" role="alert">
    {error}{" "}
    <button type="button" onClick={retry}>
      {tr("Retry", "Reintentar")}
    </button>
  </div>
);

/** What "active subscriber" and "buyer" mean, with how many events could be matched at all. */
const WhoCounts = ({ children }: { children?: ReactNode }) => (
  <details className="who-counts">
    <summary>{tr("Who counts as a subscriber", "Quién cuenta como suscriptor")}</summary>
    <p>
      {tr(
        "Active subscribers had a paid subscription when the error happened. Buyers made a production purchase at any time, which does not prove lost revenue. Errors without a user ID cannot be matched to purchases.",
        "Los suscriptores activos tenían una suscripción de pago vigente al producirse el error. Los compradores hicieron alguna compra de producción en cualquier fecha, lo que no demuestra pérdida de ingresos. Los errores sin ID de usuario no se pueden asociar a compras.",
      )}{" "}
      {children}
    </p>
  </details>
);

// ───────── List ─────────

/** "None since Dec 9", or what share of sessions crashed while they still do. */
const crashNote = (daily: Overview["daily"]) => {
  const last = daily.findLastIndex((d) => d.crashed > 0);
  if (last === -1) return tr("none in this period", "ninguna en este periodo");
  const next = daily[last + 1];
  // Today is unfinished and one clean day says little.
  if (next && last < daily.length - 2) return tr(`none since ${shortDay(next.day)}`, `ninguna desde el ${shortDay(next.day)}`);
  const sessions = daily.reduce((sum, d) => sum + d.sessions, 0);
  const crashed = daily.reduce((sum, d) => sum + d.crashed, 0);
  return tr(`${pct(crashed / sessions)} of sessions`, `${pct(crashed / sessions)} de las sesiones`);
};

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
  const channels: Channel[] = [
    {
      name: tr("Crashed sessions", "Sesiones con cierre"),
      href: `#/apps/${app.id}/releases`,
      kind: "bars",
      tone: "critical",
      values: daily.map((d) => d.crashed),
      before: previous?.before.map((d) => d?.crashed ?? null),
      format: int,
      reading: int(daily.reduce((sum, d) => sum + d.crashed, 0)),
      note: crashNote(daily),
    },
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
    {
      key: "c",
      label: tr("Sessions with crashes", "Sesiones con fallos"),
      num: true,
      render: (r) => int(r.crashed),
      value: (r) => r.crashed,
    },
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
        label={tr("Crashed sessions and errors per day", "Sesiones con cierre y errores por día")}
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
  const alerts = useApi<PayerAlert[]>(`/api/apps/${app.id}/payer-alerts?days=${days}`);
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

const List = ({ app, days }: { app: TabProps["app"]; days: number }) => {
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

// ───────── Stack trace ─────────

const LIBRARY = [
  // JavaScript: packages, engine code and the runtime itself.
  /node_modules|\[native code\]|\(native\)|<anonymous>|\bnode:|^at new Promise\b|\/react-native\/Libraries\//,
  // Java and Kotlin.
  /^at (?:java|javax|jdk|sun|kotlin|kotlinx|android|androidx|dalvik|com\.android|com\.google\.android|okhttp3|okio|retrofit2|io\.reactivex)\./,
  // Apple images: "at UIKitCore + 0x1f {…}" as sent, "… in UIKitCore" once it is resolved.
  /(?:^at |\bin )(?:lib\w[\w.+-]*\.dylib|libswift\w*|libsystem\w*|libobjc\S*|libdispatch\S*|dyld|UIKit\w*|CoreFoundation|Foundation|GraphicsServices|SwiftUI\w*|QuartzCore|CoreGraphics|FrontBoardServices|AttributeGraph|Combine|AppKit|CFNetwork|Security|BaseBoard|RunningBoardServices)(?: \+ 0x|$)/,
  // Android system libraries, the C++ runtime and the Flutter engine.
  /\b(?:libc|libm|libdl|liblog|libart|libartbase|libbase|libutils|libbinder|libandroid|libandroid_runtime|libhwui|libgui|libEGL|libc\+\+|libc\+\+_shared|libflutter)\.so\b/,
  // Dart.
  /\(dart:|\(package:flutter\//,
];
const FRAME = /^(?:at |#\d+\s)|^[^\s@]*@\S/;

export interface StackLine {
  /** The line as sent, without its indentation. */
  text: string;
  /** The part of a frame that says what ran, when it can be told from where: "useChart" in "at useChart (app.ts:7)". */
  name?: string;
  kind: "own" | "library" | "text";
}

/** Reads a stack trace line by line. A line that is no frame, such as the message on top, is plain text. */
export const stackLines = (stack: string): StackLine[] =>
  stack
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((text) => {
      if (!FRAME.test(text)) return { text, kind: "text" };
      const [, name] = /^(?:at |#\d+\s+)(\S.*?) \(/.exec(text) ?? /^([^\s@]+)@/.exec(text) ?? [];
      return { text, name, kind: LIBRARY.some((library) => library.test(text)) ? "library" : "own" };
    });

/** Library frames in a row, which fold when there are more than this. */
const FOLD_OVER = 3;

/** Groups neighbours of the same kind, so a long run of library frames can fold into one line. */
export const stackBlocks = (lines: StackLine[]) => {
  const blocks: { fold: boolean; lines: StackLine[] }[] = [];
  const mixed = lines.some((l) => l.kind === "own");
  for (const line of lines) {
    const last = blocks.at(-1);
    if (last && (last.lines[0]?.kind === "library") === (line.kind === "library")) last.lines.push(line);
    else blocks.push({ fold: false, lines: [line] });
  }
  // Without a frame of the app there is nothing else to read, so nothing folds.
  for (const block of blocks) block.fold = mixed && block.lines[0]?.kind === "library" && block.lines.length > FOLD_OVER;
  return blocks;
};

/** Every word stays as sent, so the page can be searched and copied. Only the weight says what matters. */
const Frame = ({ line: { text, name, kind } }: { line: StackLine }) => {
  if (kind !== "own") return <div className={`frame ${kind}`}>{text}</div>;
  const at = name ? text.indexOf(name) : 0;
  const end = name ? at + name.length : text.length;
  return (
    <div className="frame own">
      {text.slice(0, at)}
      <strong>{text.slice(at, end)}</strong>
      {text.slice(end)}
    </div>
  );
};

const StackTrace = ({ latest }: { latest: NonNullable<IssueDetail["latest"]> }) => {
  const [raw, setRaw] = useState(false);
  const [wrap, setWrap] = useState(() => window.matchMedia("(max-width: 900px)").matches);
  const { copied, copy } = useCopy();
  const { stack } = latest;
  const lines = stackLines(stack ?? "");
  const shown = raw ? (latest.rawStack ?? stack) : stack;
  const mixed = lines.some((l) => l.kind === "own") && lines.some((l) => l.kind === "library");
  return (
    <Section
      title={tr("Stack trace", "Traza")}
      note={
        !stack
          ? undefined
          : raw
            ? tr("As the device sent it", "Tal como la envió el dispositivo")
            : mixed && tr("Your code in bold, libraries dimmed", "Tu código en negrita y las bibliotecas atenuadas")
      }
      tools={
        shown && (
          <>
            <button type="button" aria-pressed={wrap} onClick={() => setWrap(!wrap)}>
              {tr("Wrap lines", "Ajustar líneas")}
            </button>
            <button type="button" aria-pressed={raw} onClick={() => setRaw(!raw)}>
              {latest.rawStack && latest.rawStack !== stack
                ? tr("Original stack trace", "Traza original")
                : tr("Raw", "Sin formato")}
            </button>
            <button type="button" onClick={() => copy(shown)}>
              {copied === shown ? tr("Copied", "Copiada") : tr("Copy", "Copiar")}
            </button>
          </>
        )
      }
    >
      {latest.symbolication && (
        <div className={`stack-status ${latest.symbolication.status === "symbolicated" ? "" : "notice"}`}>
          <SymbolicationNote value={latest.symbolication} />
        </div>
      )}
      {!shown ? (
        <p className="empty">{tr("This event has no stack trace.", "Este evento no tiene traza.")}</p>
      ) : (
        <div
          className={`frames${wrap ? " wrap" : ""}`}
          role="region"
          aria-label={tr("Stack trace", "Traza")}
          tabIndex={wrap ? undefined : 0}
        >
          {raw
            ? shown
            : stackBlocks(lines).map((block, i) =>
                block.fold ? (
                  <details key={i}>
                    <summary>
                      {tr(`${block.lines.length} library frames`, `${block.lines.length} llamadas de bibliotecas`)}
                    </summary>
                    {block.lines.map((line, at) => (
                      <Frame key={at} line={line} />
                    ))}
                  </details>
                ) : (
                  block.lines.map((line, at) => <Frame key={`${i}-${at}`} line={line} />)
                ),
              )}
        </div>
      )}
    </Section>
  );
};

// ───────── Detail ─────────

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
  const time = (ts: number) => new Date(ts).toLocaleTimeString(locale);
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
const usePeriod = (appId: string, data: IssueDetail, days: number) => {
  const issues = useExtra(`/api/apps/${appId}/issues?days=${days}`, isList<Issue>).data;
  const payers = useExtra(`/api/apps/${appId}/payer-alerts?days=${days}`, isList<PayerAlert>).data;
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
  const period = usePeriod(app.id, data, days);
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
            reading(tr("Active subscribers", "Suscriptores activos"), period.subscribers, data.activeSubscribers),
            {
              label: tr("First seen", "Primera vez"),
              value: day(issue.first_seen),
              note: issue.first_release ? tr(`on ${issue.first_release}`, `en la ${issue.first_release}`) : undefined,
            },
          ]}
        />
        <WhoCounts>
          {tr(
            `Since it was first seen, this issue reached ${counted(data.payingUsers, "buyer", "buyers")}, and ${pct(data.identifiedShare)} of its events carry a user ID.`,
            `Desde la primera vez, esta incidencia ha llegado a ${counted(data.payingUsers, "comprador", "compradores")} y el ${pct(data.identifiedShare)} de sus eventos tiene ID de usuario.`,
          )}
        </WhoCounts>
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
    </div>
  );
};

const Detail = ({ app, issueId, days }: { app: TabProps["app"]; issueId: string; days: number }) => {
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

export const ErrorsTab = ({ app, days, sub }: TabProps) =>
  sub[0] ? <Detail app={app} issueId={sub[0]} days={days} /> : <List app={app} days={days} />;
