// Headless surveys: fetch the surveys this person may see, open them when `track` records their trigger event and
// queue each outcome (shown, dismissed, completed) in a persisted outbox. See docs/surveys.md and the "Surveys"
// section of protocol/README.md. The client loads this module on first use, so apps without surveys never pay for it.
import type { Writer } from "./storage.js";
import { classify, PulsoClosedError, type SendResult, type Transport } from "./transport.js";
import type { Survey, SurveyAnswers, SurveyOutcomeStatus, SurveyQuestion, SurveyQuestionType } from "./types.js";
import { backoff, isRecord, randomId, unref } from "./util.js";

/** Outcomes waiting on the device. The oldest go first when it is full. */
const MAX_OUTBOX = 100;
/** Surveys remembered as completed or dismissed. An app has at most 100 surveys. */
const MAX_DONE = 500;
const RETRY_MS = 30_000;
const RETRY_MAX_MS = 10 * 60_000;
/** After a failed fetch, triggers keep using the cache for this long instead of asking again on every event. */
const TRIGGER_COOLDOWN_MS = 30_000;

export type SurveyKind = "shown" | "dismissed" | "completed";

/** Body of `POST /v1/surveys/responses`. */
export interface SurveyOutcome {
  id: string;
  surveyId: string;
  kind: SurveyKind;
  ts: number;
  answers?: SurveyAnswers;
  userId?: string;
  anonymousId?: string;
  sessionId?: string;
  platform: string;
  appVersion?: string;
}

/** Who is asking: the identity and platform the client already sends with events. */
export interface SurveyIdentity {
  platform: string;
  appVersion?: string;
  userId?: string;
  anonymousId?: string;
}

const TYPES = new Set<string>(["rating", "nps", "single", "multiple", "text"]);
const isText = (value: unknown): value is string => typeof value === "string";

/** A question this SDK can draw, or null when its type is unknown or it is malformed. */
const decodeQuestion = (raw: unknown): SurveyQuestion | null => {
  if (!isRecord(raw) || !isText(raw.id) || !raw.id || !isText(raw.type) || !TYPES.has(raw.type) || !isText(raw.prompt))
    return null;
  const question: SurveyQuestion = {
    id: raw.id,
    type: raw.type as SurveyQuestionType,
    prompt: raw.prompt,
    required: raw.required === true,
  };
  if (question.type === "single" || question.type === "multiple") {
    if (!Array.isArray(raw.choices) || raw.choices.length === 0 || !raw.choices.every(isText)) return null;
    question.choices = [...raw.choices];
  }
  if (question.type === "rating" || question.type === "nps") {
    if (isText(raw.lowLabel)) question.lowLabel = raw.lowLabel;
    if (isText(raw.highLabel)) question.highLabel = raw.highLabel;
  }
  return question;
};

/**
 * Lenient decoding, so a newer server never breaks an older app: a question of an unknown type is left out, and the
 * whole survey when that question is required (the person could never complete it) or when no question remains.
 */
export const decodeSurvey = (raw: unknown): Survey | null => {
  if (!isRecord(raw) || !isText(raw.id) || !raw.id || !Array.isArray(raw.questions)) return null;
  const questions: SurveyQuestion[] = [];
  for (const item of raw.questions) {
    const question = decodeQuestion(item);
    if (question) questions.push(question);
    else if (!isRecord(item) || item.required !== false) return null;
  }
  if (questions.length === 0) return null;
  return {
    id: raw.id,
    name: isText(raw.name) ? raw.name : "",
    trigger: isText(raw.trigger) && raw.trigger ? raw.trigger : null,
    questions,
  };
};

