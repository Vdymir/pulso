"use client";
import {
  Component,
  createContext,
  type ErrorInfo,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type {
  CaptureOptions,
  FeedbackPayload,
  FeedbackResult,
  Flags,
  FlagValue,
  Props,
  AnyPulsoClient,
  PulsoClient,
  RegisteredFlags,
  Survey,
  SurveyAnswers,
  SurveyOutcomeStatus,
} from "./types.js";

export * from "./index.js";

const PulsoContext = createContext<AnyPulsoClient | null>(null);

/**
 * Create a client outside React to capture errors outside the component tree.
 * Works on the web and in React Native without DOM access.
 */
export const PulsoProvider = ({ client, children }: { client: AnyPulsoClient; children?: ReactNode }) => (
  <PulsoContext.Provider value={client}>{children}</PulsoContext.Provider>
);

export const usePulso = <F extends Flags = RegisteredFlags>(): PulsoClient<F> => {
  const client = useContext(PulsoContext);
  if (!client) throw new Error("usePulso must be used inside <PulsoProvider>");
  return client as PulsoClient<F>;
};

/** Subscribe to all feature flags. */
export const useFlags = (): Readonly<Flags> => {
  const client = usePulso();
  return useSyncExternalStore(client.subscribe, client.getFlags, client.getFlags);
};

/** Subscribe to a single flag and rerender only when its value changes. */
export function useFlag<K extends Extract<keyof RegisteredFlags, string>>(key: K): RegisteredFlags[K];
export function useFlag<T extends FlagValue>(
  key: string,
  fallback: T,
): T extends boolean ? boolean : T extends number ? number : string;
export function useFlag(key: string, fallback?: FlagValue): FlagValue | undefined {
  const client = usePulso<Flags>();
  const get = useCallback(
    () => (fallback === undefined ? client.getFlag(key) : client.getFlag(key, fallback)),
    [client, key, fallback],
  );
  return useSyncExternalStore(client.subscribe, get, get);
}

/** Record a screen view on mount and whenever the name changes. */
export const useScreen = (name: string, props?: Props): void => {
  const client = usePulso();
  const propsRef = useRef(props);
  propsRef.current = props;
  useEffect(() => {
    client.screen(name, propsRef.current);
  }, [client, name]);
};

/** Stable track callback for event handlers. */
export const useTrack = () => {
  const client = usePulso();
  return useCallback((name: string, props?: Props) => client.track(name, props), [client]);
};

type SubmitState = "idle" | "sending" | "sent" | "queued" | "error";
type SubmitOutcome = ({ ok: true } & FeedbackResult) | { ok: false; error: Error };

const useSubmission = <P,>(submit: (client: AnyPulsoClient, payload: P) => Promise<FeedbackResult>) => {
  const client = usePulso();
  const [state, setState] = useState<SubmitState>("idle");
  const [error, setError] = useState<Error | null>(null);
  const inflight = useRef<Promise<SubmitOutcome> | null>(null);
  const send = useCallback(
    (payload: P): Promise<SubmitOutcome> => {
      // A double tap does not send twice: it returns the submission in progress.
      if (inflight.current) return inflight.current;
      setState("sending");
      setError(null);
      const run = Promise.resolve()
        .then(() => submit(client, payload))
        .then(
          (res): SubmitOutcome => {
            setState(res.queued ? "queued" : "sent");
            return { ok: true, ...res };
          },
          (e: unknown): SubmitOutcome => {
            const failure = e instanceof Error ? e : new Error(String(e));
            setError(failure);
            setState("error");
            return { ok: false, error: failure };
          },
        )
        .finally(() => {
          inflight.current = null;
        });
      inflight.current = run;
      return run;
    },
    [client, submit],
  );
  const reset = useCallback(() => {
    setState("idle");
    setError(null);
  }, []);
  return { send, state, error, reset, isSending: state === "sending" };
};

const sendFeedback = (c: AnyPulsoClient, p: FeedbackPayload) => c.sendFeedback(p);
const requestFeature = (c: AnyPulsoClient, p: Omit<FeedbackPayload, "kind" | "screenshot">) => c.requestFeature(p);
const reportBug = (c: AnyPulsoClient, p: Omit<FeedbackPayload, "kind">) => c.reportBug(p);

export const useFeedback = () => useSubmission(sendFeedback);
/** Submit a feature request. The send function handles rejections internally. */
export const useFeatureRequest = () => useSubmission(requestFeature);
/** Submit a bug report with recent errors and breadcrumbs. */
export const useBugReport = () => useSubmission(reportBug);

/**
 * The survey to show now, fed by `onSurvey` when `track` records a survey's trigger event. Call `shown()` once it is on
 * screen, then `dismiss()` or `complete(answers)`; both clear `survey`, which then moves to the next triggered survey,
 * if any. Use it once, in the component that draws surveys.
 */
export const useSurvey = (): {
  survey: Survey | null;
  shown: () => void;
  dismiss: () => void;
  complete: (answers: SurveyAnswers) => Promise<SurveyOutcomeStatus>;
} => {
  const client = usePulso();
  const [waiting, setWaiting] = useState<readonly Survey[]>([]);
  const reported = useRef(new Set<string>());
  useEffect(
    () => client.onSurvey((next) => setWaiting((list) => (list.some((s) => s.id === next.id) ? list : [...list, next]))),
    [client],
  );
  const survey = waiting[0] ?? null;
  const finish = useCallback((id: string) => setWaiting((list) => list.filter((s) => s.id !== id)), []);
  const shown = useCallback(() => {
    // Effects run twice in development: the survey is reported once.
    if (!survey || reported.current.has(survey.id)) return;
    reported.current.add(survey.id);
    void client.surveyShown(survey.id);
  }, [client, survey]);
  const dismiss = useCallback(() => {
    if (!survey) return;
    finish(survey.id);
    void client.dismissSurvey(survey.id);
  }, [client, survey, finish]);
  const complete = useCallback(
    (answers: SurveyAnswers): Promise<SurveyOutcomeStatus> => {
      if (!survey) return Promise.resolve("ignored");
      finish(survey.id);
      return client.completeSurvey(survey.id, answers);
    },
    [client, survey, finish],
  );
  return { survey, shown, dismiss, complete };
};

interface BoundaryProps {
  children?: ReactNode;
  fallback?: ReactNode | ((args: { error: unknown; reset: () => void }) => ReactNode);
  captureOptions?: CaptureOptions;
}

/** Report render errors with the React component stack. */
export class PulsoErrorBoundary extends Component<BoundaryProps, { failed: boolean; error: unknown }> {
  static override contextType = PulsoContext;
  declare context: AnyPulsoClient | null;
  override state = { failed: false, error: undefined as unknown };

  static getDerivedStateFromError(error: unknown) {
    return { failed: true, error };
  }

  override componentDidCatch(error: unknown, info: ErrorInfo) {
    this.context?.captureException(error, {
      ...this.props.captureOptions,
      handled: false,
      extra: { ...this.props.captureOptions?.extra, componentStack: info.componentStack },
      tags: { mechanism: "ErrorBoundary", ...this.props.captureOptions?.tags },
    });
  }

  reset = () => this.setState({ failed: false, error: undefined });

  override render() {
    if (this.state.failed) {
      const { fallback } = this.props;
      if (typeof fallback === "function") return fallback({ error: this.state.error, reset: this.reset });
      return fallback ?? null;
    }
    return this.props.children;
  }
}
