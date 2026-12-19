import { tr } from "./locale.ts";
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
import { HealthTab } from "./tabs/Health.tsx";
import { SettingsTab } from "./tabs/Settings.tsx";
import { UsersTab } from "./tabs/Users.tsx";

export interface TabProps {
  app: AppInfo;
  days: number;
  sub: string[];
  reloadApp: () => void;
}

const legacyTabs: Record<string, string> = {
  resumen: "overview",
  eventos: "events",
  experimentos: "experiments",
  embudos: "funnels",
  retencion: "retention",
  errores: "errors",
  rendimiento: "performance",
  ingresos: "revenue",
  usuarios: "users",
  ajustes: "settings",
};

const TABS: { id: string; label: string; ranged: boolean; Component: (p: TabProps) => React.ReactNode }[] = [
  { id: "overview", label: tr("Overview", "Resumen"), ranged: true, Component: OverviewTab },
  { id: "events", label: tr("Events", "Eventos"), ranged: true, Component: EventsTab },
  { id: "live", label: tr("Live", "En vivo"), ranged: false, Component: LiveTab },
  { id: "experiments", label: tr("Experiments", "Experimentos"), ranged: true, Component: ExperimentsTab },
  { id: "funnels", label: tr("Funnels", "Embudos"), ranged: true, Component: FunnelsTab },
  { id: "retention", label: tr("Retention", "Retención"), ranged: false, Component: RetentionTab },
  { id: "errors", label: tr("Errors", "Errores"), ranged: true, Component: ErrorsTab },
  { id: "performance", label: tr("Performance", "Rendimiento"), ranged: true, Component: PerformanceTab },
  { id: "revenue", label: tr("Revenue", "Ingresos"), ranged: true, Component: RevenueTab },
  { id: "feedback", label: "Feedback", ranged: false, Component: FeedbackTab },
  { id: "users", label: tr("Users", "Usuarios"), ranged: false, Component: UsersTab },
  { id: "flags", label: "Flags", ranged: false, Component: FlagsTab },
  { id: "sdk-health", label: tr("SDK health", "Salud del SDK"), ranged: false, Component: HealthTab },
  { id: "settings", label: tr("Settings", "Ajustes"), ranged: false, Component: SettingsTab },
];

export const AppView = ({ appId, tab, sub }: { appId: string; tab: string; sub: string[] }) => {
  const { data: app, error, reload } = useApi<AppInfo>(`/api/apps/${encodeURIComponent(appId)}`);
  const [days, setDays] = useStored("pulso:days", 30);
  const [userSearch, setUserSearch] = useState("");
  const current = TABS.find((t) => t.id === (legacyTabs[tab] ?? tab)) ?? (TABS[0] as (typeof TABS)[number]);

  if (error) return <div className="error-box">{error}</div>;
  if (!app || app.id !== appId) return <div className="empty">{tr("Loading…", "Cargando…")}</div>;
  const Component = current.Component;
  return (
    <div>
      <div className="row">
        <a href="#/" className="muted">
          {tr("Portfolio", "Portafolio")}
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
            if (userSearch.trim()) go(`/apps/${app.id}/users/${encodeURIComponent(userSearch.trim())}`);
          }}
        >
          <input
            value={userSearch}
            onChange={(e) => setUserSearch(e.target.value)}
            placeholder={tr("Find a user by ID", "Buscar usuario (userId)")}
            aria-label={tr("Find a user", "Buscar usuario")}
          />
          <button type="submit">{tr("View", "Ver")}</button>
        </form>
      </div>
      <Component key={app.id} app={app} days={days} sub={sub} reloadApp={reload} />
    </div>
  );
};

/** Enlace a la línea de tiempo de un usuario. */
export const UserLink = ({ appId, userKey }: { appId: string; userKey: string | null | undefined }) =>
  userKey ? (
    <a href={`#/apps/${appId}/users/${encodeURIComponent(userKey)}`} onClick={(e) => e.stopPropagation()}>
      {userKey.length > 28 ? `${userKey.slice(0, 26)}…` : userKey}
    </a>
  ) : (
    <span className="muted">—</span>
  );