export const createSurveys = (opts: {
  transport: Transport;
  writer: Writer;
  read: (key: string) => Promise<unknown>;
  outboxKey: string;
  doneKey: string;
  /** Resolves when the client has loaded the anonymous ID and its storage. */
  ready: () => Promise<void>;
  /** Analytics consent, an enabled client and not closed. */
  allowed: () => boolean;
  identity: () => SurveyIdentity;
  sessionId: () => string;
  /** How long a fetched list stays fresh. */
  maxAgeMs: number;
  listeners: () => Iterable<(survey: Survey) => void>;
  log: (...args: unknown[]) => void;
}) => {
  let cache: { surveys: Survey[]; at: number } | null = null;
  /** Changes when the identity changes, so a fetch for the previous person is discarded. */
  let generation = 0;
  let fetching: Promise<void> | null = null;
  let failedAt = 0;
  let done = new Set<string>();
  let doneCleared = false;
  /** Surveys that already fired `onSurvey` in this process. */
  const triggered = new Set<string>();
  let outbox: SurveyOutcome[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;
  let retries = 0;
  let sending: Promise<void> | null = null;
  /** Results of outcomes whose caller is still waiting for them. */
  const results = new Map<string, SurveyOutcomeStatus | null>();

  const persistOutbox = () =>
    outbox.length ? opts.writer.json(opts.outboxKey, () => outbox) : opts.writer.remove(opts.outboxKey);
  const persistDone = () => (done.size ? opts.writer.json(opts.doneKey, () => [...done]) : opts.writer.remove(opts.doneKey));

  const visible = () => (cache?.surveys ?? []).filter((s) => !done.has(s.id));
  const stale = () => cache === null || Date.now() - cache.at >= opts.maxAgeMs;

  /** One request at a time. A network error or an unexpected reply keeps the previous list. */
  const fetchSurveys = (): Promise<void> => {
    if (fetching) return fetching;
    const asked = generation;
    const run = (async () => {
      try {
        const reply = await opts.transport.post("/v1/surveys", opts.identity());
        if (asked !== generation || !opts.allowed()) return;
        const list = isRecord(reply.data) ? reply.data.surveys : undefined;
        if (!reply.ok || !Array.isArray(list)) throw new Error(`unexpected survey response (HTTP ${reply.status})`);
        cache = { surveys: list.map(decodeSurvey).filter((s): s is Survey => s !== null), at: Date.now() };
        failedAt = 0;
      } catch (e) {
        failedAt = Date.now();
        if (!(e instanceof PulsoClosedError)) opts.log("could not fetch surveys, keeping the cache", e);
      }
    })().finally(() => {
      fetching = null;
    });
    fetching = run;
    return run;
  };

  /** Fetch when the list is missing or old. A fetch started for a previous identity is followed by a new one. */
  const refresh = async (fromTrigger = false) => {
    for (let attempt = 0; attempt < 3 && opts.allowed() && stale(); attempt++) {
      if (fromTrigger && failedAt && Date.now() - failedAt < TRIGGER_COOLDOWN_MS) return;
      const asked = generation;
      await fetchSurveys();
      if (asked === generation) return;
    }
  };

  const schedule = (delay?: number) => {
    if (timer || outbox.length === 0 || !opts.allowed()) return;
    timer = unref(
      setTimeout(
        () => {
          timer = null;
          void flush();
        },
        opts.transport.pausedMs() || (delay ?? backoff(Math.max(retries, 1), RETRY_MS, RETRY_MAX_MS)),
      ),
    );
  };

  /** Sends in order and stops at the first retryable failure. Other 4xx answers drop the outcome. */
  const flush = (): Promise<void> => {
    if (sending) return sending;
    if (timer) clearTimeout(timer);
    timer = null;
    if (!opts.allowed()) return Promise.resolve();
    const paused = opts.transport.pausedMs();
    if (paused) {
      // The remainder is passed on: it may run out before `schedule` reads it again.
      schedule(paused);
      return Promise.resolve();
    }
    const run = (async () => {
      while (outbox.length > 0 && opts.allowed()) {
        const item = outbox[0] as SurveyOutcome;
        let result: SendResult;
        try {
          result = classify(await opts.transport.post("/v1/surveys/responses", item));
        } catch (e) {
          if (e instanceof PulsoClosedError) return;
          result = "retry";
        }
        if (result === "retry") {
          if (!opts.transport.pausedMs()) retries++;
          schedule();
          return;
        }
        retries = 0;
        if (result !== "sent") opts.log("server refused a survey outcome, dropping it", item.kind, item.surveyId);
        if (results.has(item.id)) results.set(item.id, result === "sent" ? "sent" : "dropped");
        outbox = outbox.filter((x) => x !== item);
        await persistOutbox();
      }
    })().finally(() => {
      sending = null;
    });
    sending = run;
    return run;
  };

  const loaded: Promise<void> = (async () => {
    await opts.ready();
    // Writes queued before this point (an identity switch at startup removes the exclusions) land first.
    await opts.writer.enqueue(opts.doneKey, () => undefined);
    const [storedOutbox, storedDone] = await Promise.all([opts.read(opts.outboxKey), opts.read(opts.doneKey)]);
    if (Array.isArray(storedDone) && !doneCleared) done = new Set([...storedDone.filter(isText), ...done].slice(-MAX_DONE));
    if (Array.isArray(storedOutbox) && storedOutbox.length > 0) {
      const ids = new Set(outbox.map((o) => o.id));
      const restored = (storedOutbox as SurveyOutcome[]).filter((o) => isRecord(o) && isText(o.id) && !ids.has(o.id));
      outbox = [...restored, ...outbox].slice(-MAX_OUTBOX);
      schedule(2000);
    }
  })().catch((e) => opts.log("could not read stored surveys", e));

  return {
    loaded,
    pending: () => outbox.length,
    flush,

    async list(): Promise<Survey[]> {
      if (!opts.allowed()) return [];
      await loaded;
      await refresh();
      return opts.allowed() ? visible() : [];
    },

    /** Called by `track` for every recorded event. Never throws. */
    async trigger(name: string): Promise<void> {
      if (!opts.allowed()) return;
      await loaded;
      await refresh(true);
      if (!opts.allowed()) return;
      const survey = visible().find((s) => s.trigger === name && !triggered.has(s.id));
      if (!survey) return;
      triggered.add(survey.id);
      for (const listener of [...opts.listeners()]) {
        try {
          listener(survey);
        } catch (e) {
          opts.log("survey listener failed", e);
        }
      }
    },

    /** Fetch ahead of the first trigger, so the survey opens without waiting for the network. */
    prefetch: () => {
      if (opts.allowed()) void loaded.then(() => refresh(true));
    },

    async record(
      kind: SurveyKind,
      surveyId: string,
      answers: SurveyAnswers | undefined,
      ts: number,
    ): Promise<SurveyOutcomeStatus> {
      if (!opts.allowed()) return "ignored";
      await loaded;
      if (!opts.allowed()) return "ignored";
      // Never offered again, even before the server knows.
      if (kind !== "shown" && !done.has(surveyId)) {
        done.add(surveyId);
        if (done.size > MAX_DONE) done = new Set([...done].slice(-MAX_DONE));
        void persistDone();
      }
      const item: SurveyOutcome = { id: randomId(), surveyId, kind, ts, ...(answers ? { answers } : {}), ...opts.identity() };
      const session = opts.sessionId();
      if (session) item.sessionId = session;
      outbox = [...outbox, item].slice(-MAX_OUTBOX);
      results.set(item.id, null);
      try {
        await persistOutbox();
        await flush();
        const result = results.get(item.id);
        if (result) return result;
        return outbox.includes(item) ? "queued" : "ignored";
      } finally {
        results.delete(item.id);
      }
    },

    /** A new identity: the next read fetches the list again. */
    drop() {
      cache = null;
      failedAt = 0;
      generation++;
    },
    /** A new person (`reset`): forget which surveys were completed or dismissed on this device. */
    clearExclusions() {
      doneCleared = true;
      done = new Set();
      void persistDone();
    },
    /** Analytics consent was withdrawn: nothing recorded before is sent. */
    clearOutbox() {
      outbox = [];
      if (timer) clearTimeout(timer);
      timer = null;
      void persistOutbox();
    },
    close() {
      if (timer) clearTimeout(timer);
      timer = null;
    },
  };
};
