import "./styles/setup.css";
import type { AppInfo } from "./api.ts";
import { useApi } from "./hooks.ts";
import { tr } from "./locale.ts";
import { PageHead } from "./section.tsx";
import { useAccess } from "./session.tsx";
import { Members } from "./access/Members.tsx";
import { Tokens } from "./access/Tokens.tsx";

/** Members and API tokens. Only principals with the admin permission reach it; the server checks too. */
export const AccessScreen = () => {
  const { can, principal } = useAccess();
  const admin = can("admin");
  const { data: apps } = useApi<AppInfo[]>(admin ? "/api/apps" : null);
  if (!admin)
    return (
      <div className="error-box" role="alert">
        {tr("Only admins can manage access.", "Solo los administradores pueden gestionar el acceso.")}{" "}
        <a href="#/">{tr("Back to the portfolio", "Volver al portafolio")}</a>
      </div>
    );
  return (
    <div className="stack">
      <PageHead title={tr("Access", "Acceso")}>
        <span className="period">{tr("Who can use this dashboard and the API", "Quién puede usar este dashboard y la API")}</span>
      </PageHead>
      <Members apps={apps ?? []} selfId={principal?.kind === "member" ? principal.id : null} />
      <Tokens apps={apps ?? []} />
    </div>
  );
};
