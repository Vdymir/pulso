import "./styles/setup.css";
import { useEffect, useRef } from "react";
import { tr } from "./locale.ts";
import { PageHead, Tabs } from "./section.tsx";
import { useAccess } from "./session.tsx";
import { SystemStatus } from "./System.tsx";
import { ActivityLog } from "./security/ActivityLog.tsx";
import { Probes } from "./security/Probes.tsx";
import { Recommendations } from "./security/Recommendations.tsx";

export { describeEntry } from "./security/describe-entry.ts";
export { dayOf } from "./security/ActivityLog.tsx";

/** Recommendations, the activity log, the system status and the external probes. Only principals with the admin permission reach it; the server checks too. */
export const SecurityScreen = ({ view, sub }: { view: string | undefined; sub: string[] }) => {
  const { can } = useAccess();
  const tab = view === "activity" || view === "system" || view === "probes" ? view : "checks";
  const first = useRef(true);
  useEffect(() => {
    // Moving between sections replaces the content below the tabs: put focus on its heading.
    if (first.current) {
      first.current = false;
      return;
    }
    document.getElementById(`security-${tab}`)?.querySelector<HTMLElement>("h2")?.focus();
  }, [tab]);

  if (!can("admin"))
    return (
      <div className="error-box" role="alert">
        {tr("Only admins can see security.", "Solo los administradores pueden ver la seguridad.")}{" "}
        <a href="#/">{tr("Back to the portfolio", "Volver al portafolio")}</a>
      </div>
    );
  return (
    <div className="stack">
      <PageHead title={tr("Security", "Seguridad")}>
        <span className="period">
          {tr("How this server is set up and who did what", "Cómo está configurado este servidor y quién hizo qué")}
        </span>
      </PageHead>
      <Tabs
        label={tr("Security sections", "Secciones de seguridad")}
        current={tab}
        items={[
          { id: "checks", label: tr("Checks", "Comprobaciones"), href: "#/security" },
          { id: "activity", label: tr("Activity log", "Registro de actividad"), href: "#/security/activity" },
          { id: "system", label: tr("System", "Sistema"), href: "#/security/system" },
          { id: "probes", label: tr("External probes", "Sondas externas"), href: "#/security/probes" },
        ]}
      />
      {tab === "activity" ? (
        <ActivityLog key={sub[0] ?? ""} initialCategory={sub[0]} />
      ) : tab === "system" ? (
        <SystemStatus />
      ) : tab === "probes" ? (
        <Probes />
      ) : (
        <Recommendations />
      )}
    </div>
  );
};
