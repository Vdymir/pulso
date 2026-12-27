// The feedback module: messages from people, and surveys when the app also uses analytics.
import type { PulsoModule } from "../compose.js";
import { STORAGE_TIMEOUT_MS } from "../core.js";
import { createLazyFeedback } from "../lazy-feedback.js";
import { createLazySurveys } from "../lazy-surveys.js";
import { PulsoDisabledError } from "../transport.js";
import type { PulsoClient, PulsoOptions, SurveyOutcomeStatus } from "../types.js";
import { noop, within } from "../util.js";

export type FeedbackApi = Pick<
  PulsoClient,
  | "sendFeedback"
  | "requestFeature"
  | "reportBug"
  | "pendingFeedback"
  | "surveys"
  | "onSurvey"
  | "surveyShown"
  | "dismissSurvey"
  | "completeSurvey"
  | "pendingSurveyResponses"
>;
/** `refreshIntervalMs`: how long the surveys fetched are good for. */
export type FeedbackOptions = Pick<PulsoOptions, "refreshIntervalMs">;

const rejectDisabled = () => Promise.reject(new PulsoDisabledError());
const ignored = (): Promise<SurveyOutcomeStatus> => Promise.resolve("ignored");

/** Bug reports, ideas and messages. Surveys also need the `analytics()` module and its consent. */
export const feedback = (options: FeedbackOptions = {}): PulsoModule<"feedback", FeedbackApi> => ({
  name: "feedback",
  consents: [],
  options,
  inert: () => ({
    sendFeedback: rejectDisabled,
    requestFeature: rejectDisabled,
    reportBug: rejectDisabled,
    pendingFeedback: () => 0,
    surveys: () => Promise.resolve([]),
    onSurvey: () => noop,
    surveyShown: ignored,
    dismissSurvey: ignored,
    completeSurvey: ignored,
    pendingSurveyResponses: () => 0,
  }),
  setup: (host) => {
    const { state, writer, keys, read, breadcrumbs } = host.core;
    const messages = createLazyFeedback(host.core, host.ready);
    const surveys = createLazySurveys(host.core, host.ready);
    host.onTrack = surveys.trigger;
    const waiting = async (key: string) => {
      const stored = await read(key);
      return !state.closed && Array.isArray(stored) && stored.length > 0;
    };
    return {
      api: {
        sendFeedback: (payload) => messages.submit(payload.kind ?? "other", payload),
        requestFeature: (payload) => messages.submit("idea", payload),
        reportBug: (payload) =>
          messages.submit("bug", payload, { recentErrors: host.recentErrors(), breadcrumbs: breadcrumbs.get() }),
        pendingFeedback: () => messages.pending(),
        surveys: surveys.list,
        onSurvey: surveys.onSurvey,
        surveyShown: (surveyId) => surveys.record("shown", surveyId),
        dismissSurvey: (surveyId) => surveys.record("dismissed", surveyId),
        completeSurvey: (surveyId, answers) => surveys.record("completed", surveyId, answers ?? {}),
        pendingSurveyResponses: () => surveys.pending(),
      },
      // Another person: the surveys the previous one completed or dismissed may be offered again.
      switched: () => void writer.remove(keys.surveysDone),
      start: async () => {
        if (await waiting(keys.feedback)) await within(messages.load(), STORAGE_TIMEOUT_MS, undefined);
        // The outbox loads in the background once `ready` resolves, and `flush` waits for it.
        if ((await waiting(keys.surveyOutbox)) && state.analytics) await within(surveys.load(), STORAGE_TIMEOUT_MS, undefined);
      },
      identity: (rotated) => {
        surveys.drop();
        if (rotated) surveys.clearExclusions();
      },
      analyticsRevoked: () => {
        surveys.drop();
        surveys.clearOutbox();
      },
      flush: async () => {
        await messages.flush();
        await surveys.flush();
      },
      close: () => {
        messages.close();
        surveys.close();
      },
    };
  },
});
