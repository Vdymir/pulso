import { tr } from "./locale.ts";
import { useRef, useState } from "react";
import {
  Activity,
  ArrowLeft,
  ArrowRight,
  BellRing,
  ChartNoAxesCombined,
  ChartSpline,
  CircleAlert,
  ClipboardList,
  Flag,
  FlaskConical,
  Funnel,
  Gauge,
  LayoutDashboard,
  LayoutPanelLeft,
  MessagesSquare,
  Megaphone,
  Radio,
  Rocket,
  Search,
  Settings,
  ShieldCheck,
  Users,
  Wallet,
  X,
  type LucideIcon,
} from "lucide-react";
import type { AppInfo } from "./api.ts";
import { CsvScope } from "./CsvButton.tsx";
import { go, useApi, useStored } from "./hooks.ts";
import { RangeFilter } from "./RangeFilter.tsx";
import { AlertsTab } from "./tabs/Alerts.tsx";
import { AttributionTab } from "./tabs/Attribution.tsx";
import { ErrorsTab } from "./tabs/Errors.tsx";
import { LiveTab } from "./tabs/Live.tsx";
import { ExperimentsTab } from "./tabs/Experiments.tsx";
import { EventsTab } from "./tabs/Events.tsx";
import { FeedbackTab } from "./tabs/Feedback.tsx";
import { FlagsTab } from "./tabs/Flags.tsx";
import { FunnelsTab } from "./tabs/Funnels.tsx";
import { OverviewTab } from "./tabs/Overview.tsx";
import { PerformanceTab } from "./tabs/Performance.tsx";
import { PrivacyTab } from "./tabs/Privacy.tsx";
import { RetentionTab } from "./tabs/Retention.tsx";
import { ReleasesTab } from "./tabs/Releases.tsx";
import { ReportsTab } from "./tabs/Reports.tsx";
import { RevenueTab } from "./tabs/Revenue.tsx";
import { HealthTab } from "./tabs/Health.tsx";
import { SettingsTab } from "./tabs/Settings.tsx";
import { SurveysTab } from "./tabs/Surveys.tsx";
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

interface Section {
  id: string;
  label: string;
  icon: LucideIcon;
  ranged: boolean;
  Component: (props: TabProps) => React.ReactNode;
}

const groups: { label: string; sections: Section[] }[] = [
  {
    label: tr("Analytics", "Analítica"),
    sections: [
      { id: "overview", label: tr("Overview", "Resumen"), icon: LayoutDashboard, ranged: true, Component: OverviewTab },
      { id: "reports", label: tr("Reports", "Informes"), icon: LayoutPanelLeft, ranged: false, Component: ReportsTab },
      { id: "events", label: tr("Events", "Eventos"), icon: ChartNoAxesCombined, ranged: true, Component: EventsTab },
      { id: "live", label: tr("Live", "En vivo"), icon: Radio, ranged: false, Component: LiveTab },
      { id: "funnels", label: tr("Funnels", "Embudos"), icon: Funnel, ranged: true, Component: FunnelsTab },
      {
        id: "attribution",
        label: tr("Attribution", "Atribución"),
        icon: Megaphone,
        ranged: true,
        Component: AttributionTab,
      },
      { id: "retention", label: tr("Retention", "Retención"), icon: ChartSpline, ranged: false, Component: RetentionTab },
      { id: "users", label: tr("Users", "Usuarios"), icon: Users, ranged: false, Component: UsersTab },
    ],
  },
  {
    label: tr("Business", "Negocio"),
    sections: [
      { id: "revenue", label: tr("Revenue", "Ingresos"), icon: Wallet, ranged: true, Component: RevenueTab },
      {
        id: "experiments",
        label: tr("Experiments", "Experimentos"),
        icon: FlaskConical,
        ranged: true,
        Component: ExperimentsTab,
      },
      { id: "flags", label: "Flags", icon: Flag, ranged: false, Component: FlagsTab },
    ],
  },
  {
    label: tr("Quality", "Calidad"),
    sections: [
      { id: "errors", label: tr("Errors", "Errores"), icon: CircleAlert, ranged: true, Component: ErrorsTab },
      { id: "releases", label: tr("Releases", "Versiones"), icon: Rocket, ranged: true, Component: ReleasesTab },
      { id: "performance", label: tr("Performance", "Rendimiento"), icon: Gauge, ranged: true, Component: PerformanceTab },
      { id: "feedback", label: "Feedback", icon: MessagesSquare, ranged: false, Component: FeedbackTab },
      { id: "surveys", label: tr("Surveys", "Encuestas"), icon: ClipboardList, ranged: false, Component: SurveysTab },
    ],
  },
  {
    label: tr("Configuration", "Configuración"),
    sections: [
      { id: "sdk-health", label: tr("SDK health", "Salud del SDK"), icon: Activity, ranged: false, Component: HealthTab },
      { id: "alerts", label: tr("Alerts", "Alertas"), icon: BellRing, ranged: false, Component: AlertsTab },
      { id: "privacy", label: tr("Privacy", "Privacidad"), icon: ShieldCheck, ranged: false, Component: PrivacyTab },
      { id: "settings", label: tr("Settings", "Ajustes"), icon: Settings, ranged: false, Component: SettingsTab },
    ],
  },
];
const sections = groups.flatMap((group) => group.sections);

