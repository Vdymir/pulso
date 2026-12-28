// The questions of a release comparison: which two, when, for whom and what to measure.
import { type FormEvent, useState } from "react";
import type { ComparisonOptions, ReleaseField, ReleaseOption, Sides } from "../../api.ts";
import type { DayRange } from "../../csv.ts";
import { counted, platformName } from "../../format.ts";
import { tr } from "../../locale.ts";
import { FilterEditor } from "../PropertyFilters.tsx";
import {
  type Choice,
  defaultPair,
  fieldFor,
  FIELDS,
  type Goals,
  NO_STEP,
  optionsOf,
  pair,
  problem,
  SEGMENTS,
  type Step,
} from "./draft.ts";

const MAX_STEPS = 10;
export const SIDE_NAMES: Sides<string> = {
  baseline: tr("Baseline", "Referencia"),
  candidate: tr("Candidate", "Candidata"),
};
const SIDES = ["baseline", "candidate"] as const;

const Hours = ({
  label,
  value,
  max,
  onChange,
}: {
  label: string;
  value: number;
  max: number;
  onChange: (hours: number) => void;
}) => (
  <label className="field">
    <span>{label}</span>
    <input
      type="number"
      min={1}
      max={max}
      value={value}
      onChange={(e) => onChange(Math.min(max, Math.max(1, Math.round(Number(e.target.value)) || 24)))}
    />
  </label>
);

const Dates = ({ side, value, onChange }: { side: string; value: DayRange; onChange: (value: DayRange) => void }) => (
  <fieldset className="plain compare-dates">
    <legend>{tr(`${side}, UTC days`, `${side}, días UTC`)}</legend>
    <label className="field">
      <span>{tr("From", "Desde")}</span>
      <input type="date" required value={value.from} onChange={(e) => onChange({ ...value, from: e.target.value })} />
    </label>
    <label className="field">
      <span>{tr("To", "Hasta")}</span>
      <input type="date" required value={value.to} onChange={(e) => onChange({ ...value, to: e.target.value })} />
    </label>
  </fieldset>
);

export const EventRule = ({
  appId,
  label,
  none,
  names,
  step,
  onChange,
  onRemove,
}: {
  appId: string;
  label: string;
  /** What choosing no event means. */
  none: string;
  names: string[];
  step: Step;
  onChange: (step: Step) => void;
  onRemove?: () => void;
}) => (
  <div className="explore-rule">
    <span className="explore-rule-name">{label}</span>
    {/* Property names belong to an event: a new event starts without filters. */}
    <select value={step.event} aria-label={label} onChange={(e) => onChange({ event: e.target.value, where: [] })}>
      <option value="">{none}</option>
      {[...(step.event && !names.includes(step.event) ? [step.event] : []), ...names].map((name) => (
        <option key={name} value={name}>
          {name}
        </option>
      ))}
    </select>
    {step.event && (
      <FilterEditor
        appId={appId}
        event={step.event}
        filters={step.where}
        onChange={(where) => onChange({ ...step, where })}
        label={label}
      />
    )}
    {onRemove && (
      <button type="button" className="quiet" onClick={onRemove} aria-label={tr(`Remove: ${label}`, `Quitar: ${label}`)}>
        {tr("Remove", "Quitar")}
      </button>
    )}
  </div>
);

