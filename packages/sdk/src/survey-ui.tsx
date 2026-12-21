"use client";
// Optional, ready-to-use survey UI for React on the web (`@vdymirlabs/pulso-react/surveys`). It draws the five
// question types with plain HTML elements and records outcomes through the same client calls as the headless API
// (`surveyShown`, `dismissSurvey`, `completeSurvey`), so consent, persistence and "once per person" stay in the SDK.
// React Native apps keep using the headless `useSurvey()` hook: this module renders DOM elements.
import {
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { usePulso } from "./react.js";
import type { AnyPulsoClient, Survey, SurveyAnswer, SurveyAnswers, SurveyOutcomeStatus, SurveyQuestion } from "./types.js";

/** Every text the survey UI shows or announces. Pass some of them in `labels` to override the locale's defaults. */
export interface SurveyLabels {
  /** Accessible name of the close button. */
  close: string;
  submit: string;
  /** Submit button text while the answers are being saved. */
  sending: string;
  /** Marker next to the prompt of a required question. */
  required: string;
  /** Shown under a required question left unanswered. */
  requiredError: string;
  /** Hint under a multiple choice question. */
  selectAll: string;
  textPlaceholder: string;
  /** Ends of a `rating` scale when the survey gives no `lowLabel` or `highLabel`. */
  ratingLow: string;
  ratingHigh: string;
  /** Ends of an `nps` scale when the survey gives no `lowLabel` or `highLabel`. */
  npsLow: string;
  npsHigh: string;
  /** Accessible name of each point of a scale, such as "4 of 5". */
  scaleValue: (value: number, max: number) => string;
  /** Shown after the person submits the survey. */
  thanks: string;
}

export type SurveyLocale = "en" | "es";

export const surveyLabels: Record<SurveyLocale, SurveyLabels> = {
  en: {
    close: "Close survey",
    submit: "Submit",
    sending: "Sending…",
    required: "Required",
    requiredError: "Please answer this question.",
    selectAll: "Select all that apply.",
    textPlaceholder: "Type your answer",
    ratingLow: "Poor",
    ratingHigh: "Excellent",
    npsLow: "Not at all likely",
    npsHigh: "Extremely likely",
    scaleValue: (value, max) => `${value} of ${max}`,
    thanks: "Thanks for your feedback!",
  },
  es: {
    close: "Cerrar encuesta",
    submit: "Enviar",
    sending: "Enviando…",
    required: "Obligatoria",
    requiredError: "Responde esta pregunta.",
    selectAll: "Selecciona todas las que correspondan.",
    textPlaceholder: "Escribe tu respuesta",
    ratingLow: "Mala",
    ratingHigh: "Excelente",
    npsLow: "Nada probable",
    npsHigh: "Muy probable",
    scaleValue: (value, max) => `${value} de ${max}`,
    thanks: "¡Gracias por tu opinión!",
  },
};

/** Spanish for any `es` locale (`es`, `es-MX`…), English otherwise. */
const labelsFor = (locale: string | undefined, overrides: Partial<SurveyLabels> | undefined): SurveyLabels => ({
  ...surveyLabels[locale?.toLowerCase().startsWith("es") ? "es" : "en"],
  ...overrides,
});

/** The longest text answer the server accepts. */
const MAX_TEXT = 2000;

export interface SurveyDisplayProps {
  /** `en` (default) or `es`. Any `es-*` locale uses Spanish. */
  locale?: SurveyLocale | (string & {});
  /** Override some or all texts. */
  labels?: Partial<SurveyLabels>;
  /** Heading of the card. Defaults to the survey's name. */
  title?: ReactNode;
  /** A card fixed to the bottom corner of the window (default) or, with `false`, laid out where it is rendered. */
  floating?: boolean;
  /** Leave out the built-in stylesheet and style the `pulso-survey*` classes yourself. */
  unstyled?: boolean;
  className?: string;
  /** Move focus to the survey when it opens, so screen readers announce it. Default true. */
  autoFocus?: boolean;
  /** How long the thank-you message stays, in milliseconds. 0 closes the survey right after it is submitted. */
  thanksMs?: number;
}

export interface SurveyFormProps extends SurveyDisplayProps {
  survey: Survey;
  /** Receives valid answers keyed by question ID, without the optional questions left blank. */
  onSubmit: (answers: SurveyAnswers) => unknown;
  /** The person closed the survey without submitting it. */
  onDismiss: () => void;
  /** The thank-you message was closed, or the survey was submitted with `thanksMs: 0`. */
  onDone?: () => void;
}

type Draft = Partial<Record<string, SurveyAnswer>>;

const isAnswered = (value: SurveyAnswer | undefined): value is SurveyAnswer =>
  typeof value === "number" || (typeof value === "string" ? value.trim() !== "" : Array.isArray(value) && value.length > 0);

/** Answers in the shape `completeSurvey` expects, or the IDs of required questions left unanswered. */
export const collectSurveyAnswers = (
  survey: Survey,
  draft: Draft,
): { ok: true; answers: SurveyAnswers } | { ok: false; missing: string[] } => {
  const answers: SurveyAnswers = {};
  const missing: string[] = [];
  for (const question of survey.questions) {
    const value = draft[question.id];
    if (isAnswered(value)) answers[question.id] = typeof value === "string" ? value.trim() : value;
    else if (question.required) missing.push(question.id);
  }
  return missing.length ? { ok: false, missing } : { ok: true, answers };
};

const STYLES = `
.pulso-survey{--ps-accent:var(--pulso-survey-accent,#4f46e5);--ps-accent-fg:var(--pulso-survey-accent-text,#fff);--ps-bg:var(--pulso-survey-background,#fff);--ps-fg:var(--pulso-survey-text,#111827);--ps-muted:var(--pulso-survey-muted,#6b7280);--ps-border:var(--pulso-survey-border,#d1d5db);--ps-error:var(--pulso-survey-error,#b91c1c);box-sizing:border-box;background:var(--ps-bg);color:var(--ps-fg);border:1px solid var(--ps-border);border-radius:var(--pulso-survey-radius,12px);padding:16px;font:inherit;font-size:15px;line-height:1.4;box-shadow:0 10px 30px rgb(0 0 0/.15)}
@media (prefers-color-scheme:dark){.pulso-survey{--ps-bg:var(--pulso-survey-background,#1f2937);--ps-fg:var(--pulso-survey-text,#f9fafb);--ps-muted:var(--pulso-survey-muted,#9ca3af);--ps-border:var(--pulso-survey-border,#4b5563);--ps-error:var(--pulso-survey-error,#fca5a5);--ps-accent:var(--pulso-survey-accent,#818cf8);--ps-accent-fg:var(--pulso-survey-accent-text,#111827)}}
.pulso-survey *,.pulso-survey *::before,.pulso-survey *::after{box-sizing:border-box}
.pulso-survey--floating{position:fixed;right:16px;bottom:16px;z-index:var(--pulso-survey-z-index,1000);width:min(380px,calc(100vw - 32px));max-height:calc(100vh - 32px);overflow:auto}
.pulso-survey__header{display:flex;align-items:flex-start;justify-content:space-between;gap:8px;margin-bottom:8px}
.pulso-survey__title{margin:0;font-size:1.05em;font-weight:600}
.pulso-survey__title:focus{outline:none}
.pulso-survey__close{flex:none;border:0;background:none;color:var(--ps-muted);font:inherit;font-size:1.4em;line-height:1;width:32px;height:32px;border-radius:6px;cursor:pointer}
.pulso-survey__question{border:0;margin:0 0 16px;padding:0;min-width:0}
.pulso-survey__prompt{display:block;padding:0;margin-bottom:8px;font-weight:500}
.pulso-survey__required{color:var(--ps-muted);font-weight:400;font-size:.85em}
.pulso-survey__hint{margin:-4px 0 8px;color:var(--ps-muted);font-size:.85em}
.pulso-survey__error{margin:6px 0 0;color:var(--ps-error);font-size:.85em}
.pulso-survey__scale{display:flex;flex-wrap:wrap;gap:4px}
.pulso-survey__point{position:relative;flex:1 1 0;min-width:28px}
.pulso-survey__point span{display:flex;align-items:center;justify-content:center;height:36px;border:1px solid var(--ps-border);border-radius:6px;cursor:pointer;font-variant-numeric:tabular-nums}
.pulso-survey__point input:checked+span{background:var(--ps-accent);border-color:var(--ps-accent);color:var(--ps-accent-fg)}
.pulso-survey__ends{display:flex;justify-content:space-between;gap:8px;margin-top:4px;color:var(--ps-muted);font-size:.8em}
.pulso-survey__choices{display:grid;gap:6px}
.pulso-survey__choice{display:flex;align-items:center;gap:8px;cursor:pointer}
.pulso-survey__choice input{accent-color:var(--ps-accent);width:18px;height:18px;margin:0}
.pulso-survey__text{display:block;width:100%;min-height:72px;resize:vertical;padding:8px;border:1px solid var(--ps-border);border-radius:6px;background:transparent;color:inherit;font:inherit}
.pulso-survey [aria-invalid=true]+span,.pulso-survey textarea[aria-invalid=true]{border-color:var(--ps-error)}
.pulso-survey__submit{width:100%;height:40px;border:0;border-radius:8px;background:var(--ps-accent);color:var(--ps-accent-fg);font:inherit;font-weight:600;cursor:pointer}
.pulso-survey__submit:disabled{opacity:.6;cursor:progress}
.pulso-survey__thanks{margin:0}
.pulso-survey__sr{position:absolute;inset:0;width:100%;height:100%;opacity:0;margin:0;cursor:pointer}
.pulso-survey :focus-visible,.pulso-survey__point input:focus-visible+span{outline:2px solid var(--ps-accent);outline-offset:2px}
`;

interface QuestionProps {
  question: SurveyQuestion;
  name: string;
  value: SurveyAnswer | undefined;
  error: boolean;
  labels: SurveyLabels;
  disabled: boolean;
  onChange: (value: SurveyAnswer | undefined) => void;
  register: (element: HTMLElement | null) => void;
}

const Question = ({ question, name, value, error, labels, disabled, onChange, register }: QuestionProps) => {
  const promptId = `${name}-prompt`;
  const hintId = `${name}-hint`;
  const errorId = `${name}-error`;
  const marker = question.required ? <span className="pulso-survey__required"> ({labels.required})</span> : null;
  const errorText = error ? (
    <p id={errorId} className="pulso-survey__error">
      {labels.requiredError}
    </p>
  ) : null;
  const invalid = error ? true : undefined;

  if (question.type === "text") {
    return (
      <div className="pulso-survey__question" ref={register}>
        <label htmlFor={name} id={promptId} className="pulso-survey__prompt">
          {question.prompt}
          {marker}
        </label>
        <textarea
          id={name}
          className="pulso-survey__text"
          value={typeof value === "string" ? value : ""}
          maxLength={MAX_TEXT}
          placeholder={labels.textPlaceholder}
          required={question.required}
          aria-invalid={invalid}
          aria-describedby={error ? errorId : undefined}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
        />
        {errorText}
      </div>
    );
  }

  if (question.type === "rating" || question.type === "nps") {
    const min = question.type === "nps" ? 0 : 1;
    const max = question.type === "nps" ? 10 : 5;
    const low = question.lowLabel ?? (question.type === "nps" ? labels.npsLow : labels.ratingLow);
    const high = question.highLabel ?? (question.type === "nps" ? labels.npsHigh : labels.ratingHigh);
    const points = Array.from({ length: max - min + 1 }, (_, i) => min + i);
    return (
      <fieldset
        className={`pulso-survey__question pulso-survey__question--${question.type}`}
        ref={register}
        aria-describedby={[hintId, error ? errorId : ""].filter(Boolean).join(" ")}
      >
        <legend id={promptId} className="pulso-survey__prompt">
          {question.prompt}
          {marker}
        </legend>
        <div className="pulso-survey__scale">
          {points.map((point) => (
            <label key={point} className="pulso-survey__point">
              <input
                type="radio"
                className="pulso-survey__sr"
                name={name}
                value={point}
                checked={value === point}
                required={question.required}
                aria-label={labels.scaleValue(point, max)}
                aria-invalid={invalid}
                disabled={disabled}
                onChange={() => onChange(point)}
              />
              <span aria-hidden="true">{point}</span>
            </label>
          ))}
        </div>
        <div id={hintId} className="pulso-survey__ends">
          <span>
            {min}: {low}
          </span>
          <span>
            {max}: {high}
          </span>
        </div>
        {errorText}
      </fieldset>
    );
  }

  const multiple = question.type === "multiple";
  const selected = multiple ? (Array.isArray(value) ? value : []) : value;
  return (
    <fieldset
      className={`pulso-survey__question pulso-survey__question--${question.type}`}
      ref={register}
      aria-describedby={[multiple ? hintId : "", error ? errorId : ""].filter(Boolean).join(" ") || undefined}
    >
      <legend id={promptId} className="pulso-survey__prompt">
        {question.prompt}
        {marker}
      </legend>
      {multiple && (
        <p id={hintId} className="pulso-survey__hint">
          {labels.selectAll}
        </p>
      )}
      <div className="pulso-survey__choices">
        {(question.choices ?? []).map((choice) => {
          const checked = multiple ? (selected as string[]).includes(choice) : selected === choice;
          return (
            <label key={choice} className="pulso-survey__choice">
              <input
                type={multiple ? "checkbox" : "radio"}
                name={name}
                value={choice}
                checked={checked}
                required={!multiple && question.required}
                aria-invalid={invalid}
                disabled={disabled}
                onChange={() => {
                  if (!multiple) return onChange(choice);
                  const list = selected as string[];
                  // Keep the survey's order, which is the order the server expects to read.
                  const next = checked ? list.filter((c) => c !== choice) : [...list, choice];
                  onChange((question.choices ?? []).filter((c) => next.includes(c)));
                }}
              />
              <span>{choice}</span>
            </label>
          );
        })}
      </div>
      {errorText}
    </fieldset>
  );
};

/**
 * One survey as a form, without any Pulso calls: validates required questions and hands the answers to `onSubmit`.
 * `PulsoSurvey` wraps it with the client; use it directly to show a survey with your own flow.
 */
export function SurveyForm({
  survey,
  onSubmit,
  onDismiss,
  onDone,
  locale,
  labels: overrides,
  title,
  floating = true,
  unstyled = false,
  className,
  autoFocus = true,
  thanksMs = 2500,
}: SurveyFormProps) {
  const labels = labelsFor(locale, overrides);
  const uid = useId();
  const titleId = `${uid}-title`;
  const [draft, setDraft] = useState<Draft>({});
  const [missing, setMissing] = useState<ReadonlySet<string>>(new Set());
  const [phase, setPhase] = useState<"form" | "sending" | "thanks">("form");
  const sending = useRef(false);
  const root = useRef<HTMLElement | null>(null);
  const heading = useRef<HTMLHeadingElement | null>(null);
  const questionElements = useRef(new Map<string, HTMLElement>());
  const done = useRef(onDone);
  done.current = onDone;

  // Announce the survey, and give focus back to where it was when the survey closes.
  useEffect(() => {
    if (!autoFocus || typeof document === "undefined") return;
    const previous = document.activeElement as HTMLElement | null;
    heading.current?.focus();
    const card = root.current;
    return () => {
      if (previous?.isConnected && (!card?.isConnected || card.contains(document.activeElement))) previous.focus();
    };
  }, [autoFocus]);

  useEffect(() => {
    if (phase !== "thanks") return;
    heading.current?.focus();
    const timer = setTimeout(() => done.current?.(), thanksMs);
    return () => clearTimeout(timer);
  }, [phase, thanksMs]);

  const update = (id: string, value: SurveyAnswer | undefined) => {
    setDraft((d) => ({ ...d, [id]: value }));
    if (isAnswered(value))
      setMissing((m) => {
        if (!m.has(id)) return m;
        const next = new Set(m);
        next.delete(id);
        return next;
      });
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (sending.current) return;
    const result = collectSurveyAnswers(survey, draft);
    if (!result.ok) {
      setMissing(new Set(result.missing));
      const first = questionElements.current.get(result.missing[0] as string);
      first?.querySelector<HTMLElement>("input,textarea")?.focus();
      return;
    }
    sending.current = true;
    setPhase("sending");
    try {
      await onSubmit(result.answers);
    } catch (e) {
      // The answers stay in the form so the person can try again; the error still reaches the app.
      setPhase("form");
      throw e;
    } finally {
      sending.current = false;
    }
    if (thanksMs > 0) return setPhase("thanks");
    setPhase("form");
    done.current?.();
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || phase === "sending") return;
    event.stopPropagation();
    if (phase === "thanks") done.current?.();
    else onDismiss();
  };

  const classes = ["pulso-survey", floating ? "pulso-survey--floating" : "", className ?? ""].filter(Boolean).join(" ");
  return (
    <section
      ref={root}
      className={classes}
      role="dialog"
      aria-modal="false"
      aria-labelledby={titleId}
      data-pulso-survey={survey.id}
      onKeyDown={onKeyDown}
    >
      {!unstyled && <style>{STYLES}</style>}
      <div className="pulso-survey__header">
        <h2 id={titleId} ref={heading} tabIndex={-1} className="pulso-survey__title">
          {title ?? survey.name}
        </h2>
        <button
          type="button"
          className="pulso-survey__close"
          aria-label={labels.close}
          disabled={phase === "sending"}
          onClick={() => (phase === "thanks" ? done.current?.() : onDismiss())}
        >
          <span aria-hidden="true">×</span>
        </button>
      </div>
      {phase === "thanks" ? (
        <p className="pulso-survey__thanks" role="status">
          {labels.thanks}
        </p>
      ) : (
        <form noValidate onSubmit={(e) => void submit(e)} aria-busy={phase === "sending"}>
          {survey.questions.map((question, index) => (
            <Question
              key={question.id}
              question={question}
              name={`${uid}-q${index}`}
              value={draft[question.id]}
              error={missing.has(question.id)}
              labels={labels}
              disabled={phase === "sending"}
              onChange={(value) => update(question.id, value)}
              register={(element) => {
                if (element) questionElements.current.set(question.id, element);
                else questionElements.current.delete(question.id);
              }}
            />
          ))}
          <button type="submit" className="pulso-survey__submit" disabled={phase === "sending"}>
            {phase === "sending" ? labels.sending : labels.submit}
          </button>
        </form>
      )}
    </section>
  );
}

