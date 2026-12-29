/**
 * The last answers of read-only reports, so a section people come back to shows at once while it asks again.
 * They live in memory only, for a few minutes, and never survive a write or a change of session.
 */
const KEEP_MS = 5 * 60_000;
const MOST = 60;

/** Figures nobody edits. Settings, lists with actions and data about one person always wait for the server. */
const REPORTS =
  /^\/api\/(portfolio(\/incidents)?|apps\/[^/]+\/(overview|events(\/[^/]+)?|retention|payer-alerts|issues|performance(\/releases)?|attribution(\/conversion)?|traces|backend-(traces|operations)|release-health|release-comparison(\/options)?|release-recommendations|revenue(\/ltv)?|reports\/preview))$/;
/** Questions that travel as a POST and change nothing. */
const QUESTIONS =
  /^\/api\/apps\/[^/]+\/(funnel(\/breakdown)?|paths|release-comparison|release-recommendations|(cohorts|reports)\/preview)$/;

const pathname = (path: string) => path.split("?")[0] ?? path;
const kept = new Map<string, { data: unknown; askedAt: number }>();
/** Grows each time the answers are dropped, so one that was already on its way is not kept either. */
let generation = 0;

/** Identifies a request: its path, and its body when it has one. */
export const requestKey = (path: string, body?: unknown) => `${path} ${body === undefined ? "" : JSON.stringify(body)}`;

/** Whether a request may change what reports say. Anything not known to be a question counts as a change. */
export const changesData = (method: string, path: string) =>
  method !== "GET" && !(method === "POST" && QUESTIONS.test(pathname(path)));

/** The last answer to a request, or undefined when there is none recent enough. */
export const recall = (key: string | null): unknown => {
  const found = key === null ? undefined : kept.get(key);
  return found && Date.now() - found.askedAt < KEEP_MS ? found.data : undefined;
};

/** Call it when the request starts, and what it returns with the answer. */
export const rememberer = (path: string, body?: unknown) => {
  const askedIn = generation;
  const askedAt = Date.now();
  return (data: unknown) => {
    if (askedIn !== generation || !REPORTS.test(pathname(path))) return;
    const key = requestKey(path, body);
    // Two requests can cross: the one that asked last knows more.
    if ((kept.get(key)?.askedAt ?? 0) > askedAt) return;
    kept.delete(key);
    kept.set(key, { data, askedAt });
    const [oldest] = kept.keys();
    if (kept.size > MOST && oldest !== undefined) kept.delete(oldest);
  };
};

export const forgetReports = () => {
  generation++;
  kept.clear();
};
