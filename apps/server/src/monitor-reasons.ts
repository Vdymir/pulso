// The closed list of what a check may say, apart from the schemas that use it.
import { z } from "zod";

/** What went wrong, as a closed list: details of a connection would turn monitors into a network scanner. */
const FAILURES = ["status", "text", "timeout", "connection", "tls", "dns_not_found", "bad_response", "redirects"] as const;
/** Why a check says nothing about the service. */
export const INCONCLUSIVE = ["blocked", "no_network", "dns_unavailable", "internal"] as const;
export const isInconclusive = (reason: CheckReason) => (INCONCLUSIVE as readonly string[]).includes(reason);
export const reasonSchema = z.enum([...FAILURES, ...INCONCLUSIVE]);
export type CheckReason = z.infer<typeof reasonSchema>;
