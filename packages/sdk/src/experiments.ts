import { useEffect, useRef, useSyncExternalStore } from "react";
import { usePulso, useFlag } from "./react.js";
import type { FlagValue } from "./types.js";

export function useExperiment(key: string): FlagValue | undefined {
  const client = usePulso();
  const variant = useFlag(key);
  const assigned = useSyncExternalStore(
    client.subscribe,
    () => client.getAssignment(key),
    () => undefined,
  );
  const previous = useRef("");
  const session = client.getSessionId();
  useEffect(() => {
    if (variant === undefined || assigned !== variant) return;
    const token = JSON.stringify([session, key, variant]);
    if (previous.current === token) return;
    previous.current = token;
    client.track("experiment_exposure", { experiment: key, variant: String(variant) });
  }, [session, client, key, variant, assigned]);
  return variant;
}
