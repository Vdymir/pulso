// Loads the history of OTA updates page by page.
import { useCallback, useEffect, useRef, useState } from "react";
import { api, type OtaUpdate, type OtaUpdates, UnauthorizedError } from "../../api.ts";

export interface Filters {
  channel: string;
  platform: string;
  runtimeVersion: string;
}
export const NO_FILTERS: Filters = { channel: "", platform: "", runtimeVersion: "" };

export const matches = (update: OtaUpdate, filters: Filters) =>
  (Object.keys(filters) as (keyof Filters)[]).every((name) => !filters[name] || update[name] === filters[name]);

interface History {
  updates: OtaUpdate[] | null;
  next: number | null;
  loading: boolean;
  error: string | null;
}

export const useUpdates = (appId: string, filters: Filters) => {
  const [history, setHistory] = useState<History>({ updates: null, next: null, loading: true, error: null });
  const { channel, platform, runtimeVersion } = filters;
  const request = useRef(0);
  /** Where the last page asked for starts, to ask again after a failure. */
  const last = useRef<number | null>(null);
  const load = useCallback(
    async (before: number | null) => {
      const id = ++request.current;
      last.current = before;
      setHistory((h) => ({ ...h, loading: true, error: null }));
      const query = new URLSearchParams({ limit: "25" });
      for (const [name, value] of Object.entries({ channel, platform, runtimeVersion })) if (value) query.set(name, value);
      if (before !== null) query.set("before", String(before));
      try {
        const page = await api<OtaUpdates>(`/api/apps/${appId}/ota/updates?${query}`);
        // Filters that changed meanwhile already asked for something else.
        if (id !== request.current) return;
        setHistory((h) => ({
          updates: before === null ? page.updates : [...(h.updates ?? []), ...page.updates],
          next: page.next,
          loading: false,
          error: null,
        }));
      } catch (error) {
        if (id !== request.current || error instanceof UnauthorizedError) return;
        setHistory((h) => ({ ...h, loading: false, error: error instanceof Error ? error.message : String(error) }));
      }
    },
    [appId, channel, platform, runtimeVersion],
  );
  useEffect(() => {
    void load(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a counter, not a node: the newest value is the one to change.
    return () => void request.current++;
  }, [load]);
  return { ...history, reload: () => void load(null), more: () => void load(history.next), retry: () => void load(last.current) };
};
