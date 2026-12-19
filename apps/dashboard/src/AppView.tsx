import { useState } from "react";
import type { AppInfo } from "./api.ts";
import { go, useApi, useStored } from "./hooks.ts";
import { RangeFilter } from "./RangeFilter.tsx";
import { ErrorsTab } from "./tabs/Errors.tsx";
import { LiveTab } from "./tabs/Live.tsx";
import { ExperimentsTab } from "./tabs/Experiments.tsx";
import { EventsTab } from "./tabs/Events.tsx";
import { FeedbackTab } from "./tabs/Feedback.tsx";
import { FlagsTab } from "./tabs/Flags.tsx";
import { FunnelsTab } from "./tabs/Funnels.tsx";
import { OverviewTab } from "./tabs/Overview.tsx";
import { PerformanceTab } from "./tabs/Performance.tsx";
import { RetentionTab } from "./tabs/Retention.tsx";
import { RevenueTab } from "./tabs/Revenue.tsx";
import { SettingsTab } from "./tabs/Settings.tsx";
import { UsersTab } from "./tabs/Users.tsx";

export interface TabProps {
  app: AppInfo;
  days: number;
  sub: string[];
  reloadApp: () => void;
}

const TABS: { id: string; label: string; ranged: boolean; Component: (p: TabProps) => React.ReactNode }[] = [
  { id: "resumen", label: "Resumen", ranged: true, Component: OverviewTab },
  { id: "eventos", label: "Eventos", ranged: true, Component: EventsTab },
  { id: "live", label: "En vivo", ranged: false, Component: LiveTab },
  { id: "experimentos", label: "Experimentos", ranged: true, Component: ExperimentsTab },
  { id: "embudos", label: "Embudos", ranged: true, Component: FunnelsTab },
  { id: "retencion", label: "Retención", ranged: false, Component: RetentionTab },
  { id: "errores", label: "Errores", ranged: true, Component: ErrorsTab },
  { id: "rendimiento", label: "Rendimiento", ranged: true, Component: PerformanceTab },
  { id: "ingresos", label: "Ingresos", ranged: true, Component: RevenueTab },
  { id: "feedback", label: "Feedback", ranged: false, Component: FeedbackTab },
  { id: "usuarios", label: "Usuarios", ranged: false, Component: UsersTab },
  { id: "flags", label: "Flags", ranged: false, Component: FlagsTab },
  { id: "ajustes", label: "Ajustes", ranged: false, Component: SettingsTab },
];

export const AppView = ({ appId, tab, sub }: { appId: string; tab: string; sub: string[] }) => {
  const { data: app, error, reload } = useApi<AppInfo>(`/api/apps/${encodeURIComponent(appId)}`);
  const [days, setDays] = useStored("pulso:days", 30);
  const [userSearch, setUserSearch] = useState("");
  const current = TABS.find((t) => t.id === tab) ?? (TABS[0] as (typeof TABS)[number]);

  if (error) return <div className="error-box">{error}</div>;
  if (!app || app.id !== appId) return <div className="empty">Cargando…</div>;
  const Component = current.Component;
  return (
    <div>
      <div className="row">
        <a href="#/" className="muted">
          Portafolio
        </a>
        <span className="muted">/</span>
        <h1>{app.name}</h1>
      </div>
      <nav className="tabs">
        {TABS.map((t) => (
          <a key={t.id} href={`#/apps/${app.id}/${t.id}`} className={t.id === current.id ? "active" : undefined}>
            {t.label}
          </a>
        ))}
      </nav>
      <div className="filters" style={{ marginBottom: 16 }}>
        {current.ranged && <RangeFilter days={days} onChange={setDays} />}
        <span className="spacer" />
        <form
          className="row"
          onSubmit={(e) => {
            e.preventDefault();
            if (userSearch.trim()) go(`/apps/${app.id}/usuarios/${encodeURIComponent(userSearch.trim())}`);
          }}
        >
          <input
            value={userSearch}
            onChange={(e) => setUserSearch(e.target.value)}
            placeholder="Buscar usuario (userId)"
            aria-label="Buscar usuario"
          />
          <button type="submit">Ver</button>
        </form>
      </div>
      <Component key={app.id} app={app} days={days} sub={sub} reloadApp={reload} />
    </div>
  );
};

/** Enlace a la línea de tiempo de un usuario. */
export const UserLink = ({ appId, userKey }: { appId: string; userKey: string | null | undefined }) =>
  userKey ? (
    <a href={`#/apps/${appId}/usuarios/${encodeURIComponent(userKey)}`} onClick={(e) => e.stopPropagation()}>
      {userKey.length > 28 ? `${userKey.slice(0, 26)}…` : userKey}
    </a>
  ) : (
    <span className="muted">—</span>
  );