export const CompareForm = ({
  appId,
  options,
  names,
  choice,
  goals,
  loading,
  stale,
  onChoice,
  onGoals,
  onSubmit,
}: {
  appId: string;
  options: ComparisonOptions;
  /** Events of the app. */
  names: string[];
  choice: Choice;
  goals: Goals;
  loading: boolean;
  /** The result on screen is from before these changes. */
  stale: boolean;
  onChoice: (choice: Choice) => void;
  onGoals: (goals: Goals) => void;
  onSubmit: () => void;
}) => {
  const [more, setMore] = useState(false);
  const list = optionsOf(options, choice.platform, choice.field);
  const wrong = problem(choice, goals);
  const choose = (platform: string, field: ReleaseField) => {
    const next = optionsOf(options, platform, field);
    onChoice({ ...choice, platform, field, ...pair(next, defaultPair(next)), segment: {} });
  };
  const release = (side: "baseline" | "candidate") => {
    const value = choice[side];
    const gone: ReleaseOption[] =
      value && !list.some((x) => x.value === value) ? [{ value, users: 0, firstSeen: 0, lastSeen: 0 }] : [];
    return (
      <label className="field">
        <span>{SIDE_NAMES[side]}</span>
        <select
          value={value}
          onChange={(e) => {
            const next = pair(list, { baseline: choice.baseline, candidate: choice.candidate, [side]: e.target.value });
            onChoice({ ...choice, ...next, dates: { ...choice.dates, [side]: next.dates[side] } });
          }}
        >
          {!value && <option value="">{tr("Choose…", "Elige…")}</option>}
          {[...gone, ...list].map((x) => (
            <option key={x.value} value={x.value}>
              {x.value}
              {x.users > 0 && ` (${counted(x.users, tr("person", "persona"), tr("people", "personas"))})`}
            </option>
          ))}
        </select>
      </label>
    );
  };
  const setStep = (i: number, step: Step) => onGoals({ ...goals, steps: goals.steps.map((s, j) => (j === i ? step : s)) });

  return (
    <form
      className="card explore-panel compare-form"
      aria-label={tr("Releases to compare", "Versiones que comparar")}
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        if (!wrong) onSubmit();
      }}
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
              <option key={id} value={id} disabled={id !== choice.field && optionsOf(options, choice.platform, id).length < 2}>
                {label}
              </option>
            ))}
          </select>
        </label>
        {release("baseline")}
        {release("candidate")}
        <label className="field">
          <span>{tr("Dates", "Fechas")}</span>
          <select value={choice.mode} onChange={(e) => onChoice({ ...choice, mode: e.target.value as Choice["mode"] })}>
            <option value="concurrent">{tr("While both were in use", "Mientras las dos estaban en uso")}</option>
            <option value="historical">{tr("Separate dates for each", "Fechas propias para cada una")}</option>
          </select>
        </label>
      </div>
      {choice.mode === "historical" && (
        <div className="compare-fields">
          {SIDES.map((side) => (
            <Dates
              key={side}
              side={SIDE_NAMES[side]}
              value={choice.dates[side]}
              onChange={(dates) => onChoice({ ...choice, dates: { ...choice.dates, [side]: dates } })}
            />
          ))}
        </div>
      )}
      <details className="compare-more" open={more} onToggle={(e) => setMore(e.currentTarget.open)}>
        <summary>{tr("Who and what to measure", "A quién y qué medir")}</summary>
        <div className="explore-rules">
          <div className="compare-fields">
            <label className="field">
              <span>{tr("People", "Personas")}</span>
              <select value={choice.users} onChange={(e) => onChoice({ ...choice, users: e.target.value as Choice["users"] })}>
                <option value="all">{tr("Everyone", "Todas")}</option>
                <option value="new">{tr("New in these dates", "Nuevas en estas fechas")}</option>
                <option value="returning">{tr("Already used the app", "Ya usaban la app")}</option>
              </select>
            </label>
            {SEGMENTS.map(({ id, label, any }) => {
              const values = optionsOf(options, choice.platform, id);
              if (values.length === 0) return null;
              return (
                <label className="field" key={id}>
                  <span>{label}</span>
                  <select
                    value={choice.segment[id] ?? ""}
                    onChange={(e) => {
                      const { [id]: _, ...others } = choice.segment;
                      onChoice({ ...choice, segment: e.target.value ? { ...others, [id]: e.target.value } : others });
                    }}
                  >
                    <option value="">{any}</option>
                    {values.map(({ value }) => (
                      <option key={value} value={value}>
                        {value}
                      </option>
                    ))}
                  </select>
                </label>
              );
            })}
            <Hours
              label={tr("Follow each person for (hours)", "Seguir a cada persona (horas)")}
              value={goals.followUpHours}
              max={720}
              onChange={(followUpHours) => onGoals({ ...goals, followUpHours })}
            />
          </div>
          <EventRule
            appId={appId}
            label={tr("Conversion", "Conversión")}
            none={tr("Do not measure", "No medir")}
            names={names}
            step={goals.conversion}
            onChange={(conversion) => onGoals({ ...goals, conversion })}
          />
          <EventRule
            appId={appId}
            label={tr("Activation", "Activación")}
            none={tr("Do not measure", "No medir")}
            names={names}
            step={goals.activation}
            onChange={(activation) => onGoals({ ...goals, activation })}
          />
          {goals.steps.map((step, i) => (
            <EventRule
              key={i}
              appId={appId}
              label={tr(`Funnel step ${i + 1}`, `Paso ${i + 1} del embudo`)}
              none={tr("Select an event…", "Elige un evento…")}
              names={names}
              step={step}
              onChange={(next) => setStep(i, next)}
              onRemove={() =>
                // A funnel has at least two steps, so without the second there is no funnel.
                onGoals({ ...goals, steps: goals.steps.length > 2 ? goals.steps.filter((_, j) => j !== i) : [] })
              }
            />
          ))}
          <div className="compare-fields">
            {goals.steps.length > 0 && (
              <Hours
                label={tr("Time to finish the funnel (hours)", "Tiempo para acabar el embudo (horas)")}
                value={goals.windowHours}
                max={2160}
                onChange={(windowHours) => onGoals({ ...goals, windowHours })}
              />
            )}
            <button
              type="button"
              disabled={goals.steps.length >= MAX_STEPS}
              onClick={() =>
                onGoals({ ...goals, steps: goals.steps.length > 0 ? [...goals.steps, NO_STEP] : [NO_STEP, NO_STEP] })
              }
            >
              {goals.steps.length > 0 ? tr("Add step", "Añadir paso") : tr("Add a funnel", "Añadir un embudo")}
            </button>
          </div>
        </div>
      </details>
      <div className="row">
        <button type="submit" className="primary" disabled={wrong !== null || loading}>
          {tr("Compare", "Comparar")}
        </button>
        <span className="sub" role="status">
          {wrong ??
            (stale
              ? tr("The result below is from before these changes.", "El resultado de abajo es anterior a estos cambios.")
              : "")}
        </span>
      </div>
    </form>
  );
};
