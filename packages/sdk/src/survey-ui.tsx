"use client";
// Optional, ready-to-use survey UI for React on the web (`@vdymirlabs/pulso-react/surveys`). It draws the five
// question types with plain HTML elements and records outcomes through the same client calls as the headless API
// (`surveyShown`, `dismissSurvey`, `completeSurvey`), so consent, persistence and "once per person" stay in the SDK.
// React Native apps keep using the headless `useSurvey()` hook: this module renders DOM elements.
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { usePulso } from "./react.js";
import type { AnyPulsoClient, Survey, SurveyOutcomeStatus } from "./types.js";
import { type SurveyDisplayProps, SurveyForm } from "./survey-form.js";

export { collectSurveyAnswers, SurveyForm } from "./survey-form.js";
export type { SurveyDisplayProps, SurveyFormProps } from "./survey-form.js";
export { surveyLabels } from "./survey-labels.js";
export type { SurveyLabels, SurveyLocale } from "./survey-labels.js";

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
