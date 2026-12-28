import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, type Overview, type ReportMetric, type ReportRun, UnauthorizedError } from "./api.ts";
import { isoDay } from "./csv.ts";
import { netOf } from "./format.ts";
import { preference, visit } from "./preferences.ts";
import { completeDays, daysToCompare, type Split, splitDaily } from "./period.ts";
import { recall, rememberer, requestKey } from "./report-cache.ts";
import type { ReleaseHealth } from "./tabs/Releases.tsx";

/**
 * GET with state. While it reloads it keeps the previous data (the view dims, with no jumps or
 * skeletons) until the new data arrives. A report seen a moment ago starts the same way, with its last answer.
 */
export function useApi<T>(path: string | null) {
  const [data, setData] = useState<T | null>(() => (path && (recall(requestKey(path)) as T | undefined)) || null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(data !== null);
  const [tick, setTick] = useState(0);
  const seq = useRef(0);
  useEffect(() => {
    if (!path) return;
    const id = ++seq.current;
    setLoading(true);
    const remember = rememberer(path);
    api<T>(path)
      .then((d) => {
        remember(d);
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

/** The state of a request nobody has to wait for. */
export interface Extra<T> {
  data: T | null;
  /** It answered, failed or was not needed: nothing more will arrive. */
  settled: boolean;
  /** It failed or answered something unexpected. Leave the page as it is and never show an error. */
  failed: boolean;
  /** The data is the last answer from a previous visit, and the new one has not arrived. */
  stale: boolean;
}

/**
 * A request that adds to a page already on screen, such as a comparison. `accept` checks the shape of the answer.
 * Data always belongs to the current `path` and `body`: it is dropped as soon as they change.
 */
export function useExtra<T>(path: string | null, accept: (data: unknown) => data is T, body?: unknown): Extra<T> {
  const key = path && requestKey(path, body);
  const [answer, setAnswer] = useState<{ key: string; data: T | null; stale?: boolean } | null>(() => {
    const last = recall(key);
    return key && last !== undefined && accept(last) ? { key, data: last, stale: true } : null;
  });
  const request = useRef({ accept, body });
  request.current = { accept, body };
  useEffect(() => {
    if (!path || !key) return;
    let live = true;
    const { accept, body } = request.current;
    const done = (data: T | null) => live && setAnswer({ key, data });
    const remember = rememberer(path, body);
    api<unknown>(path, body === undefined ? {} : { method: "POST", body }).then(
      (data) => {
        remember(data);
        done(accept(data) ? data : null);
      },
      () => done(null),
    );
    return () => {
      live = false;
    };
  }, [path, key]);
  const current = answer?.key === key ? answer : null;
  return {
    data: current?.data ?? null,
    settled: !path || current !== null,
    failed: !!path && current?.data === null,
    stale: current?.stale === true,
  };
}

const COMPARED = ["active_users", "sessions", "crash_free_sessions", "errors", "crashes"] as const satisfies ReportMetric[];
export type ComparedMetric = (typeof COMPARED)[number];
type Day = Overview["daily"][number];

/** One figure over the last complete days, and over as many days before them. */
export interface Compared {
  now: number | null;
  before: number | null;
}

export interface Previous {
  /** The days before the ones on screen, day by day, for `Channel.before`. */
  before: (Day | null)[];
  /** Pass one to `<Change>`. It is missing when a change would mislead, as in an app's first weeks. */
  change: Partial<Record<ComparedMetric | "net_revenue", Compared>>;
}

const isRun = (x: unknown): x is ReportRun => Array.isArray((x as ReportRun | null)?.widgets);
const isOverview = (x: unknown): x is Overview => Array.isArray((x as Overview | null)?.daily);
const isReleaseHealth = (x: unknown): x is ReleaseHealth => Array.isArray((x as ReleaseHealth | null)?.platforms);
const sum = (rows: Day[], pick: (row: Day) => number) => rows.reduce((total, row) => total + pick(row), 0);

/**
 * What the previous period looked like. Pass the number of days on screen once the page has its data, and null before,
 * so these requests never delay it. Null until everything arrived, and when anything fails.
 */
export function usePrevious(appId: string, days: number | null): Previous | null {
  const kpis = useExtra(days === null ? null : `/api/apps/${appId}/reports/preview`, isRun, {
    range: { type: "absolute", ...completeDays(days ?? 1) },
    filters: { platforms: [], appVersions: [] },
    widgets: COMPARED.map((metric) => ({ id: metric, type: "kpi", metric })),
  }).data;
  const daily = useExtra(days === null ? null : `/api/apps/${appId}/overview?days=${daysToCompare(days)}`, isOverview).data;
  return useMemo(() => {
    if (days === null || !daily) return null;
    const split: Split<Day> | null = splitDaily(
      daily.daily,
      days,
      (d) => d.users > 0 || d.sessions > 0 || d.errors > 0 || d.revenue !== 0 || !!d.refunds,
    );
    if (!split) return null;
    const change: Previous["change"] = {};
    if (split.comparable) {
      for (const widget of kpis?.widgets ?? [])
        if (widget.type === "kpi" && "value" in widget)
          change[widget.id as ComparedMetric] = { now: widget.value, before: widget.previous };
      change.net_revenue = { now: sum(split.recent, netOf), before: sum(split.earlier, netOf) };
    }
    return { before: split.before, change };
  }, [days, daily, kpis]);
}

/** A release as the recorder draws it: the UTC day of its first session, and its version. */
export interface ReleaseFlag {
  day: string;
  label: string;
}

/** First day of each version on any platform, oldest first. */
export const releaseFlags = (health: ReleaseHealth): ReleaseFlag[] => {
  const first = new Map<string, number>();
  for (const { version, firstSeen } of health.platforms.flatMap((p) => p.releases))
    if (version !== "unknown" && firstSeen !== null) first.set(version, Math.min(firstSeen, first.get(version) ?? Infinity));
  return [...first].sort((a, b) => a[1] - b[1]).map(([label, at]) => ({ day: isoDay(at), label }));
};

const NO_FLAGS: ReleaseFlag[] = [];

/** Release health and the flags for `<Recorder releases>`. Like `usePrevious`, pass null until the page has its data. */
export function useReleases(appId: string, days: number | null): Extra<ReleaseHealth> & { flags: ReleaseFlag[] } {
  const health = useExtra(days === null ? null : `/api/apps/${appId}/release-health?days=${days}`, isReleaseHealth);
  const flags = useMemo(() => (health.data ? releaseFlags(health.data) : NO_FLAGS), [health.data]);
  return { ...health, flags };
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

/**
 * The date range, shared by the portfolio and every app section: the last one people chose, or their fixed default period
 * until they pick another during this visit.
 */
export const useDays = () => {
  const [last, setLast] = useStored("pulso:days", 30);
  const [picked, setPicked] = useState(visit.days);
  const period = preference("period");
  const setDays = (days: number) => {
    visit.days = days;
    setPicked(days);
    setLast(days);
  };
  return [period === "last" ? last : (picked ?? Number(period)), setDays] as const;
};
