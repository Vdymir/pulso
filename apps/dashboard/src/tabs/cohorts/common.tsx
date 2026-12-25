// What the cohort screens share: links, sizes and errors.
import type { CohortMembership } from "../../api.ts";
import { int, pct } from "../../format.ts";
import { tr } from "../../locale.ts";

export const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));
export const base = (appId: string) => `/api/apps/${encodeURIComponent(appId)}/cohorts`;
export const listPath = (appId: string) => `/apps/${appId}/users/cohorts`;
export const cohortPath = (appId: string, id: string) => `${listPath(appId)}/${encodeURIComponent(id)}`;

export const BackLink = ({ appId }: { appId: string }) => (
  <a className="explore-back" href={`#${listPath(appId)}`}>
    {tr("← All cohorts", "← Todas las cohortes")}
  </a>
);

export const shareOf = (m: CohortMembership) => pct(m.population ? m.size / m.population : null);
export const sizeText = (m: CohortMembership) =>
  tr(
    `${int(m.size)} of ${int(m.population)} active users (${shareOf(m)})`,
    `${int(m.size)} de ${int(m.population)} usuarios activos (${shareOf(m)})`,
  );
export const isMembership = (x: unknown): x is CohortMembership => typeof (x as CohortMembership | null)?.size === "number";
