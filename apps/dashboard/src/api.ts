import { tr } from "./locale.ts";
const TOKEN_KEY = "pulso:admin-token";

export const getToken = () => localStorage.getItem(TOKEN_KEY);
export const setToken = (t: string | null) => (t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY));

export class UnauthorizedError extends Error {}

const listeners = new Set<() => void>();
/** Se avisa cuando la API responde 401 (token inválido): la app vuelve al login. */
export const onUnauthorized = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};

const messages: Record<string, string> = {
  "Name is required": tr("Name is required", "Se requiere un nombre"),
  "Invalid data": tr("Invalid data", "Datos no válidos"),
  "Invalid status": tr("Invalid status", "Estado no válido"),
  "Specify a flag and a conversion event": tr(
    "Specify a flag and a conversion event",
    "Indica el flag y el evento de conversión",
  ),
  "Choose between 2 and 10 funnel steps": tr("Choose between 2 and 10 funnel steps", "Elige entre 2 y 10 pasos del embudo"),
  "Invalid key (letters, numbers, _ . : -)": tr(
    "Invalid key (letters, numbers, _ . : -)",
    "Clave no válida (letras, números, _ . : -)",
  ),
  "not found": tr("Not found", "No encontrado"),
};

export async function api<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await fetch(path, {
    method: init.method ?? "GET",
    headers: {
      authorization: `Bearer ${getToken() ?? ""}`,
      ...(init.body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
  if (res.status === 401) {
    for (const l of listeners) l();
    throw new UnauthorizedError(tr("Unauthorized", "No autorizado"));
  }
  if (res.status === 204) return null as T;
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const message = data?.error ?? data?.message ?? `HTTP ${res.status}`;
    throw new Error(Object.hasOwn(messages, message) ? messages[message] : message);
  }
  return data as T;
}

/** Descarga un binario autenticado (capturas) y devuelve una URL blob. */
export async function apiBlobUrl(path: string): Promise<string> {
  const res = await fetch(path, { headers: { authorization: `Bearer ${getToken() ?? ""}` } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return URL.createObjectURL(await res.blob());
}

// ───────── Tipos (apps/server/src/app.ts + metrics.ts) ─────────

export interface AppInfo {
  id: string;
  name: string;
  publicKey: string;
  createdAt: number;
  revenueCat: { webhookUrl: string; authorizationHeader: string; signingSecretConfigured: boolean };
}

export interface Portfolio {
  totals: { netRevenue: number | null; mrr: number | null; activeUsers: number | null; activeSubscriptions: number | null };
  apps: {
    id: string;
    name: string;
    activeUsers: number;
    mau: number;
    sessions: number;
    crashFreeSessions: number | null;
    netRevenue: number;
    mrr: number;
    activeSubscriptions: number;
    arpu: number | null;
    openIssues: number;
    newFeedback: number;
    daily: { day: string; users: number; revenue: number }[];
  }[];
}

export interface Breakdown {
  value: string;
  sessions: number;
  users: number;
  crash_free: number | null;
}
export interface EventStat {
  name: string;
  count: number;
  users: number;
  last_seen: number;
}

export interface Overview {
  kpis: {
    activeUsers: number;
    dau: number;
    wau: number;
    mau: number;
    newUsers: number;
    sessions: number;
    avgSessionSec: number | null;
    crashFreeSessions: number | null;
    crashFreeUsers: number | null;
    errors: number;
    fatalErrors: number;
    openIssues: number;
    newFeedback: number;
    netRevenue: number | null;
    mrr: number | null;
    activeSubscriptions: number;
    arpu: number | null;
  };
  daily: { day: string; users: number; sessions: number; crashed: number; newUsers: number; errors: number; revenue: number }[];
  topEvents: EventStat[];
  topScreens: EventStat[];
  platforms: Breakdown[];
  versions: Breakdown[];
}

export interface EventDetail {
  name: string;
  daily: { day: string; count: number; users: number }[];
  props: string[];
  values: { value: string | number; count: number; users: number }[];
}

export interface FunnelStep {
  name: string;
  users: number;
  conversion: number | null;
  stepConversion: number | null;
  medianSecFromPrev: number | null;
}
export interface Cohort {
  week: string;
  size: number;
  retention: (number | null)[];
}

export interface Issue {
  id: string;
  type: string;
  message: string;
  culprit: string | null;
  status: string;
  first_seen: number;
  last_seen: number;
  total: number;
  fatal_count: number;
  first_release: string | null;
  last_release: string | null;
  events: number;
  users: number;
  fatal: number;
}
export interface IssueDetail {
  releases: { version: string | null; ota: string | null; firstSeen: number; lastSeen: number; events: number; users: number }[];
  issue: {
    id: string;
    type: string;
    message: string;
    culprit: string | null;
    status: string;
    first_seen: number;
    last_seen: number;
    count: number;
    fatal_count: number;
    first_release: string | null;
    last_release: string | null;
  };
  latest: null | {
    id: string;
    ts: number;
    rawStack?: string | null;
    stack: string | null;
    fatal: number;
    handled: number;
    user_key: string | null;
    platform: string | null;
    app_version: string | null;
    session_id: string | null;
    tags: Record<string, string> | null;
    extra: Record<string, unknown> | null;
    device: Record<string, unknown> | null;
    breadcrumbs: { ts: number; category: string; message: string; data?: unknown }[] | null;
  };
  daily: { day: string; events: number; users: number }[];
  versions: { value: string; events: number }[];
  platforms: { value: string; events: number }[];
  users: number;
  payingUsers: number;
}

export interface Performance {
  metrics: { name: string; unit: string; count: number; p50: number | null; p75: number | null; p95: number | null }[];
  http: {
    method: string;
    host: string;
    path: string;
    count: number;
    p50: number | null;
    p95: number | null;
    errorRate: number | null;
  }[];
  trends: Record<string, { day: string; p75: number | null }[]>;
}

export interface Revenue {
  kpis: {
    grossRevenue: number | null;
    refunds: number | null;
    netRevenue: number | null;
    proceeds: number | null;
    mrr: number | null;
    arr: number | null;
    activeSubscriptions: number;
    activeTrials: number;
    billingIssues: number;
    cancelledButActive: number;
    atRiskMrr: number | null;
    newPaidSubscriptions: number;
    trialsStarted: number;
    trialConversions: number;
    churned: number;
    payingUsers: number;
    arpu: number | null;
    arppu: number | null;
    payerConversion: number | null;
    payersWithCrashes: number;
  };
  daily: { day: string; revenue: number | null; refunds: number | null }[];
  byProduct: { product: string; revenue: number | null; transactions: number }[];
  byStore: { key: string; revenue: number | null }[];
  byCountry: { key: string; revenue: number | null }[];
  byPlatform: { key: string; revenue: number | null }[];
  recent: {
    id: string;
    type: string;
    app_user_id: string | null;
    user_key: string | null;
    product_id: string | null;
    period_type: string | null;
    store: string | null;
    environment: string | null;
    price_usd: number | null;
    currency: string | null;
    price_local: number | null;
    country: string | null;
    cancel_reason: string | null;
    ts: number;
  }[];
}

export interface FeedbackItem {
  id: string;
  kind: "bug" | "idea" | "other";
  message: string;
  email: string | null;
  has_screenshot: number;
  user_key: string | null;
  session_id: string | null;
  platform: string | null;
  app_version: string | null;
  metadata: Record<string, unknown> | null;
  status: string;
  created_at: number;
}

export type FlagValue = boolean | string | number;
export interface Condition {
  attr: string;
  op: string;
  value: string | number | string[];
}
export interface Flag {
  key: string;
  type: "boolean" | "string" | "number";
  defaultValue: FlagValue;
  enabled: boolean;
  description?: string;
  rules: { conditions: Condition[]; value: FlagValue }[];
  rollout: { percentage: number; value: FlagValue } | null;
}

export interface UserTimeline {
  userKey: string;
  traits: Record<string, unknown>;
  summary: {
    sessions: number;
    first_seen: number | null;
    last_seen: number | null;
    crashes: number | null;
    platforms: string | null;
    versions: string | null;
    ltv: number | null;
  };
  subscriptions: {
    key: string;
    productId: string | null;
    store: string | null;
    status: string;
    periodType: string | null;
    expiresAt: number | null;
    willRenew: boolean;
    billingIssue: boolean;
    lastPrice: number | null;
    periodDays: number | null;
  }[];
  timeline: { ts: number; kind: string; title: string; detail: string | null; session_id: string | null }[];
}
