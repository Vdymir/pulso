// Two releases side by side: what was different between the people seen running each one.
import "../../styles/explore.css";
import "../../styles/decide.css";
import "./compare.css";
import { useCallback, useEffect, useMemo, useState } from "react";
import { api, type AppInfo, type ComparisonOptions, type EventStat, type ReleaseComparison } from "../../api.ts";
import { useApi, useStored } from "../../hooks.ts";
import { tr } from "../../locale.ts";
import { Loading, Section } from "../../section.tsx";
import { omittedPlatformsText } from "./omitted.ts";
import { CompareForm } from "./CompareForm.tsx";
import { ComparisonResult } from "./ComparisonResult.tsx";
import { type Choice, firstChoice, type Goals, NO_GOALS, problem, requestOf } from "./draft.ts";

const Failure = ({ error, onRetry }: { error: string; onRetry: () => void }) => (
  <div className="error-box" role="alert">
    {error}{" "}
    <button type="button" onClick={onRetry}>
      {tr("Retry", "Reintentar")}
    </button>
  </div>
);

/** Asks for the comparison each time `body` changes, and keeps the last answer on screen meanwhile. */
const useComparison = (path: string, body: string | null) => {
  const [answer, setAnswer] = useState<{ of: string; data: ReleaseComparison } | null>(null);
  const [failure, setFailure] = useState<{ of: string; error: string } | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (body === null) return;
    let live = true;
    setFailure(null);
    api<ReleaseComparison>(path, { method: "POST", body: JSON.parse(body) as unknown }).then(
      (data) => live && setAnswer({ of: body, data }),
      (e: unknown) => live && setFailure({ of: body, error: e instanceof Error ? e.message : String(e) }),
    );
    return () => {
      live = false;
    };
  }, [path, body, tick]);
  const error = failure?.of === body ? (failure?.error ?? null) : null;
  return {
    data: answer?.data ?? null,
    error,
    loading: body !== null && answer?.of !== body && error === null,
    retry: useCallback(() => setTick((t) => t + 1), []),
  };
};

export const Compare = ({ app, days }: { app: AppInfo; days: number }) => {
  const [chosen, setChosen] = useState<Choice | null>(null);
  const [goals, setGoals] = useStored<Goals>(`pulso:comparison:${app.id}`, NO_GOALS);
  /** What was asked for with the button. Until then, the first choice is asked for alone. */
  const [asked, setAsked] = useState<{ choice: Choice | null; goals: Goals }>({ choice: null, goals });
  // Older releases are only in a longer period.
  const optionDays = chosen?.mode === "historical" ? 365 : days;
  const options = useApi<ComparisonOptions>(`/api/apps/${app.id}/release-comparison/options?days=${optionDays}`);
  const events = useApi<{ track: EventStat[]; screen: EventStat[] }>(`/api/apps/${app.id}/events?days=90`);
  const names = useMemo(
    () => [...new Set([...(events.data?.track ?? []), ...(events.data?.screen ?? [])].map((e) => e.name))].sort(),
    [events.data],
  );
  const first = useMemo(() => options.data && firstChoice(options.data), [options.data]);
  const choice = chosen ?? first;
  const body = (of: Choice | null, goals: Goals) =>
    of && problem(of, goals) === null ? JSON.stringify(requestOf(of, goals, days)) : null;
  const request = body(asked.choice ?? first, asked.goals);
  const result = useComparison(`/api/apps/${app.id}/release-comparison`, request);

  if (!options.data)
    return options.error ? <Failure error={options.error} onRetry={options.reload} /> : <Loading rows={4} height={58} />;
  if (!choice)
    return (
      <Section title={tr("Nothing to compare yet", "Aún no hay nada que comparar")}>
        <p className="empty">
          {tr(
            "No sessions, events or measurements in this period. Releases appear here once people use the app with analytics on.",
            "Sin sesiones, eventos ni mediciones en este periodo. Las versiones aparecen aquí cuando la gente usa la app con la analítica activada.",
          )}
        </p>
      </Section>
    );
  return (
    <>
      <p className="sub explore-prose">
        {tr(
          "This shows what was different between the people seen running each release, not what caused it. People who update early are not like the rest.",
          "Esto muestra qué fue distinto entre las personas vistas con cada versión, no qué lo causó. Quienes actualizan pronto no son como los demás.",
        )}
      </p>
      {!!options.data.omittedPlatforms && <p className="sub">{omittedPlatformsText(options.data.omittedPlatforms)}</p>}
      <CompareForm
        appId={app.id}
        options={options.data}
        names={names}
        choice={choice}
        goals={goals}
        loading={result.loading}
        stale={result.data !== null && body(choice, goals) !== request}
        onChoice={setChosen}
        onGoals={setGoals}
        onSubmit={() => setAsked({ choice, goals })}
      />
      {result.error && <Failure error={result.error} onRetry={result.retry} />}
      {result.data ? (
        <div className={`stack${result.loading ? " loading" : ""}`} aria-busy={result.loading}>
          <ComparisonResult app={app} data={result.data} loading={result.loading} />
        </div>
      ) : (
        result.loading && <Loading rows={4} height={58} />
      )}
    </>
  );
};
