import { tr } from "./locale.ts";
import { useEffect, useMemo } from "react";
import type { AppInfo, Module } from "./api.ts";
import { CsvScope } from "./CsvButton.tsx";
import { useApi, useDays } from "./hooks.ts";
import { ALL_MODULES, modulesOf, rememberedModules, rememberModules, shows } from "./modules.ts";
import { RangeFilter } from "./RangeFilter.tsx";
import { Loading, Period } from "./section.tsx";
import { type NavItem, Shell } from "./shell.tsx";
import { AlertsTab } from "./tabs/Alerts.tsx";
import { AttributionTab } from "./tabs/Attribution.tsx";
import { ErrorsTab } from "./tabs/Errors.tsx";
import { LiveTab } from "./tabs/Live.tsx";
import { ExperimentsTab } from "./tabs/Experiments.tsx";
import { EventsTab } from "./tabs/Events.tsx";
import { FeedbackTab } from "./tabs/Feedback.tsx";
import { FlagsTab } from "./tabs/Flags.tsx";
import { FunnelsTab } from "./tabs/Funnels.tsx";
import { OtaTab } from "./tabs/Ota.tsx";
import { OverviewTab } from "./tabs/Overview.tsx";
import { PerformanceTab } from "./tabs/Performance.tsx";
import { PrivacyTab } from "./tabs/Privacy.tsx";
import { RetentionTab } from "./tabs/Retention.tsx";
import { ReleaseViews } from "./tabs/releases/ReleaseViews.tsx";
import { ReportsTab } from "./tabs/Reports.tsx";
import { RevenueTab } from "./tabs/Revenue.tsx";
import { HealthTab } from "./tabs/Health.tsx";
import { ServicesTab } from "./tabs/Services.tsx";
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

interface AppSection extends Omit<NavItem, "href"> {
  /** Shows the date range. */
  ranged?: boolean;
  /** The modules it needs, all of them. Without any it always shows. */
  needs?: Module[];
  Component: (props: TabProps) => React.ReactNode;
}

/** Grouped by the question each section answers. */
const groups: { label: string | null; sections: AppSection[] }[] = [
  {
    label: null,
    sections: [
      { id: "overview", en: "Overview", es: "Resumen", ranged: true, Component: OverviewTab },
      { id: "reports", en: "Reports", es: "Informes", needs: ["analytics"], Component: ReportsTab },
      { id: "live", en: "Live", es: "En vivo", needs: ["analytics"], Component: LiveTab },
    ],
  },
  {
    label: tr("Behavior", "Comportamiento"),
    sections: [
      { id: "events", en: "Events", es: "Eventos", ranged: true, needs: ["analytics"], Component: EventsTab },
      { id: "funnels", en: "Funnels", es: "Embudos", ranged: true, needs: ["analytics"], Component: FunnelsTab },
      { id: "retention", en: "Retention", es: "Retención", needs: ["analytics"], Component: RetentionTab },
      { id: "attribution", en: "Attribution", es: "Atribución", ranged: true, needs: ["analytics"], Component: AttributionTab },
    ],
  },
  {
    label: tr("People", "Personas"),
    sections: [
      { id: "users", en: "Users", es: "Usuarios", needs: ["analytics"], Component: UsersTab },
      { id: "feedback", en: "Feedback", es: "Feedback", needs: ["feedback"], Component: FeedbackTab },
      { id: "surveys", en: "Surveys", es: "Encuestas", needs: ["feedback", "analytics"], Component: SurveysTab },
    ],
  },
  {
    label: tr("Stability", "Estabilidad"),
    sections: [
      { id: "errors", en: "Errors", es: "Errores", ranged: true, needs: ["errors"], Component: ErrorsTab },
      { id: "releases", en: "Releases", es: "Versiones", ranged: true, needs: ["errors"], Component: ReleaseViews },
      {
        id: "performance",
        en: "Performance",
        es: "Rendimiento",
        ranged: true,
        needs: ["performance"],
        Component: PerformanceTab,
      },
    ],
  },
  {
    label: tr("Business", "Negocio"),
    sections: [
      { id: "revenue", en: "Revenue", es: "Ingresos", ranged: true, needs: ["revenue"], Component: RevenueTab },
      {
        id: "experiments",
        en: "Experiments",
        es: "Experimentos",
        ranged: true,
        needs: ["flags", "analytics"],
        Component: ExperimentsTab,
      },
      { id: "flags", en: "Flags", es: "Flags", needs: ["flags"], Component: FlagsTab },
    ],
  },
  {
    label: tr("Setup", "Configuración"),
    sections: [
      { id: "alerts", en: "Alerts", es: "Alertas", Component: AlertsTab },
      { id: "services", en: "Services", es: "Servicios", Component: ServicesTab },
      { id: "ota", en: "OTA updates", es: "Actualizaciones OTA", ranged: true, Component: OtaTab },
      { id: "sdk-health", en: "SDK health", es: "Salud del SDK", Component: HealthTab },
      { id: "privacy", en: "Privacy", es: "Privacidad", Component: PrivacyTab },
      { id: "settings", en: "Settings", es: "Ajustes", Component: SettingsTab },
    ],
  },
];
const sections = groups.flatMap((group) => group.sections);

export const AppView = ({ appId, tab, sub }: { appId: string; tab: string; sub: string[] }) => {
  const { data, error, reload } = useApi<AppInfo>(`/api/apps/${encodeURIComponent(appId)}`);
  const [days, setDays] = useDays();
  const app = data?.id === appId ? data : null;
  const current = sections.find((t) => t.id === (legacyTabs[tab] ?? tab)) ?? sections[0]!;
  const modules = useMemo(() => (app ? modulesOf(app) : (rememberedModules(appId) ?? ALL_MODULES)), [app, appId]);
  useEffect(() => {
    if (app) rememberModules(app.id, modulesOf(app));
  }, [app]);
  const nav = useMemo(
    () =>
      groups
        .map(({ label, sections }) => ({
          label,
          // A link can still open a hidden section, such as a user from an error. While open, it is listed.
          items: sections
            .filter((s) => shows(modules, s.needs) || s.id === current.id)
            .map(({ id, en, es }) => ({ id, en, es, href: `#/apps/${appId}/${id}` })),
        }))
        .filter((group) => group.items.length > 0),
    [appId, modules, current.id],
  );
  const Component = current.Component;
  return (
    <Shell
      app={{ id: appId, name: app?.name ?? "…" }}
      nav={nav}
      current={current.id}
      title={tr(current.en, current.es)}
      tools={
        current.ranged && (
          <>
            <Period days={days} />
            <RangeFilter days={days} onChange={setDays} />
          </>
        )
      }
    >
      {error ? (
        <div className="error-box" role="alert">
          {error} <button onClick={reload}>{tr("Retry", "Reintentar")}</button>
        </div>
      ) : !app ? (
        <Loading />
      ) : (
        <CsvScope value={app.name}>
          <Component key={app.id} app={app} days={days} sub={sub} reloadApp={reload} />
        </CsvScope>
      )}
    </Shell>
  );
};

/** Link to a person's timeline. */
export const UserLink = ({ appId, userKey }: { appId: string; userKey: string | null | undefined }) =>
  userKey ? (
    <a href={`#/apps/${appId}/users/${encodeURIComponent(userKey)}`} onClick={(e) => e.stopPropagation()}>
      {userKey.length > 28 ? `${userKey.slice(0, 26)}…` : userKey}
    </a>
  ) : (
    <span className="muted">—</span>
  );
