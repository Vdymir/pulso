import { useCallback, useEffect, useRef, useState } from "react";
import { api, UnauthorizedError } from "./api.ts";

/**
 * GET con estado. Al recargar conserva los datos anteriores (la vista se atenúa, sin saltos
 * ni esqueletos) hasta que llegan los nuevos.
 */
export function useApi<T>(path: string | null) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [tick, setTick] = useState(0);
  const seq = useRef(0);
  useEffect(() => {
    if (!path) return;
    const id = ++seq.current;
    setLoading(true);
    api<T>(path)
      .then((d) => {
        if (id !== seq.current) return;
        setData(d);
        setError(null);
      })
      .catch((e: unknown) => {
        if (id !== seq.current || e instanceof UnauthorizedError) return;
        setError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (id === seq.current) setLoading(false);
      });
  }, [path, tick]);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { data, error, loading, reload, setData };
}

export const useHash = () => {
  const [hash, setHash] = useState(() => window.location.hash);
  useEffect(() => {
    const on = () => setHash(window.location.hash);
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return hash;
};

export const go = (path: string) => {
  window.location.hash = path;
};

/** Replaces the hash without a history entry, so a secret in it leaves the address bar and the back button. */
export const replaceHash = (path: string) => {
  history.replaceState(history.state, "", `${location.pathname}${location.search}#${path}`);
  window.dispatchEvent(new Event("hashchange"));
};

export const useStored = <T>(key: string, initial: T) => {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = localStorage.getItem(key);
      return raw ? (JSON.parse(raw) as T) : initial;
    } catch {
      return initial;
    }
  });
  useEffect(() => {
    localStorage.setItem(key, JSON.stringify(value));
  }, [key, value]);
  return [value, setValue] as const;
};
