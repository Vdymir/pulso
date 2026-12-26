import type { AlertRule, Issue, PayerAlert, Revenue } from "./api.ts";
import { ago, counted, int, money, pct, platformName } from "./format.ts";
import type { Urgency } from "./level.tsx";
import { tr } from "./locale.ts";
import type { Release, ReleaseHealth } from "./tabs/Releases.tsx";

/**
 * What needs a person, decided from answers the screens already load. Pure: `now` and the data come from the caller.
 */

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** An open issue nobody has seen for this long is quiet. */
export const QUIET_AFTER = 7 * DAY;
/** Fewer sessions than this say nothing about a release. The server uses the same number. */
const MIN_SESSIONS = 30;
/** The thresholds of `<Health>`. */
const UNSTABLE = 0.98;
const STABLE = 0.995;

export interface AttentionItem {
  id: string;
  level: Exclude<Urgency, "ok">;
  title: string;
  /** One line that explains the title with figures. */
  facts: string;
  /** The button, and where it leads. */
  action: string;
  href: string;
  /** Place among the kinds of a level, then who is affected and when. `rankAttention` reads them. */
  order: number;
  subscribers: number;
  users: number;
  lastSeen: number;
}

/** Leave out what has not loaded or failed: its rules simply do not run. */
export interface AttentionSources {
  alerts?: Pick<AlertRule, "id" | "name" | "state" | "lastFiredAt">[] | null;
  issues?: Issue[] | null;
  /** "unused" when the app has no revenue, so any open issue seen in the last week is worth watching. */
  payers?: PayerAlert[] | "unused" | null;
  releases?: ReleaseHealth | null;
  revenue?: Pick<Revenue["kpis"], "atRiskMrr" | "billingIssues" | "cancelledButActive"> | null;
}

const LEVEL_ORDER: Record<AttentionItem["level"], number> = { act: 0, watch: 1, quiet: 2 };

/** Worst first: by level, then kind, then active subscribers, users and the most recent. */
export const rankAttention = (items: AttentionItem[]): AttentionItem[] =>
  [...items].sort(
    (a, b) =>
      LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level] ||
      a.order - b.order ||
      b.subscribers - a.subscribers ||
      b.users - a.users ||
      b.lastSeen - a.lastSeen,
  );

interface Problem {
  id: string;
  type: string;
  status: string;
  fatal: number;
  users: number;
  events: number;
  lastSeen: number;
  lastRelease?: string | null;
  /** Active subscribers it reached, or null where nobody counted them. */
  subscribers: number | null;
  href: string;
  /** Named in the title when the page shows several apps. */
  app?: string;
}

