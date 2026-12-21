import "../styles/setup.css";
import { useEffect, useId, useState, useSyncExternalStore } from "react";
import { type TabProps, UserLink } from "../AppView.tsx";
import { api, apiBlobUrl, type FeedbackItem } from "../api.ts";
import { Dialog } from "../Dialog.tsx";
import { date } from "../format.ts";
import { useApi } from "../hooks.ts";
import { tr } from "../locale.ts";
import { Facts, Loading, Section } from "../section.tsx";
import { useAccess } from "../session.tsx";
import { Outcome } from "./Settings.tsx";

const KIND: Record<string, string> = { bug: "Bug", idea: tr("Feature request", "Mejora"), other: tr("Other", "Otro") };
const STATUS: Record<string, string> = {
  new: tr("New", "Nuevo"),
  planned: tr("Planned", "Planificado"),
  done: tr("Done", "Hecho"),
  dismissed: tr("Dismissed", "Descartado"),
};

const Screenshot = ({ appId, id }: { appId: string; id: string }) => {
  const titleId = useId();
  const [url, setUrl] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    let revoked: string | null = null;
    apiBlobUrl(`/api/apps/${appId}/feedback/${id}/screenshot`)
      .then((u) => {
        revoked = u;
        setUrl(u);
      })
      .catch(() => setUrl(null));
    return () => {
      if (revoked) URL.revokeObjectURL(revoked);
    };
  }, [appId, id]);
  if (!url) return null;
  return (
    <>
      <button
        className="thumb"
        type="button"
        aria-haspopup="dialog"
        aria-label={tr("View screenshot", "Ver captura")}
        onClick={() => setOpen(true)}
      >
        <img src={url} alt="" />
      </button>
      {open && (
        <Dialog labelledBy={titleId} onClose={() => setOpen(false)}>
          <div className="set-acts">
            <h2 id={titleId}>{tr("Attached screenshot", "Captura adjunta")}</h2>
            <span className="spacer" />
            <button type="button" onClick={() => setOpen(false)}>
              {tr("Close", "Cerrar")}
            </button>
          </div>
          <button
            type="button"
            className="screenshot"
            onClick={() => setOpen(false)}
            aria-label={tr("Shrink screenshot", "Reducir captura")}
          >
            <img src={url} alt={tr("Attached screenshot", "Captura adjunta")} />
          </button>
        </Dialog>
      )}
    </>
  );
};

/** "Google Pixel 9 · Android 16" from whatever the SDK sent about the device, or null. */
export const deviceText = (metadata: FeedbackItem["metadata"]) => {
  const device = metadata?.device;
  if (!device || typeof device !== "object") return null;
  const read = (...keys: string[]) =>
    keys
      .map((key) => (device as Record<string, unknown>)[key])
      .filter((v) => typeof v === "string" || typeof v === "number")
      .join(" ");
  return [read("manufacturer", "model"), read("os", "osVersion")].filter(Boolean).join(" · ") || null;
};

/** What went wrong just before the report. SDKs differ, so an entry that is not a type and a message stays as JSON. */
const RecentErrors = ({ items }: { items: unknown[] }) => (
  <div>
    <h4>{tr("Recent errors attached", "Errores recientes adjuntos")}</h4>
    <ul className="set-answers">
      {items.map((item, i) => {
        const e = (item ?? {}) as { type?: unknown; message?: unknown; ts?: unknown };
        const known = typeof e.type === "string" && typeof e.message === "string";
        return (
          <li key={i}>
            {known ? (
              <>
                <code>
                  {e.type as string}: {e.message as string}
                </code>
                {typeof e.ts === "number" && <div className="sub">{date(e.ts)}</div>}
              </>
            ) : (
              <pre>{JSON.stringify(item, null, 2)}</pre>
            )}
          </li>
        );
      })}
    </ul>
  </div>
);

