// Survey side of the client. The module that fetches surveys and records their outcomes loads on first use, so apps
// without surveys never pay for it.
import type { ClientCore } from "./core.js";
import type { createSurveys, SurveyIdentity, SurveyKind } from "./surveys.js";
import { PulsoClosedError } from "./transport.js";
import type { Survey, SurveyAnswers, SurveyOutcomeStatus } from "./types.js";

type Surveys = ReturnType<typeof createSurveys>;

export const createLazySurveys = (core: ClientCore, ready: () => Promise<void>) => {
  const { options, state, ctx, platform, sessions, writer, transport, keys, read, log } = core;
  let surveyStore: Surveys | undefined;
  let loadingSurveys: Promise<Surveys> | undefined;
  const surveyListeners = new Set<(survey: Survey) => void>();
  const surveysAllowed = () => state.analytics && !state.closed;
  const surveyIdentity = (): SurveyIdentity => ({
    platform,
    ...(ctx.appVersion !== undefined ? { appVersion: ctx.appVersion } : {}),
    ...(state.userId ? { userId: state.userId } : {}),
    ...(state.anonymousId ? { anonymousId: state.anonymousId } : {}),
  });
  const getSurveys = () =>
    (loadingSurveys ??= import("./surveys.js")
      .then((module) => {
        if (state.closed) throw new PulsoClosedError();
        return (surveyStore = module.createSurveys({
          transport,
          writer,
          read,
          outboxKey: keys.surveyOutbox,
          doneKey: keys.surveysDone,
          ready,
          allowed: surveysAllowed,
          identity: surveyIdentity,
          sessionId: () => sessions.id,
          maxAgeMs: options.refreshIntervalMs && options.refreshIntervalMs > 0 ? options.refreshIntervalMs : 5 * 60_000,
          listeners: () => surveyListeners,
          log,
        }));
      })
      .catch((error) => {
        loadingSurveys = undefined;
        throw error;
      }));
  /** Survey triggers never block or delay `track`. */
  const triggerSurveys = (name: string) => {
    if (surveyListeners.size === 0) return;
    void getSurveys()
      .then((store) => store.trigger(name))
      .catch((e) => log("could not check survey triggers", e));
  };
  const recordSurvey = async (kind: SurveyKind, surveyId: string, answers?: SurveyAnswers): Promise<SurveyOutcomeStatus> => {
    const ts = Date.now();
    if (!surveysAllowed()) return "ignored";
    if (typeof surveyId !== "string" || !surveyId) {
      log("survey outcome without a survey ID, ignored");
      return "ignored";
    }
    try {
      const store = await getSurveys();
      return await store.record(kind, surveyId, answers === undefined ? undefined : { ...answers }, ts);
    } catch (e) {
      log("could not record the survey outcome", e);
      return "ignored";
    }
  };

  return {
    /** Loads the module, which reads the outcomes an earlier launch left on the device. */
    load: () => getSurveys().then(() => {}),
    trigger: triggerSurveys,
    record: recordSurvey,
    list: async () => {
      if (!surveysAllowed()) return [];
      try {
        return await (await getSurveys()).list();
      } catch (e) {
        log("could not read surveys", e);
        return [];
      }
    },
    onSurvey: (listener: (survey: Survey) => void) => {
      const first = surveyListeners.size === 0;
      surveyListeners.add(listener);
      if (first && surveysAllowed()) {
        void getSurveys()
          .then((store) => store.prefetch())
          .catch((e) => log("could not load surveys", e));
      }
      return () => {
        surveyListeners.delete(listener);
      };
    },
    pending: () => surveyStore?.pending() ?? 0,
    flush: async () => {
      if (!surveyStore) return;
      await surveyStore.loaded;
      if (surveyStore.pending() > 0) await surveyStore.flush();
    },
    /** The person or their consent changed: forget the surveys fetched for them. */
    drop: () => surveyStore?.drop(),
    clearOutbox: () => surveyStore?.clearOutbox(),
    clearExclusions: () => {
      if (surveyStore) surveyStore.clearExclusions();
      else void writer.remove(keys.surveysDone);
    },
    close: () => {
      surveyStore?.close();
      surveyListeners.clear();
    },
  };
};
