import "../styles/explore.css";
import { Fragment, useEffect, useRef, useState } from "react";
import type { TabProps } from "../AppView.tsx";
import { TableViewport } from "../charts.tsx";
import { platformName } from "../format.ts";
import { useApi } from "../hooks.ts";
import { locale, tr } from "../locale.ts";
import { Loading, PageAction, Section } from "../section.tsx";
import { clock } from "../preferences.ts";

type Row = { id: string; received_at: number; kind: string; name: string; platform: string; app_version: string; props: string };

const EVERY = 3000;
const LIST = "live-list";

/** How many rows of the latest answer are not on screen yet. */
export const arrived = (shown: readonly { id: string }[], latest: readonly { id: string }[]) => {
  const known = new Set(shown.map((row) => row.id));
  return latest.filter((row) => !known.has(row.id)).length;
};

/** Only the time for today, and the day too for older rows. */
const when = (at: number, now = Date.now()) => {
  const date = new Date(at);
  const time = date.toLocaleTimeString(locale, clock());
  if (date.toDateString() === new Date(now).toDateString()) return time;
  return `${date.toLocaleDateString(locale, { day: "numeric", month: "short" })}, ${time}`;
};

const readable = (props: string | null) => {
  try {
    return JSON.stringify(JSON.parse(props ?? "{}"), null, 2);
  } catch {
    return props;
  }
};

const LiveRow = ({ row }: { row: Row }) => {
  const [open, setOpen] = useState(false);
  const details = `live-${row.id}`;
  return (
    <Fragment>
      <tr role="row" className={open ? "opened" : undefined}>
        <td role="cell">
          <button
            type="button"
            className="live-open"
            aria-expanded={open}
            aria-controls={open ? details : undefined}
            onClick={() => setOpen(!open)}
          >
            {row.kind === "screen" ? row.name : <code>{row.name}</code>}
          </button>
        </td>
        <td role="cell" data-label={tr("Time", "Hora")}>
          {when(row.received_at)}
        </td>
        <td role="cell" data-label={tr("Kind", "Tipo")}>
          {row.kind === "screen" ? tr("Screen", "Pantalla") : row.kind === "track" ? tr("Event", "Evento") : row.kind}
        </td>
        <td role="cell" data-label={tr("Platform", "Plataforma")}>
          {platformName(row.platform)} {row.app_version}
        </td>
      </tr>
      {open && (
        <tr role="row" id={details}>
          <td role="cell" colSpan={4} className="live-props">
            <pre>{readable(row.props)}</pre>
          </td>
        </tr>
      )}
    </Fragment>
  );
};

export function LiveTab({ app }: TabProps) {
  const { data, error, reload } = useApi<Row[]>(`/api/apps/${app.id}/live`);
  const [paused, setPaused] = useState(false);
  const [shown, setShown] = useState<Row[] | null>(null);
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (paused) return;
    const timer = setInterval(() => {
      if (!document.hidden) reload();
    }, EVERY);
    return () => clearInterval(timer);
  }, [paused, reload]);

  // Rows never move under someone who is reading: with the top of the list out of view, or the keyboard inside it, new
  // ones wait behind a button.
  useEffect(() => {
    if (!data) return;
    const el = list.current;
    const reading = !!el && (el.getBoundingClientRect().top < 0 || el.contains(document.activeElement));
    setShown((current) => (current && current.length > 0 && reading ? current : data));
  }, [data]);

  const waiting = shown && data ? arrived(shown, data) : 0;
  const showNew = () => {
    setShown(data);
    const section = document.getElementById(LIST);
    section?.scrollIntoView({ block: "start" });
    section?.querySelector<HTMLElement>("h2")?.focus({ preventScroll: true });
  };
  const columns = [
    tr("Event", "Evento"),
    tr("Time", "Hora"),
    tr("Kind", "Tipo"),
    tr("Platform and version", "Plataforma y versión"),
  ];
  return (
    <>
      <PageAction>
        <button type="button" onClick={() => setPaused(!paused)}>
          {paused ? tr("Resume", "Reanudar") : tr("Pause", "Pausar")}
        </button>
      </PageAction>
      {error && (
        <div className="error-box" role="alert">
          {error}
        </div>
      )}
      <Section
        id={LIST}
        title={tr("Last 50 events and screen views", "Últimos 50 eventos y pantallas")}
        note={
          paused
            ? tr("Paused. Nothing new appears until you resume.", "En pausa. No aparece nada nuevo hasta que reanudes.")
            : tr("Checks for new ones every 3 seconds", "Busca nuevos cada 3 segundos")
        }
      >
        <div className="live-new" aria-live="polite">
          {waiting > 0 && (
            <button type="button" onClick={showNew}>
              {tr(`${waiting} new`, waiting === 1 ? "1 nuevo" : `${waiting} nuevos`)}
            </button>
          )}
        </div>
        {!shown && !error && <Loading rows={10} />}
        {shown?.length === 0 && (
          <div className="empty">
            <p>{tr("Waiting for the first event…", "Esperando el primer evento…")}</p>
            <p>
              {tr(
                "Open your app and use it. What it sends appears here a few seconds later.",
                "Abre tu app y úsala. Lo que envíe aparecerá aquí unos segundos después.",
              )}
            </p>
          </div>
        )}
        {shown && shown.length > 0 && (
          <div ref={list}>
            <TableViewport>
              <table className="stack live" role="table">
                <thead role="rowgroup">
                  <tr role="row">
                    {columns.map((label) => (
                      <th key={label} role="columnheader" scope="col">
                        {label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody role="rowgroup">
                  {shown.map((row) => (
                    <LiveRow key={row.id} row={row} />
                  ))}
                </tbody>
              </table>
            </TableViewport>
          </div>
        )}
      </Section>
    </>
  );
}
