// What to do with the releases that are reaching people now. It only recommends: nothing on this page changes a rollout.
import "../../styles/explore.css";
import "../../styles/setup.css";
import "./compare.css";
import "./advice.css";
import { type FormEvent, useMemo, useState } from "react";
import {
  api,
  type AppInfo,
  type ComparisonOptions,
  type EventStat,
  type RecommendationRequest,
  type ReleaseField,
  type ReleaseRecommendation,
  type ReleaseRecommendations,
} from "../../api.ts";
import { isoDay } from "../../csv.ts";
import { platformName } from "../../format.ts";
import { useApi } from "../../hooks.ts";
import { tr } from "../../locale.ts";
import { Loading, Section } from "../../section.tsx";
import { useAccess } from "../../session.tsx";
import { Advice } from "./Advice.tsx";
import { AdviceSettings } from "./AdviceSettings.tsx";
import { SIDE_NAMES } from "./CompareForm.tsx";
import { type Choice, defaultPair, fieldFor, FIELDS, firstChoice, NO_GOALS, optionsOf, pair, problem } from "./draft.ts";
import { Incidents } from "./Incidents.tsx";

const releasePath = (appId: string) => `/api/apps/${encodeURIComponent(appId)}/release-recommendations`;

/** Two releases that Pulso does not distribute, such as versions of a store, or any other pair. */
const AskForTwo = ({
  appId,
  options,
  settings,
}: {
  appId: string;
  options: ComparisonOptions;
  settings: ReleaseRecommendations["settings"];
}) => {
  const [choice, setChoice] = useState<Choice | null>(() => firstChoice(options));
  const [since, setSince] = useState("");
  const [answer, setAnswer] = useState<ReleaseRecommendation | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!choice) return null;
  const list = optionsOf(options, choice.platform, choice.field);
  const choose = (platform: string, field: ReleaseField) => {
    const next = optionsOf(options, platform, field);
    setChoice({ ...choice, platform, field, ...pair(next, defaultPair(next)) });
    setSince("");
  };
  // The day it was first seen is only a start: people know when they released it.
  const day = since || isoDay(list.find((x) => x.value === choice.candidate)?.firstSeen ?? Date.now());
  const wrong = problem(choice, NO_GOALS);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (wrong) return;
    setBusy(true);
    setError(null);
    const body: RecommendationRequest = {
      platform: choice.platform,
      baseline: { [choice.field]: choice.baseline },
      candidate: { [choice.field]: choice.candidate },
      since: day,
      segment: {},
    };
    try {
      setAnswer(await api<ReleaseRecommendation>(releasePath(appId), { method: "POST", body }));
    } catch (err) {
      setAnswer(null);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Section
        title={tr("Two other releases", "Otras dos versiones")}
        note={tr("Such as versions from a store", "Como las versiones de una tienda")}
      >
        <form
          className="compare-form"
          aria-label={tr("Releases to evaluate", "Versiones que evaluar")}
          onSubmit={(e) => void submit(e)}
        >
          <div className="compare-fields">
            <label className="field">
              <span>{tr("Platform", "Plataforma")}</span>
              <select value={choice.platform} onChange={(e) => choose(e.target.value, fieldFor(options, e.target.value))}>
                {options.platforms.map(({ platform }) => (
                  <option key={platform} value={platform}>
                    {platformName(platform)}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>{tr("Compare by", "Comparar por")}</span>
              <select value={choice.field} onChange={(e) => choose(choice.platform, e.target.value as ReleaseField)}>
                {FIELDS.map(({ id, label }) => (
                  <option
                    key={id}
                    value={id}
                    disabled={id !== choice.field && optionsOf(options, choice.platform, id).length < 2}
                  >
                    {label}
                  </option>
                ))}
              </select>
            </label>
            {(["baseline", "candidate"] as const).map((side) => (
              <label className="field" key={side}>
                <span>{SIDE_NAMES[side]}</span>
                <select
                  value={choice[side]}
                  onChange={(e) => {
                    setChoice({ ...choice, [side]: e.target.value });
                    if (side === "candidate") setSince("");
                  }}
                >
                  {!choice[side] && <option value="">{tr("Choose…", "Elige…")}</option>}
                  {list.map(({ value }) => (
                    <option key={value} value={value}>
                      {value}
                    </option>
                  ))}
                </select>
              </label>
            ))}
            <label className="field">
              <span>{tr("Candidate since (UTC)", "Candidata desde (UTC)")}</span>
              <input type="date" required max={isoDay(Date.now())} value={day} onChange={(e) => setSince(e.target.value)} />
            </label>
          </div>
          <div className="row">
            <button className="primary" disabled={wrong !== null || busy}>
              {busy ? tr("Evaluating…", "Evaluando…") : tr("Evaluate", "Evaluar")}
            </button>
            <span className="sub" role="status">
              {wrong}
            </span>
          </div>
        </form>
        {error && (
          <div className="error-box" role="alert">
            {error}
          </div>
        )}
      </Section>
      {answer && <Advice appId={appId} data={answer} settings={settings} />}
    </>
  );
};

export const Recommendations = ({ app }: { app: AppInfo }) => {
  const { can } = useAccess();
  const { data, error, reload } = useApi<ReleaseRecommendations>(releasePath(app.id));
  const options = useApi<ComparisonOptions>(`/api/apps/${app.id}/release-comparison/options?days=90`);
  const events = useApi<{ track: EventStat[]; screen: EventStat[] }>(`/api/apps/${app.id}/events?days=90`);
  const [editing, setEditing] = useState(false);
  const names = useMemo(
    () => [...new Set([...(events.data?.track ?? []), ...(events.data?.screen ?? [])].map((e) => e.name))].sort(),
    [events.data],
  );
  if (!data)
    return error ? (
      <div className="error-box" role="alert">
        {error}{" "}
        <button type="button" onClick={reload}>
          {tr("Retry", "Reintentar")}
        </button>
      </div>
    ) : (
      <Loading rows={4} height={58} />
    );
  const { settings, recommendations } = data;
  return (
    <>
      <p className="sub explore-prose">
        {tr(
          "Each OTA update is compared with the one that everyone had before, every 6 hours. This describes a difference, not its cause. Pulso changes no rollout by itself, unless you allow automatic pauses in OTA updates.",
          "Cada actualización OTA se compara cada 6 horas con la que todos tenían antes. Esto describe una diferencia, no su causa. Pulso no cambia ninguna distribución por su cuenta, salvo que permitas las pausas automáticas en Actualizaciones OTA.",
        )}
      </p>
      {can("manage") && (
        <div className="row" hidden={editing}>
          <button type="button" onClick={() => setEditing(true)}>
            {tr("Change thresholds", "Cambiar umbrales")}
          </button>
          <a href={`#/apps/${app.id}/alerts`}>{tr("Get alerts about this", "Recibir alertas de esto")}</a>
        </div>
      )}
      {editing && (
        <AdviceSettings
          appId={app.id}
          settings={settings}
          names={names}
          onCancel={() => setEditing(false)}
          onDone={() => {
            setEditing(false);
            reload();
          }}
        />
      )}
      {recommendations.map((r) => (
        <Advice key={r.update?.id ?? r.plan.startedAt} appId={app.id} data={r} settings={settings} />
      ))}
      {recommendations.length === 0 && (
        <Section title={tr("No updates under evaluation", "Ninguna actualización en evaluación")}>
          <p className="empty">
            {tr(
              `OTA updates appear here for ${settings.evaluationDays} days after they are published, and while their rollout is open.`,
              `Las actualizaciones OTA aparecen aquí durante ${settings.evaluationDays} días desde que se publican, y mientras su distribución siga abierta.`,
            )}
          </p>
        </Section>
      )}
      <Incidents
        appId={app.id}
        platforms={options.data?.platforms.map((p) => p.platform) ?? []}
        canWrite={can("write")}
        onChange={reload}
      />
      {options.data && <AskForTwo appId={app.id} options={options.data} settings={settings} />}
    </>
  );
};
