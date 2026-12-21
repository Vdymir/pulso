// Share the pure generator with the protocol CLI without bundling its filesystem entry point.
import { generate } from "../../../protocol/generate-events.mjs";
import { reservedWarnings } from "../../../protocol/reserved.mjs";

export const languages = {
  typescript: { file: "events.ts", usage: 'track_purchase_completed(client, "premium", 9.99)' },
  swift: { file: "Events.swift", usage: 'await client.track_purchase_completed(p_product: "premium", p_price: 9.99)' },
  kotlin: { file: "Events.kt", usage: 'client.track_purchase_completed(p_product = "premium", p_price = 9.99)' },
  kmp: { file: "SharedEvents.kt", usage: 'client.track_purchase_completed(p_product = "premium", p_price = 9.99)' },
  dart: { file: "events.dart", usage: "client.track_purchase_completed(p_product: 'premium', p_price: 9.99)" },
} as const;
export type Language = keyof typeof languages;

/**
 * Warnings never make a plan invalid. They flag reserved events (campaign_open and autocapture), props that ingest
 * drops from them and types it does not keep, and are only present when there is at least one.
 */
export type PlanResult =
  | { valid: true; registry: Record<string, unknown>; events: string[]; errors: []; warnings?: string[] }
  | { valid: false; errors: string[]; warnings?: string[] };

const withWarnings = <T extends PlanResult>(result: T, registry: unknown): T => {
  const warnings = reservedWarnings(registry);
  return warnings.length ? { ...result, warnings } : result;
};

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Validates a plan in the protocol/events.json format and reports every invalid event, not just the first. */
export function validatePlan(plan: unknown): PlanResult {
  let registry = plan;
  if (typeof plan === "string") {
    try {
      registry = JSON.parse(plan);
    } catch (error) {
      return { valid: false, errors: ["Invalid JSON: " + message(error)] };
    }
  }
  try {
    generate(registry);
    const events = Object.keys(registry as object);
    return withWarnings({ valid: true, registry: registry as Record<string, unknown>, events, errors: [] }, registry);
  } catch (error) {
    if (!registry || typeof registry !== "object" || Array.isArray(registry)) return { valid: false, errors: [message(error)] };
  }
  const errors: string[] = [];
  for (const [name, props] of Object.entries(registry)) {
    try {
      generate({ [name]: props });
    } catch (error) {
      errors.push(`${name}: ${message(error)}`);
    }
  }
  return withWarnings({ valid: false, errors }, registry);
}

export function generateHelpers(registry: Record<string, unknown>, language: Language) {
  const { file, usage } = languages[language];
  return { file, usage, source: (generate(registry) as Record<string, string>)[file] ?? "" };
}
