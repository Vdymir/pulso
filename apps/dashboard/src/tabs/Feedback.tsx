import { tr } from "../locale.ts";
import { useEffect, useId, useState } from "react";
import { Dialog } from "../Dialog.tsx";
import { type TabProps, UserLink } from "../AppView.tsx";
import { api, apiBlobUrl, type FeedbackItem } from "../api.ts";
import { date } from "../format.ts";
import { useApi } from "../hooks.ts";
import { useAccess } from "../session.tsx";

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
          <div className="row">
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

export const FeedbackTab = ({ app }: TabProps) => {
  const { can } = useAccess();
  const [kind, setKind] = useState("");
  const [status, setStatus] = useState("");
  const { data, error, loading, setData } = useApi<FeedbackItem[]>(
    `/api/apps/${app.id}/feedback${status ? `?status=${status}` : ""}`,
  );
  if (error) return <div className="error-box">{error}</div>;
  if (!data) return <div className="empty">{tr("Loading…", "Cargando…")}</div>;
  const rows = data.filter((f) => !kind || f.kind === kind);
  const update = async (f: FeedbackItem, next: string) => {
    await api(`/api/apps/${app.id}/feedback/${f.id}`, { method: "PATCH", body: { status: next } });
    setData(data.map((x) => (x.id === f.id ? { ...x, status: next } : x)));
  };
  return (
    <section className={`card stack${loading ? " loading" : ""}`}>
      <div className="row">
        <h2>{tr("Inbox", "Bandeja de entrada")}</h2>
        <span className="spacer" />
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
      </div>
      {rows.length === 0 && <div className="empty">{tr("No feedback", "Sin feedback")}</div>}
      {rows.map((f) => (
        <article
          key={f.id}
          className="row"
          style={{ alignItems: "flex-start", borderBottom: "1px solid var(--grid)", paddingBottom: 12 }}
        >
          {f.has_screenshot ? <Screenshot appId={app.id} id={f.id} /> : null}
          <div className="stack" style={{ gap: 4, flex: 1, minWidth: "min(240px, 100%)" }}>
            <div className="row small">
              <span className="badge">{KIND[f.kind] ?? f.kind}</span>
              <span className="muted">{date(f.created_at)}</span>
              <span className="muted">
                {f.platform ?? ""} {f.app_version ?? ""}
              </span>
              <UserLink appId={app.id} userKey={f.user_key} />
              {f.email && <a href={`mailto:${f.email}`}>{f.email}</a>}
            </div>
            <div style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{f.message}</div>
            {Array.isArray(f.metadata?.recentErrors) && (f.metadata.recentErrors as unknown[]).length > 0 && (
              <details>
                <summary className="muted small">{tr("Recent errors attached", "Errores recientes adjuntos")}</summary>
                <pre>{JSON.stringify(f.metadata.recentErrors, null, 2)}</pre>
              </details>
            )}
          </div>
          {can("write") ? (
            <select
              value={f.status}
              onChange={(e) => void update(f, e.target.value)}
              aria-label={tr("Feedback status", "Estado del feedback")}
            >
              {Object.entries(STATUS).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          ) : (
            <span className="badge">{STATUS[f.status] ?? f.status}</span>
          )}
        </article>
      ))}
    </section>
  );
};
