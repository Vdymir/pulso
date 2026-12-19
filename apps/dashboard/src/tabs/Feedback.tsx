import { tr } from "../locale.ts";
import { useEffect, useState } from "react";
import { type TabProps, UserLink } from "../AppView.tsx";
import { api, apiBlobUrl, type FeedbackItem } from "../api.ts";
import { date } from "../format.ts";
import { useApi } from "../hooks.ts";

const KIND: Record<string, string> = { bug: "Bug", idea: tr("Feature request", "Mejora"), other: tr("Other", "Otro") };
const STATUS: Record<string, string> = {
  new: tr("New", "Nuevo"),
  planned: tr("Planned", "Planificado"),
  done: tr("Done", "Hecho"),
  dismissed: tr("Dismissed", "Descartado"),
};

const Screenshot = ({ appId, id }: { appId: string; id: string }) => {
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
      <img className="thumb" src={url} alt={tr("Attached screenshot", "Captura adjunta")} onClick={() => setOpen(true)} />
      {open && (
        <div className="modal" onClick={() => setOpen(false)}>
          <img
            src={url}
            alt={tr("Attached screenshot", "Captura adjunta")}
            style={{ maxWidth: "90vw", maxHeight: "90vh", borderRadius: 8 }}
          />
        </div>
      )}
    </>
  );
};

export const FeedbackTab = ({ app }: TabProps) => {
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
        <h2>Feedback</h2>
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
          <div className="stack" style={{ gap: 4, flex: 1, minWidth: 240 }}>
            <div className="row small">
              <span className="badge">{KIND[f.kind] ?? f.kind}</span>
              <span className="muted">{date(f.created_at)}</span>
              <span className="muted">
                {f.platform ?? ""} {f.app_version ?? ""}
              </span>
              <UserLink appId={app.id} userKey={f.user_key} />
              {f.email && <a href={`mailto:${f.email}`}>{f.email}</a>}
            </div>
            <div style={{ whiteSpace: "pre-wrap" }}>{f.message}</div>
            {Array.isArray(f.metadata?.recentErrors) && (f.metadata.recentErrors as unknown[]).length > 0 && (
              <details>
                <summary className="muted small">{tr("Recent errors attached", "Errores recientes adjuntos")}</summary>
                <pre>{JSON.stringify(f.metadata.recentErrors, null, 2)}</pre>
              </details>
            )}
          </div>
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
        </article>
      ))}
    </section>
  );
};
