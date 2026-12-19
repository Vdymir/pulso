// Tracking plan validation and code generation. Both reuse protocol/events.mjs, the same module
// behind `node protocol/events.mjs`, so the rules and generated files never drift from the CLI.
import { generate } from "../../../protocol/events.mjs";

export const languages = {
  typescript: { file: "events.ts", usage: 'track_purchase_completed(client, "premium", 9.99)' },
  swift: { file: "Events.swift", usage: 'await client.track_purchase_completed(p_product: "premium", p_price: 9.99)' },
  kotlin: { file: "Events.kt", usage: 'client.track_purchase_completed(p_product = "premium", p_price = 9.99)' },
  kmp: { file: "SharedEvents.kt", usage: 'client.track_purchase_completed(p_product = "premium", p_price = 9.99)' },
  dart: { file: "events.dart", usage: "client.track_purchase_completed(p_product: 'premium', p_price: 9.99)" },
} as const;
export type Language = keyof typeof languages;

export type PlanResult =
  | { valid: true; registry: Record<string, unknown>; events: string[]; errors: [] }
  | { valid: false; errors: string[] };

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
    return { valid: true, registry: registry as Record<string, unknown>, events, errors: [] };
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
  return { valid: false, errors };
}

export function generateHelpers(registry: Record<string, unknown>, language: Language) {
  const { file, usage } = languages[language];
  return { file, usage, source: (generate(registry) as Record<string, string>)[file] ?? "" };
}
