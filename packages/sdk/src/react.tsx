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
      // Un doble toque no envía dos veces: devuelve el envío en curso.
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
