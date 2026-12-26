// The figures at the end of the Overview, and how each one is measured.
import { useId, useState } from "react";
import type { Module, Overview } from "../../api.ts";
import { Coverage, CoverageLine, DefinitionList, type MetricId } from "../../definitions.tsx";
import { compact, int, money, pct } from "../../format.ts";
import { tr } from "../../locale.ts";
import { Facts, Section } from "../../section.tsx";

export const MoreReadings = ({ data, days, modules }: { data: Overview; days: number; modules: Module[] }) => {
  const [explained, setExplained] = useState(false);
  const definitions = useId();
  const k = data.kpis;
  const uses = (module: Module) => modules.includes(module);
  /** Keeps what is there for a module out of the page of an app without it. */
  const when = <T,>(on: boolean, ...items: T[]) => (on ? items : []);
  const facts = [
    ...when(
      uses("analytics"),
      { label: tr("Daily active users", "Usuarios activos al día"), value: compact(k.dau) },
      { label: tr("Weekly active users", "Usuarios activos a la semana"), value: compact(k.wau) },
      { label: tr("Monthly active users", "Usuarios activos al mes"), value: compact(k.mau) },
      { label: tr("Stickiness, DAU / MAU", "Recurrencia, DAU / MAU"), value: k.mau ? pct(k.dau / k.mau) : "—" },
    ),
    ...when(uses("errors") && (uses("analytics") || k.crashFreeUsers !== null), {
      label: tr("Crash-free users", "Usuarios sin fallos"),
      value: pct(k.crashFreeUsers),
    }),
    ...when(uses("revenue") && uses("analytics"), {
      label: tr("Revenue per user (ARPU)", "Ingresos por usuario (ARPU)"),
      value: money(k.arpu),
    }),
    ...when(uses("revenue"), {
      label: tr("Active subscriptions", "Suscripciones activas"),
      value: int(k.activeSubscriptions),
    }),
    ...when(uses("feedback"), { label: tr("New feedback", "Feedback nuevo"), value: int(k.newFeedback) }),
  ];
  const metrics: MetricId[] = [
    ...when<MetricId>(uses("analytics"), "activeUsers", "newUsers", "dauWauMau", "sessions"),
    ...when<MetricId>(uses("revenue"), "netRevenue", "mrr", "activeSubscriptions"),
    ...when<MetricId>(uses("revenue") && uses("analytics"), "arpu"),
  ];
  if (facts.length === 0) return null;
  return (
    <Section
      title={tr("More readings", "Más lecturas")}
      tools={
        metrics.length > 0 && (
          <button type="button" aria-expanded={explained} aria-controls={definitions} onClick={() => setExplained(!explained)}>
            {tr("How these are measured", "Cómo se miden")}
          </button>
        )
      }
    >
      <Facts items={facts} />
      <div id={definitions} className="definitions" hidden={!explained}>
        <p>
          {tr(
            `Figures cover ${days} days, today included. Changes compare the ${days} complete days that end yesterday with the ${days} days before them.`,
            `Las cifras abarcan ${days} días, hoy incluido. Los cambios comparan los ${days} días completos que acaban ayer con los ${days} anteriores.`,
          )}
        </p>
        <DefinitionList metrics={metrics} />
        {data.coverage && (
          <Coverage>
            {uses("analytics") && (
              <>
                <CoverageLine
                  label={tr("Sessions attributed to a user", "Sesiones atribuidas a un usuario")}
                  part={data.coverage.sessionsWithUser}
                  total={data.coverage.sessions}
                />
                <CoverageLine
                  label={tr("Active users with a user ID (not anonymous)", "Usuarios activos con ID de usuario (no anónimos)")}
                  part={data.coverage.identifiedUsers}
                  total={data.coverage.users}
                />
                <CoverageLine
                  label={tr("Events attributed to a user", "Eventos atribuidos a un usuario")}
                  part={data.coverage.eventsWithUser}
                  total={data.coverage.events}
                />
              </>
            )}
            {uses("revenue") && (
              <CoverageLine
                label={tr("Purchases matched to app usage", "Compras asociadas al uso de la app")}
                part={data.coverage.linkedRevenueEvents}
                total={data.coverage.revenueEvents}
              />
            )}
          </Coverage>
        )}
      </div>
    </Section>
  );
};
