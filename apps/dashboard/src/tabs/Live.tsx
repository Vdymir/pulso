import { useState, useEffect } from "react";
import type { TabProps } from "../AppView.tsx";
import { useApi } from "../hooks.ts";
type Row = { id: string; received_at: number; kind: string; name: string; platform: string; app_version: string; props: string };
export function LiveTab({ app }: TabProps) {
  const { data, error, reload } = useApi<Row[]>("/api/apps/" + app.id + "/live");
  const [paused, pause] = useState(false);
  useEffect(() => {
    if (paused) return;
    const timer = setInterval(() => {
      if (!document.hidden) reload();
    }, 3000);
    return () => clearInterval(timer);
  }, [paused, reload]);
  return (
    <section className="card stack">
      <div className="row">
        <h2>Últimos 50 eventos y pantallas</h2>
        <button onClick={() => pause(!paused)}>{paused ? "Reanudar" : "Pausar"}</button>
      </div>
      {error && <div className="error-box">{error}</div>}
      {data?.length === 0 && <p>Esperando el primer evento…</p>}
      {data?.map((row) => (
        <details key={row.id}>
          <summary>
            {new Date(row.received_at).toLocaleTimeString()} · {row.kind} · <strong>{row.name}</strong> · {row.platform}{" "}
            {row.app_version}
          </summary>
          <pre>{row.props ?? "{}"}</pre>
        </details>
      ))}
    </section>
  );
}
