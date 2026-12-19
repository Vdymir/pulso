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
  PulsoClient,
  RegisteredFlags,
} from "./types.js";

export * from "./index.js";

const PulsoContext = createContext<PulsoClient<any> | null>(null);

/**
 * Crea el cliente fuera de React (para capturar errores también fuera del árbol) y pásalo aquí.
 * Funciona igual en web y React Native: no usa el DOM.
 */
export const PulsoProvider = ({ client, children }: { client: PulsoClient<any>; children?: ReactNode }) => (
  <PulsoContext.Provider value={client}>{children}</PulsoContext.Provider>
);

export const usePulso = <F extends Flags = RegisteredFlags>(): PulsoClient<F> => {
  const client = useContext(PulsoContext);
  if (!client) throw new Error("usePulso debe usarse dentro de <PulsoProvider>");
  return client as PulsoClient<F>;
};

/** Todos los flags; re-renderiza cuando cambian. */
export const useFlags = (): Readonly<Flags> => {
  const client = usePulso();
  return useSyncExternalStore(client.subscribe, client.getFlags, client.getFlags);
};

/** Valor de un flag; solo re-renderiza cuando cambia ese flag. */
export function useFlag<K extends Extract<keyof RegisteredFlags, string>>(key: K): RegisteredFlags[K];
export function useFlag<T extends FlagValue>(key: string, fallback: T): T extends boolean ? boolean : T extends number ? number : string;
export function useFlag(key: string, fallback?: FlagValue): FlagValue | undefined {
  const client = usePulso<Flags>();
  const get = useCallback(
    () => (fallback === undefined ? client.getFlag(key) : client.getFlag(key, fallback)),
    [client, key, fallback],
  );
  return useSyncExternalStore(client.subscribe, get, get);
}

/** Registra una vista de pantalla al montar (y cuando cambia `name`). */
export const useScreen = (name: string, props?: Props): void => {
  const client = usePulso();
  const propsRef = useRef(props);
  propsRef.current = props;
  useEffect(() => {
    client.screen(name, propsRef.current);
  }, [client, name]);
};

/** `track` estable para usar en handlers. */
export const useTrack = () => {
  const client = usePulso();
  return useCallback((name: string, props?: Props) => client.track(name, props), [client]);
};

type SubmitState = "idle" | "sending" | "sent" | "queued" | "error";
type SubmitOutcome = ({ ok: true } & FeedbackResult) | { ok: false; error: Error };

const useSubmission = <P,>(submit: (client: PulsoClient<any>, payload: P) => Promise<FeedbackResult>) => {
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

const sendFeedback = (c: PulsoClient<any>, p: FeedbackPayload) => c.sendFeedback(p);
const requestFeature = (c: PulsoClient<any>, p: Omit<FeedbackPayload, "kind" | "screenshot">) => c.requestFeature(p);
const reportBug = (c: PulsoClient<any>, p: Omit<FeedbackPayload, "kind">) => c.reportBug(p);

export const useFeedback = () => useSubmission(sendFeedback);
/** "Sugerir una función" (kind "idea"). `send` nunca rechaza. */
export const useFeatureRequest = () => useSubmission(requestFeature);
/** "Reportar un error" (kind "bug"): adjunta los últimos errores y breadcrumbs. */
export const useBugReport = () => useSubmission(reportBug);

interface BoundaryProps {
  children?: ReactNode;
  fallback?: ReactNode | ((args: { error: unknown; reset: () => void }) => ReactNode);
  captureOptions?: CaptureOptions;
}

/** Captura errores de render y los envía con el component stack. */
export class PulsoErrorBoundary extends Component<BoundaryProps, { failed: boolean; error: unknown }> {
  static override contextType = PulsoContext;
  declare context: PulsoClient<any> | null;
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
