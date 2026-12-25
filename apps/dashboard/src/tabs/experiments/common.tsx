// What the experiment screens share: links, formats and states.
import type { ReactNode } from "react";
import type { ExperimentArm, ExperimentStatus, SavedExperiment } from "../../api.ts";
import { isoDay } from "../../csv.ts";
import { shortDay } from "../../format.ts";
import { decimal, tr } from "../../locale.ts";

export type ExperimentResult = ExperimentArm;
export const pp = (x: number) => (x > 0 ? "+" : "") + decimal(x * 100, 2);
export const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));
export const base = (appId: string) => `/api/apps/${encodeURIComponent(appId)}/experiments/saved`;
export const experimentPath = (appId: string, id: string) => `/apps/${appId}/experiments/${encodeURIComponent(id)}`;

export const STATUS_LABEL: Record<ExperimentStatus, string> = {
  draft: tr("Draft", "Borrador"),
  running: tr("Running", "En curso"),
  stopped: tr("Stopped", "Detenido"),
};

/** The state in words, with the date that matters while it runs. */
export const stateText = (e: SavedExperiment) =>
  e.status !== "running" || e.end === null
    ? STATUS_LABEL[e.status]
    : e.end < Date.now()
      ? tr("Running, past its planned end", "En curso, pasado su fin previsto")
      : tr(`Running until ${shortDay(isoDay(e.end))}`, `En curso hasta el ${shortDay(isoDay(e.end))}`);

export const BackLink = ({ appId }: { appId: string }) => (
  <a className="explore-back" href={`#/apps/${appId}/experiments`}>
    {tr("← All experiments", "← Todos los experimentos")}
  </a>
);

export const Problem = ({ children, retry }: { children: ReactNode; retry: () => void }) => (
  <div className="error-box" role="alert">
    {children}{" "}
    <button type="button" onClick={retry}>
      {tr("Retry", "Reintentar")}
    </button>
  </div>
);
