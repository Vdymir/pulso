// What approving a rollout policy takes (protocol/ota-policies.md). protocol/generate.mjs derives the JSON Schema.
import { z } from "zod";

/** `manual` is what every channel has until somebody approves something else, and after they revoke it. */
export type PolicyMode = "manual" | "auto_pause";

export const otaPolicySchema = z.strictObject({
  /** What is authorized, in full. Pausing is the only thing that a policy can ever do. */
  mode: z.literal("auto_pause"),
  /** The revision of the policy that the approval was decided on. 0 when the channel never had one. */
  revision: z.int().min(0),
  /** The thresholds that the approval was decided on, as `settingsId` of the policies. Others need another approval. */
  settingsId: z.string().regex(/^[0-9a-f]{16}$/, "Expected the settingsId of the policies"),
});
export type OtaPolicyApproval = z.infer<typeof otaPolicySchema>;