export interface PulsoSurveyProps extends SurveyDisplayProps {
  /**
   * Leave it out to show surveys as `track` records their trigger events, one at a time. Pass a survey from
   * `pulso.surveys()` to show that one instead (`null` shows nothing); it stays closed once dismissed or submitted.
   */
  survey?: Survey | null;
  /** The person submitted the survey; `status` is what `completeSurvey` returned. */
  onComplete?: (survey: Survey, status: SurveyOutcomeStatus) => void;
  /** The person closed the survey without submitting it. */
  onDismiss?: (survey: Survey) => void;
  /** The survey left the screen: submitted, dismissed or hidden because analytics consent was withdrawn. */
  onClose?: (survey: Survey) => void;
}

/** Surveys follow analytics consent: none is shown, and none stays open, without it. */
const useAnalyticsConsent = (client: AnyPulsoClient) => {
  const subscribe = useCallback((onChange: () => void) => client.onConsentChange(() => onChange()), [client]);
  const read = () => client.getConsent().analytics;
  return useSyncExternalStore(subscribe, read, read);
};

/** Surveys whose trigger `track` recorded, in order, without the ones already closed. */
const useTriggeredSurveys = (client: AnyPulsoClient, enabled: boolean) => {
  const [queue, setQueue] = useState<readonly Survey[]>([]);
  useEffect(() => {
    if (!enabled) return;
    return client.onSurvey((next) => setQueue((list) => (list.some((s) => s.id === next.id) ? list : [...list, next])));
  }, [client, enabled]);
  const release = useCallback((id: string) => setQueue((list) => list.filter((s) => s.id !== id)), []);
  return [queue[0] ?? null, release] as const;
};

