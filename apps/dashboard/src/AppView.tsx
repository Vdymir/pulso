import { tr } from "./locale.ts";
import { useMemo } from "react";
import type { AppInfo } from "./api.ts";
import { CsvScope } from "./CsvButton.tsx";
import { useApi, useDays } from "./hooks.ts";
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

interface AppSection extends Omit<NavItem, "href"> {
  /** Shows the date range. */
  ranged?: boolean;
  /** Its figures show how they changed, so the period says what they are compared with. */
  compared?: boolean;
  Component: (props: TabProps) => React.ReactNode;
}

/** Grouped by the question each section answers. */
const groups: { label: string | null; sections: AppSection[] }[] = [
  {
    label: null,
    sections: [
      { id: "overview", en: "Overview", es: "Resumen", ranged: true, compared: true, Component: OverviewTab },
      { id: "reports", en: "Reports", es: "Informes", Component: ReportsTab },
      { id: "live", en: "Live", es: "En vivo", Component: LiveTab },
    ],
  },
  {
    label: tr("Behavior", "Comportamiento"),
    sections: [
      { id: "events", en: "Events", es: "Eventos", ranged: true, Component: EventsTab },
      { id: "funnels", en: "Funnels", es: "Embudos", ranged: true, Component: FunnelsTab },
      { id: "retention", en: "Retention", es: "Retención", Component: RetentionTab },
      { id: "attribution", en: "Attribution", es: "Atribución", ranged: true, Component: AttributionTab },
    ],
  },
  {
    label: tr("People", "Personas"),
    sections: [
      { id: "users", en: "Users", es: "Usuarios", Component: UsersTab },
      { id: "feedback", en: "Feedback", es: "Feedback", Component: FeedbackTab },
      { id: "surveys", en: "Surveys", es: "Encuestas", Component: SurveysTab },
    ],
  },
  {
    label: tr("Stability", "Estabilidad"),
    sections: [
      { id: "errors", en: "Errors", es: "Errores", ranged: true, Component: ErrorsTab },
      { id: "releases", en: "Releases", es: "Versiones", ranged: true, Component: ReleasesTab },
      { id: "performance", en: "Performance", es: "Rendimiento", ranged: true, Component: PerformanceTab },
    ],
  },
  {
    label: tr("Business", "Negocio"),
    sections: [
      { id: "revenue", en: "Revenue", es: "Ingresos", ranged: true, Component: RevenueTab },
      { id: "experiments", en: "Experiments", es: "Experimentos", ranged: true, Component: ExperimentsTab },
      { id: "flags", en: "Flags", es: "Flags", Component: FlagsTab },
    ],
  },
  {
    label: tr("Setup", "Configuración"),
    sections: [
      { id: "alerts", en: "Alerts", es: "Alertas", Component: AlertsTab },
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
  const nav = useMemo(
    () =>
      groups.map(({ label, sections }) => ({
        label,
        items: sections.map(({ id, en, es }) => ({ id, en, es, href: `#/apps/${appId}/${id}` })),
      })),
    [appId],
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
            <Period days={days} compared={current.compared} />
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

/** Enlace a la línea de tiempo de un usuario. */
export const UserLink = ({ appId, userKey }: { appId: string; userKey: string | null | undefined }) =>
  userKey ? (
    <a href={`#/apps/${appId}/users/${encodeURIComponent(userKey)}`} onClick={(e) => e.stopPropagation()}>
      {userKey.length > 28 ? `${userKey.slice(0, 26)}…` : userKey}
    </a>
  ) : (
    <span className="muted">—</span>
  );