/** One message, whole: what the person wrote, who they are and what their device was doing. */
const Message = ({
  appId,
  f,
  id,
  busy,
  onStatus,
}: {
  appId: string;
  f: FeedbackItem;
  id: string;
  busy: boolean;
  onStatus: (next: string) => void;
}) => {
  const canWrite = useAccess().can("write");
  const recent = f.metadata?.recentErrors;
  const device = deviceText(f.metadata);
  return (
    <article id={id} className="set-message" aria-label={tr("Message", "Mensaje")}>
      <p className="set-quote">{f.message}</p>
      {f.has_screenshot ? <Screenshot key={f.id} appId={appId} id={f.id} /> : null}
      <Facts
        items={[
          {
            label: tr("User", "Usuario"),
            value: f.user_key ? <UserLink appId={appId} userKey={f.user_key} /> : tr("Not identified", "Sin identificar"),
          },
          ...(f.email ? [{ label: "Email", value: <a href={`mailto:${f.email}`}>{f.email}</a> }] : []),
          { label: "App", value: [f.platform, f.app_version].filter(Boolean).join(" ") || "—" },
          ...(device ? [{ label: tr("Device", "Dispositivo"), value: device }] : []),
        ]}
      />
      {Array.isArray(recent) && recent.length > 0 && <RecentErrors items={recent} />}
      {canWrite ? (
        <label className="field set-status">
          <span>{tr("Feedback status", "Estado del feedback")}</span>
          <select value={f.status} aria-disabled={busy} onChange={(e) => !busy && onStatus(e.target.value)}>
            {Object.entries(STATUS).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <p>
          <span className="muted">{tr("Status:", "Estado:")}</span> {STATUS[f.status] ?? f.status}
        </p>
      )}
    </article>
  );
};

const TWO_PANES = "(min-width: 1100px)";
const useTwoPanes = () =>
  useSyncExternalStore(
    (changed) => {
      const media = window.matchMedia(TWO_PANES);
      media.addEventListener("change", changed);
      return () => media.removeEventListener("change", changed);
    },
    () => window.matchMedia(TWO_PANES).matches,
  );

const FIRST = 20;
const MORE = 40;

export const FeedbackTab = ({ app }: TabProps) => {
  const [kind, setKind] = useState("");
  const [status, setStatus] = useState("");
  const [chosen, setChosen] = useState<string | null>(null);
  const [shown, setShown] = useState(FIRST);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState("");
  const [failure, setFailure] = useState<string | null>(null);
  const twoPanes = useTwoPanes();
  const messageId = useId();
  const { data, error, loading, setData, reload } = useApi<FeedbackItem[]>(
    `/api/apps/${app.id}/feedback${status ? `?status=${status}` : ""}`,
  );
  const rows = data?.filter((f) => !kind || f.kind === kind);
  // Beside the list there is always a message; in a single column the reader opens and closes it.
  const open = rows?.find((f) => f.id === chosen) ?? (twoPanes ? rows?.[0] : undefined);

  const update = async (f: FeedbackItem, next: string) => {
    setBusy(true);
    setFailure(null);
    setSaved("");
    try {
      await api(`/api/apps/${app.id}/feedback/${f.id}`, { method: "PATCH", body: { status: next } });
      setData((data ?? []).map((x) => (x.id === f.id ? { ...x, status: next } : x)));
      setSaved(tr(`Status changed to “${STATUS[next]}”.`, `Estado cambiado a «${STATUS[next]}».`));
    } catch (err) {
      setFailure(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  const message = open && (
    <Message key={open.id} appId={app.id} f={open} id={messageId} busy={busy} onStatus={(next) => void update(open, next)} />
  );
  const filtered = !!(kind || status);

  return (
    <>
      <Section
        title={tr("Inbox", "Bandeja de entrada")}
        note={tr("Newest first, up to 200 messages", "Primero los más recientes, hasta 200 mensajes")}
        tools={
          <span className="set-filters">
            <select value={kind} onChange={(e) => setKind(e.target.value)} aria-label={tr("Type", "Tipo")}>
              <option value="">{tr("All types", "Todos los tipos")}</option>
              {Object.entries(KIND).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
            <select value={status} onChange={(e) => setStatus(e.target.value)} aria-label={tr("Status", "Estado")}>
              <option value="">{tr("All statuses", "Todos los estados")}</option>
              {Object.entries(STATUS).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </span>
        }
      >
        {error && (
          <div className="error-box" role="alert">
            {error}{" "}
            <button type="button" onClick={reload}>
              {tr("Retry", "Reintentar")}
            </button>
          </div>
        )}
        {!rows && !error && <Loading height={64} />}
        {rows?.length === 0 && (
          <div className="set-empty">
            <h3>{tr("No feedback", "Sin feedback")}</h3>
            <p>
              {filtered
                ? tr("No message matches these filters.", "Ningún mensaje coincide con estos filtros.")
                : tr(
                    "Messages that people send from your app with the SDK appear here.",
                    "Aquí aparecen los mensajes que las personas envían desde tu app con el SDK.",
                  )}
            </p>
          </div>
        )}
        {rows && rows.length > 0 && (
          <div className={`set-inbox${loading ? " loading" : ""}`}>
            <div>
              <ul className="set-messages">
                {rows.slice(0, shown).map((f) => (
                  <li key={f.id}>
                    <button
                      type="button"
                      className={f.status === "new" ? "new" : undefined}
                      aria-current={twoPanes && f === open ? "true" : undefined}
                      aria-expanded={twoPanes ? undefined : f === open}
                      aria-controls={f === open ? messageId : undefined}
                      onClick={() => setChosen(!twoPanes && f === open ? null : f.id)}
                    >
                      <span className="sub">
                        {KIND[f.kind] ?? f.kind} · {date(f.created_at)}
                        <span className="spacer" />
                        <span>{STATUS[f.status] ?? f.status}</span>
                      </span>
                      {(twoPanes || f !== open) && <span className="set-excerpt">{f.message}</span>}
                    </button>
                    {!twoPanes && f === open && message}
                  </li>
                ))}
              </ul>
              {rows.length > shown && (
                <button type="button" className="more set-after" onClick={() => setShown(shown + MORE)}>
                  {tr(`Show ${Math.min(MORE, rows.length - shown)} more`, `Ver ${Math.min(MORE, rows.length - shown)} más`)}
                </button>
              )}
            </div>
            {twoPanes && message}
          </div>
        )}
      </Section>
      <Outcome status={saved} error={failure} />
    </>
  );
};