/** Rules 2, 3, 6 and 8: one row per issue, at its highest level. */
const problemItem = (p: Problem, days: number, now: number): AttentionItem | null => {
  if (p.status !== "open" && p.status !== "regressed") return null;
  const where = p.app ? tr(` in ${p.app}`, ` en ${p.app}`) : "";
  const quietFor = now - p.lastSeen;
  const on = p.lastRelease ? tr(` on ${p.lastRelease}`, ` en la ${p.lastRelease}`) : "";
  const seen = tr(`Last seen ${ago(p.lastSeen, now)}${on}.`, `Visto por última vez ${ago(p.lastSeen, now)}${on}.`);
  const users = counted(p.users, tr("user", "usuario"), tr("users", "usuarios"));
  const events = counted(p.events, tr("event", "evento"), tr("events", "eventos"));
  const crashes = counted(p.fatal, tr("time", "vez"), tr("times", "veces"));
  const reach = tr(`${users} and ${events} in ${days} days. ${seen}`, `${users} y ${events} en ${days} días. ${seen}`);
  const item = (level: AttentionItem["level"], title: string, facts: string, action = tr("Open issue", "Abrir incidencia")) => ({
    id: `issue-${p.id}`,
    level,
    title,
    facts,
    action,
    href: p.href,
    order: 2,
    subscribers: p.subscribers ?? 0,
    users: p.users,
    lastSeen: p.lastSeen,
  });
  if (p.status === "regressed")
    return item(
      "act",
      tr(`${p.type} is back${where} after being resolved`, `${p.type} ha vuelto${where} después de resolverse`),
      reach,
    );
  if (p.fatal > 0 && quietFor <= 2 * DAY)
    return item(
      "act",
      p.app
        ? tr(`${p.type} is closing ${p.app}`, `${p.type} cierra ${p.app}`)
        : tr(`${p.type} is closing the app`, `${p.type} cierra la app`),
      tr(
        `It closed the app ${crashes} and reached ${users} in ${days} days. ${seen}`,
        `Ha cerrado la app ${crashes} a ${users} en ${days} días. ${seen}`,
      ),
    );
  if (quietFor > QUIET_AFTER) {
    const quietDays = Math.round(quietFor / DAY);
    return item(
      "quiet",
      tr(`${p.type}${where} stopped ${quietDays} days ago`, `${p.type}${where} paró hace ${quietDays} días`),
      p.fatal > 0
        ? tr(
            `It closed the app ${crashes}${p.lastRelease ? `, last${on}` : ""}.`,
            `Cerró la app ${crashes}${p.lastRelease ? `, la última${on}` : ""}.`,
          )
        : reach,
      tr("Review issue", "Revisar incidencia"),
    );
  }
  if (p.subscribers === null)
    return item("watch", tr(`${p.type} affects ${users}${where}`, `${p.type} afecta a ${users}${where}`), reach);
  if (p.subscribers === 0) return null;
  const subscribers = counted(
    p.subscribers,
    tr("active subscriber", "suscriptor activo"),
    tr("active subscribers", "suscriptores activos"),
  );
  return item("watch", tr(`${p.type}${where} is reaching ${subscribers}`, `${p.type}${where} afecta a ${subscribers}`), reach);
};

export interface LatestRelease {
  platform: string;
  release: Release;
}

/** The newest release of each platform that enough people use to judge it. */
export const latestReleases = (health: ReleaseHealth): LatestRelease[] =>
  health.platforms.flatMap(({ platform, releases }) => {
    const [release] = releases
      .filter((r) => r.version !== "unknown" && r.sessions >= MIN_SESSIONS && r.firstSeen !== null)
      .sort((a, b) => (b.firstSeen ?? 0) - (a.firstSeen ?? 0));
    return release ? [{ platform, release }] : [];
  });

const releaseLevel = ({ release }: LatestRelease) =>
  release.comparison.verdict === "regressed" || (release.crashFreeSessions ?? 1) < UNSTABLE
    ? "act"
    : (release.crashFreeSessions ?? 1) < STABLE
      ? "watch"
      : null;

/** Rules 4 and 5. Platforms on the same version and level share a row; otherwise each row names its platform. */
const releaseItems = (health: ReleaseHealth, href: string): AttentionItem[] => {
  const latest = latestReleases(health);
  const [first] = latest;
  if (!first) return [];
  const shared = latest.every((l) => l.release.version === first.release.version && releaseLevel(l) === releaseLevel(first));
  return (shared ? [latest] : latest.map((l) => [l])).flatMap((group): AttentionItem[] => {
    const one = group[0] as LatestRelease;
    const level = releaseLevel(one);
    if (!level) return [];
    const total = (pick: (r: Release) => number) => group.reduce((sum, l) => sum + pick(l.release), 0);
    const sessions = total((r) => r.sessions);
    const crashed = total((r) => r.crashedSessions);
    const { version } = one.release;
    const baseline = group.map((l) => l.release.comparison).find((c) => c.baseline && (c.sessionsDelta ?? 0) < 0)?.baseline;
    const name = shared
      ? version
      : tr(`${version} on ${platformName(one.platform)}`, `La ${version} de ${platformName(one.platform)}`);
    const rate = pct(1 - crashed / sessions);
    return [
      {
        id: `release-${shared ? "all" : one.platform}-${version}`,
        level,
        title:
          level === "act" && baseline
            ? tr(`${name} is less stable than ${baseline}`, `${name} es menos estable que la ${baseline}`)
            : tr(`${name} is at ${rate} crash-free`, `${name} tiene un ${rate} de sesiones sin fallos`),
        facts: tr(
          `${int(crashed)} of its ${int(sessions)} sessions crashed, so ${rate} were crash-free.`,
          `Fallaron ${int(crashed)} de sus ${int(sessions)} sesiones: un ${rate} sin fallos.`,
        ),
        action: tr("See release", "Ver versión"),
        href,
        order: level === "act" ? 3 : 1,
        subscribers: 0,
        users: total((r) => r.users),
        lastSeen: one.release.lastSeen ?? 0,
      },
    ];
  });
};

