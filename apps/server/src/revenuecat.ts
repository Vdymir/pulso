import { createHmac } from "node:crypto";
import { type DB, json } from "./db.ts";
import { safeEqual } from "./util.ts";

/**
 * Integración con RevenueCat por webhook (Project settings → Integrations → Webhooks):
 *  - URL: {PUBLIC_URL}/v1/integrations/revenuecat/{appId}
 *  - Authorization header: el `rc_webhook_auth` de la app (se compara en tiempo constante).
 *  - Opcional: firma HMAC (`X-RevenueCat-Webhook-Signature: t=…,v1=…`) si se configura el secreto.
 * RevenueCat entrega "al menos una vez" y reintenta: se deduplica por `event.id`.
 * Los reembolsos llegan como CANCELLATION con `cancel_reason: CUSTOMER_SUPPORT` y precio negativo,
 * así que sumar `price` da directamente los ingresos netos de reembolsos.
 */

const SIGNATURE_MAX_AGE_S = 5 * 60;

export const verifyAuthorization = (expected: string, header: string | undefined): boolean => {
  if (!header) return false;
  const value = header.trim();
  return safeEqual(value, expected) || safeEqual(value, `Bearer ${expected}`);
};

export const verifySignature = (secret: string, rawBody: string, header: string | undefined, nowS = Date.now() / 1000) => {
  if (!header) return false;
  const parts = Object.fromEntries(header.split(",").map((p) => p.trim().split("=", 2) as [string, string]));
  const t = Number(parts.t);
  if (!parts.v1 || !Number.isFinite(t) || Math.abs(nowS - t) > SIGNATURE_MAX_AGE_S) return false;
  const expected = createHmac("sha256", secret).update(`${parts.t}.${rawBody}`).digest("hex");
  return safeEqual(expected, parts.v1);
};

type RcEvent = Record<string, unknown>;

const s = (v: unknown) => (typeof v === "string" && v !== "" ? v : null);
const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** The webhook as stored for reference, without subscriber attributes (email, phone, name, IP). */
const minimize = (payload: unknown): unknown => {
  const event = (payload as { event?: Record<string, unknown> } | null)?.event;
  if (!event || typeof event !== "object" || !("subscriber_attributes" in event)) return payload;
  const { subscriber_attributes: _dropped, ...rest } = event;
  return { ...(payload as object), event: rest };
};

export const createRevenueCat = (db: DB) => {
  const q = {
    alias: db.prepare("SELECT user_key FROM rc_aliases WHERE app_id = ? AND rc_app_user_id = ?"),
    knownUser: db.prepare("SELECT 1 FROM users WHERE app_id = ? AND user_id = ?"),
    insert: db.prepare(
      `INSERT OR IGNORE INTO revenue_events (
         id, app_id, type, app_user_id, original_app_user_id, user_key, product_id, period_type, store, environment,
         price_usd, price_local, currency, tax_pct, commission_pct, ts, purchased_at, expiration_at,
         transaction_id, original_transaction_id, is_trial_conversion, cancel_reason, expiration_reason, country, raw, received_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ),
  };

  /**
   * ¿Quién es en Pulso? 1) un alias enviado por el SDK (`linkRevenueCat`) para cualquiera de sus ids;
   * 2) un usuario identificado con el mismo id (lo recomendado: `Purchases.logIn(userId)`);
   * 3) si no, el propio appUserID (se corrige cuando llegue el alias).
   */
  const resolveUserKey = (appId: string, e: RcEvent): string | null => {
    const ids = [s(e.app_user_id), s(e.original_app_user_id), ...(Array.isArray(e.aliases) ? e.aliases.map(s) : [])].filter(
      (x): x is string => x !== null,
    );
    for (const id of ids) {
      const row = q.alias.get(appId, id) as { user_key: string } | undefined;
      if (row) return row.user_key;
    }
    for (const id of ids) if (!id.startsWith("$RCAnonymousID:") && q.knownUser.get(appId, id)) return id;
    return ids[0] ?? null;
  };

  const store = (appId: string, payload: unknown): { stored: boolean; type: string | null } => {
    const e = (payload as { event?: RcEvent } | null)?.event;
    if (!e || typeof e !== "object") return { stored: false, type: null };
    const type = s(e.type);
    const id = s(e.id);
    if (!type || !id) return { stored: false, type };
    if (type === "TEST") return { stored: false, type };
    const ts = n(e.event_timestamp_ms) ?? Date.now();
    const result = q.insert.run(
      id,
      appId,
      type,
      s(e.app_user_id),
      s(e.original_app_user_id),
      resolveUserKey(appId, e),
      s(e.product_id),
      s(e.period_type),
      s(e.store),
      s(e.environment),
      n(e.price),
      n(e.price_in_purchased_currency),
      s(e.currency),
      n(e.tax_percentage),
      n(e.commission_percentage),
      ts,
      n(e.purchased_at_ms),
      n(e.expiration_at_ms),
      s(e.transaction_id),
      s(e.original_transaction_id),
      typeof e.is_trial_conversion === "boolean" ? (e.is_trial_conversion ? 1 : 0) : null,
      s(e.cancel_reason),
      s(e.expiration_reason),
      s(e.country_code),
      json(minimize(payload)) ?? "{}",
      Date.now(),
    );
    return { stored: result.changes > 0, type };
  };

  return { store };
};
