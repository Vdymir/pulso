// Runs a report and loads what its trends compare with.
import { useEffect, useRef, useState } from "react";
import { api, type ReportDefinition, type ReportRun } from "../../api.ts";
import { useExtra, useReleases } from "../../hooks.ts";
import { isMetric, type Results, type TrendExtras } from "./blocks.tsx";
import { errorText } from "./model.ts";

const isRun = (x: unknown): x is ReportRun => Array.isArray((x as ReportRun | null)?.widgets);
export const byId = (run: ReportRun | null): Results => new Map((run?.widgets ?? []).map((w) => [w.id, w]));

/** Runs the definition on the server whenever it changes, keeping the last result while the next one loads. */
export const useReportRun = (appId: string, definition: ReportDefinition) => {
  const [run, setRun] = useState<ReportRun | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const seq = useRef(0);
  const key = JSON.stringify(definition);
  useEffect(() => {
    const id = ++seq.current;
    setLoading(true);
    const timer = setTimeout(() => {
      api<ReportRun>(`/api/apps/${encodeURIComponent(appId)}/reports/preview`, { method: "POST", body: JSON.parse(key) })
        .then((r) => {
          if (id !== seq.current) return;
          setRun(r);
          setError(null);
        })
        .catch((e: unknown) => {
          if (id === seq.current) setError(errorText(e));
        })
        .finally(() => {
          if (id === seq.current) setLoading(false);
        });
    }, 250);
    return () => clearTimeout(timer);
  }, [appId, key, attempt]);
  return { run, error, loading, retry: () => setAttempt((n) => n + 1) };
};

/**
 * What a recorder adds to the trends of a report: the figure of each one for the whole period with its change, and the
 * releases. Both arrive after the report and are left out when they fail.
 */
export const useTrendExtras = (appId: string, definition: ReportDefinition, run: ReportRun | null): TrendExtras => {
  const trends = definition.widgets.filter(isMetric).filter((w) => w.type === "trend");
  const needed = run !== null && trends.length > 0;
  const totals = useExtra(needed ? `/api/apps/${encodeURIComponent(appId)}/reports/preview` : null, isRun, {
    range: definition.range,
    filters: definition.filters,
    widgets: trends.map(({ id, metric, event }) => ({ id, type: "kpi", metric, ...(event ? { event } : {}) })),
  }).data;
  const age = run ? Math.ceil((Date.now() - run.range.from) / 86_400_000) : 1;
  const releases = useReleases(appId, needed ? Math.min(Math.max(age, 1), 365) : null).flags;
  return { totals: byId(totals), days: run?.range.days ?? 1, releases };
};