/**
 * A ready-to-use survey for React on the web. Without a `survey` prop it opens each survey whose trigger event the app
 * tracks; with one it shows that survey. It reports `surveyShown` once per survey, then `dismissSurvey` or
 * `completeSurvey(id, answers)`, and shows nothing without analytics consent. Render it once, inside `PulsoProvider`.
 */
export function PulsoSurvey({ survey: chosen, onComplete, onDismiss, onClose, ...display }: PulsoSurveyProps) {
  const client = usePulso();
  const analytics = useAnalyticsConsent(client);
  const manual = chosen !== undefined;
  const [triggered, releaseTriggered] = useTriggeredSurveys(client, !manual);
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const reported = useRef(new Set<string>());
  const callbacks = useRef({ onComplete, onDismiss, onClose });
  callbacks.current = { onComplete, onDismiss, onClose };

  const survey = manual ? (chosen && !closed.has(chosen.id) ? chosen : null) : triggered;
  const visible = analytics ? survey : null;

  const release = useCallback(
    (target: Survey) => {
      releaseTriggered(target.id);
      setClosed((set) => new Set(set).add(target.id));
      callbacks.current.onClose?.(target);
    },
    [releaseTriggered],
  );

  // Consent withdrawn while a survey is open: close it. The SDK records nothing more without consent.
  useEffect(() => {
    if (!analytics && survey && reported.current.has(survey.id)) release(survey);
  }, [analytics, survey, release]);

  // Effects run twice in development: each survey is reported once.
  useEffect(() => {
    if (!visible || reported.current.has(visible.id)) return;
    reported.current.add(visible.id);
    void client.surveyShown(visible.id);
  }, [client, visible]);

  if (!visible) return null;
  return (
    <SurveyForm
      key={visible.id}
      {...display}
      survey={visible}
      onDismiss={() => {
        void client.dismissSurvey(visible.id);
        callbacks.current.onDismiss?.(visible);
        release(visible);
      }}
      onSubmit={async (answers) => {
        const status = await client.completeSurvey(visible.id, answers);
        callbacks.current.onComplete?.(visible, status);
      }}
      onDone={() => release(visible)}
    />
  );
}