function UserSearch({ appId }: { appId: string }) {
  const [expanded, setExpanded] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const label = tr("Find a user by ID", "Buscar usuario por ID");
  return (
    <div className="user-search">
      <button
        type="button"
        className="search-toggle"
        ref={toggle}
        aria-label={label}
        aria-expanded={expanded}
        aria-controls="user-lookup"
        onClick={() => {
          setExpanded(!expanded);
          if (!expanded) requestAnimationFrame(() => input.current?.focus());
        }}
      >
        {expanded ? <X size={18} /> : <Search size={18} />}
      </button>
      <form
        role="search"
        id="user-lookup"
        className={expanded ? "expanded" : undefined}
        onKeyDown={(e) => {
          if (e.key === "Escape" && expanded) {
            setExpanded(false);
            toggle.current?.focus();
          }
        }}
        onSubmit={(e) => {
          e.preventDefault();
          const key = input.current?.value.trim();
          if (key) go(`/apps/${appId}/users/${encodeURIComponent(key)}`);
        }}
      >
        <Search size={16} />
        <input ref={input} required type="search" placeholder={label} aria-label={label} />
        <button type="submit" aria-label={tr("View timeline", "Ver línea de tiempo")}>
          <ArrowRight size={16} />
        </button>
      </form>
    </div>
  );
}

export const AppView = ({ appId, tab, sub }: { appId: string; tab: string; sub: string[] }) => {
  const { data: app, error, reload } = useApi<AppInfo>(`/api/apps/${encodeURIComponent(appId)}`);
  const [days, setDays] = useStored("pulso:days", 30);
  const current = sections.find((t) => t.id === (legacyTabs[tab] ?? tab)) ?? sections[0]!;

  if (error)
    return (
      <div className="error-box" role="alert">
        {error} <button onClick={reload}>{tr("Retry", "Reintentar")}</button>
      </div>
    );
  if (!app || app.id !== appId) return <div className="empty">{tr("Loading…", "Cargando…")}</div>;
  const Component = current.Component;
  const title = tr("App sections", "Secciones de la app");
  return (
    <div className="workspace">
      <div className="app-nav">
        <div className="app-context">
          <a href="#/" className="back-link">
            <ArrowLeft size={15} />
            {tr("Portfolio", "Portafolio")}
          </a>
          <h1 title={app.name}>{app.name}</h1>
        </div>
        <nav className="tabs" aria-label={title}>
          {groups.map(({ label, sections }) => (
            <div key={label} className="nav-group">
              <div className="nav-label">{label}</div>
              {sections.map(({ id, label, icon: Icon }) => (
                <a key={id} href={`#/apps/${app.id}/${id}`} aria-current={id === current.id ? "page" : undefined}>
                  <Icon size={17} strokeWidth={1.7} />
                  {label}
                </a>
              ))}
            </div>
          ))}
        </nav>
        <select
          className="section-select"
          aria-label={title}
          value={current.id}
          onChange={(e) => go(`/apps/${app.id}/${e.target.value}`)}
        >
          {groups.map(({ label, sections }) => (
            <optgroup key={label} label={label}>
              {sections.map(({ id, label }) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
      </div>
      <section className="workspace-content" id="report" aria-label={current.label} tabIndex={-1}>
        <div className="report-tools">
          <h2>{current.label}</h2>
          {current.ranged && <RangeFilter days={days} onChange={setDays} />}
          {current.id !== "users" && <UserSearch key={current.id} appId={app.id} />}
        </div>
        <CsvScope value={app.name}>
          <Component key={app.id} app={app} days={days} sub={sub} reloadApp={reload} />
        </CsvScope>
      </section>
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
