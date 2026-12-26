// Where the app runs and what people do in it, or its most common issues without analytics.
import type { Breakdown, Issue, Module, Overview } from "../../api.ts";
import type { TabProps } from "../../AppView.tsx";
import type { LatestRelease } from "../../attention.ts";
import { BarList, type Column, DataTable } from "../../charts.tsx";
import { CsvButton } from "../../CsvButton.tsx";
import { spanOf } from "../../csv.ts";
import { compact, counted, platformName } from "../../format.ts";
import { tr } from "../../locale.ts";
import { Section } from "../../section.tsx";
import { breakdownColumns, CrashFree, type Named, namedColumns } from "./columns.tsx";

export const Tables = ({
  app,
  data,
  modules,
  latest,
  issues,
}: {
  app: TabProps["app"];
  data: Overview;
  modules: Module[];
  latest: LatestRelease[];
  /** Null while they load, when they failed or when the app does not use errors. */
  issues: Issue[] | null;
}) => {
  const analytics = modules.includes("analytics");
  const stability = modules.includes("errors");
  const range = spanOf(data.daily);
  const link = (section: string) => `#/apps/${app.id}/${section}`;
  const versionColumns = breakdownColumns(tr("Version", "Versión"), stability);
  const platformColumns: Column<Breakdown>[] = [
    ...breakdownColumns(tr("Platform", "Plataforma"), stability, platformName),
    ...(stability
      ? [
          {
            key: "latest",
            label: tr("On the latest release", "En la última versión"),
            num: true,
            render: (r: Breakdown) => <CrashFree value={latest.find((l) => l.platform === r.value)?.release.crashFreeSessions} />,
          },
        ]
      : []),
  ];
  const eventColumns = namedColumns(tr("Event", "Evento"));
  const screenColumns = namedColumns(tr("Screen", "Pantalla"));
  const reached = (r: Pick<Named, "users">) => counted(r.users, tr("user", "usuario"), tr("users", "usuarios"));
  const eventLink = (r: Named) => link(`events/${encodeURIComponent(r.name)}`);
  // Versions and platforms are counted by session, so without any there is nothing to break down.
  const counts = analytics || (stability && data.kpis.sessions > 0);
  const common = [...(issues ?? [])].sort((a, b) => b.events - a.events).slice(0, 8);
  if (!counts && common.length === 0) return null;
  return (
    <div className="cols">
      {counts && (
        <>
          <Section
            title={tr("Releases", "Versiones")}
            tools={
              <CsvButton
                report="versions"
                title={tr("Versions", "Versiones")}
                columns={versionColumns}
                rows={data.versions}
                range={range}
              />
            }
          >
            <DataTable rows={data.versions} columns={versionColumns} limit={10} />
          </Section>
          <Section
            title={tr("Platforms", "Plataformas")}
            tools={
              <CsvButton
                report="platforms"
                title={tr("Platforms", "Plataformas")}
                columns={platformColumns}
                rows={data.platforms}
                range={range}
              />
            }
          >
            <DataTable rows={data.platforms} columns={platformColumns} />
          </Section>
        </>
      )}
      {analytics ? (
        <>
          {" "}
          <Section
            title={tr("Top events", "Eventos más frecuentes")}
            tools={
              <CsvButton
                report="top-events"
                title={tr("Top events", "Eventos más frecuentes")}
                columns={eventColumns}
                rows={data.topEvents}
                range={range}
              />
            }
          >
            <BarList
              rows={data.topEvents.slice(0, 8)}
              mono
              label={(r) => r.name}
              value={(r) => r.count}
              format={compact}
              detail={reached}
              href={eventLink}
            />
          </Section>
          <Section
            title={tr("Top screens", "Pantallas más vistas")}
            tools={
              <CsvButton
                report="top-screens"
                title={tr("Most viewed screens", "Pantallas más vistas")}
                columns={screenColumns}
                rows={data.topScreens}
                range={range}
              />
            }
          >
            <BarList
              rows={data.topScreens.slice(0, 8)}
              label={(r) => r.name}
              value={(r) => r.count}
              format={compact}
              detail={reached}
              href={eventLink}
            />
          </Section>
        </>
      ) : (
        common.length > 0 && (
          <Section title={tr("Most common issues", "Incidencias más frecuentes")}>
            <BarList
              rows={common}
              mono
              label={(i) => i.type}
              value={(i) => i.events}
              format={compact}
              detail={reached}
              href={(i) => link(`errors/${i.id}`)}
            />
          </Section>
        )
      )}
    </div>
  );
};
