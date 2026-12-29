// The incidents of backend services in which this issue happened. It is only a coincidence in time.
import type { IssueServiceIncidents } from "../../api.ts";
import { type Column, DataTable } from "../../charts.tsx";
import { date, int, pct } from "../../format.ts";
import { useExtra } from "../../hooks.ts";
import { tr } from "../../locale.ts";
import { Section } from "../../section.tsx";
import { incidentUrl } from "../services/Incidents.tsx";

const isAnswer = (x: unknown): x is IssueServiceIncidents =>
  typeof x === "object" && x !== null && Array.isArray((x as IssueServiceIncidents).incidents);

/** Nothing at all without any, which is what most issues have. */
export const ServiceIncidents = ({ appId, issueId }: { appId: string; issueId: string }) => {
  const { data } = useExtra(`/api/apps/${appId}/issues/${encodeURIComponent(issueId)}/service-incidents`, isAnswer);
  if (!data || data.incidents.length === 0) return null;
  const during = data.incidents.reduce((sum, x) => sum + x.occurrences, 0);
  const columns: Column<IssueServiceIncidents["incidents"][number]>[] = [
    {
      key: "service",
      label: tr("Service", "Servicio"),
      render: (x) => (
        <>
          <a className="go" href={incidentUrl(appId, x.id)}>
            {x.service}
          </a>
          <div className="sub">
            {x.environment}, {x.monitor}
          </div>
        </>
      ),
    },
    { key: "from", label: tr("Began", "Empezó"), render: (x) => date(x.startedAt) },
    {
      key: "to",
      label: tr("Ended", "Terminó"),
      render: (x) => (x.endedAt === null ? tr("Still open", "Sigue abierto") : date(x.endedAt)),
    },
    { key: "n", label: tr("Occurrences meanwhile", "Veces mientras tanto"), num: true, render: (x) => int(x.occurrences) },
  ];
  return (
    <Section
      title={tr("Services down at the same time", "Servicios caídos a la vez")}
      note={tr(`Last ${data.days} days`, `Últimos ${data.days} días`)}
    >
      <DataTable rows={data.incidents} columns={columns} limit={5} />
      <p className="muted">
        {tr(
          `Those incidents took ${pct(data.timeShare)} of the time, and ${int(during)} of the ${int(data.occurrences)} occurrences were in them. That they coincide does not say that one caused the other: open an incident to see what else is known.`,
          `Esos incidentes ocuparon el ${pct(data.timeShare)} del tiempo, y ${int(during)} de las ${int(data.occurrences)} veces cayeron en ellos. Que coincidan no dice que uno causara la otra: abre un incidente para ver qué más se sabe.`,
        )}
      </p>
    </Section>
  );
};