/** Everything that needs attention in one app, worst first. `days` is the period the sources cover. */
export const attention = (sources: AttentionSources, app: { id: string }, days: number, now = Date.now()): AttentionItem[] => {
  const base = `#/apps/${app.id}`;
  const countsPayers = sources.payers !== "unused";
  const subscribers = new Map(
    (sources.payers === "unused" ? null : sources.payers)?.map((p) => [p.id, p.activeSubscribers ?? 0]),
  );
  const fired = (at: number | null) =>
    at
      ? tr(`It was triggered ${ago(at, now)}.`, `Se activó ${ago(at, now)}.`)
      : tr("Its condition is met right now.", "Su condición se cumple ahora mismo.");
  const alerts = (sources.alerts ?? [])
    .filter((rule) => rule.state === "firing")
    .map((rule): AttentionItem => ({
      id: `alert-${rule.id}`,
      level: "act",
      title: tr(`${rule.name} is triggered`, `${rule.name}: alerta activada`),
      facts: fired(rule.lastFiredAt),
      action: tr("See alert", "Ver alerta"),
      href: `${base}/alerts`,
      order: 1,
      subscribers: 0,
      users: 0,
      lastSeen: rule.lastFiredAt ?? 0,
    }));
  const issues = (sources.issues ?? []).flatMap(
    (issue) =>
      problemItem(
        {
          ...issue,
          lastSeen: issue.last_seen,
          lastRelease: issue.last_release,
          subscribers: countsPayers ? (subscribers.get(issue.id) ?? 0) : null,
          href: `${base}/errors/${issue.id}`,
        },
        days,
        now,
      ) ?? [],
  );
  const releases = sources.releases ? releaseItems(sources.releases, `${base}/releases`) : [];
  return rankAttention([...alerts, ...issues, ...releases, ...revenueItems(sources.revenue, `${base}/revenue`)]);
};

/** Rule 7. */
const revenueItems = (kpis: AttentionSources["revenue"], href: string): AttentionItem[] => {
  if (!kpis || !((kpis.atRiskMrr ?? 0) > 0)) return [];
  const billing = counted(
    kpis.billingIssues,
    tr("subscription has", "suscripción tiene"),
    tr("subscriptions have", "suscripciones tienen"),
  );
  const canceled = counted(
    kpis.cancelledButActive,
    tr("is canceled", "está cancelada pero sigue activa"),
    tr("are canceled", "están canceladas pero siguen activas"),
  );
  const facts = [
    kpis.billingIssues > 0 && tr(`${billing} billing issues`, `${billing} problemas de cobro`),
    kpis.cancelledButActive > 0 && tr(`${canceled} but still active`, canceled),
  ].filter(Boolean);
  return [
    {
      id: "revenue-at-risk",
      level: "watch",
      title: tr(`${money(kpis.atRiskMrr)} of MRR is at risk`, `${money(kpis.atRiskMrr)} de MRR en riesgo`),
      facts: facts.length ? `${facts.join(tr(" and ", " y "))}.` : "",
      action: tr("See revenue", "Ver ingresos"),
      href,
      order: 3,
      subscribers: 0,
      users: 0,
      lastSeen: 0,
    },
  ];
};

/** One row of GET /api/portfolio/incidents. */
export interface PortfolioIncident {
  appId: string;
  appName: string;
  id: string;
  type: string;
  status: "open" | "regressed";
  users: number;
  fatal: number;
  events: number;
  lastSeen: number;
}

/**
 * The same rules over the incidents of every app. That answer does not count subscribers, so any open issue seen in
 * the last week is worth watching. Each title names its app.
 */
export const portfolioAttention = (incidents: PortfolioIncident[], days: number, now = Date.now()): AttentionItem[] =>
  rankAttention(
    incidents.flatMap(
      (i) => problemItem({ ...i, app: i.appName, subscribers: null, href: `#/apps/${i.appId}/errors/${i.id}` }, days, now) ?? [],
    ),
  );
