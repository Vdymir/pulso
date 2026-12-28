// Where an event comes from: the release, deployment and environment the app declares, and the build that runs.
import { LIMITS } from "./sanitize.js";

/**
 * The release and deployment this copy of the app belongs to. Leave out what the app cannot know: a missing value is
 * stored as unknown, never guessed. Values are trimmed, and one that is empty, longer than 80 characters or has square
 * brackets or control characters is left out.
 */
export interface Deployment {
  /** Your name for the logical release, shared by all its builds and deployments, such as `"checkout-2.4.0"`. */
  releaseId?: string | null;
  /** The one rollout that delivered this copy, as your CI or host names it. A new one each time you deploy. */
  deploymentId?: string | null;
  /** Where it was deployed, such as `"production"` or `"preview"`. Not the sandbox or production of purchases. */
  environment?: string | null;
}

export interface EventContext {
  appVersion?: string;
  platform?: string;
  buildNumber?: string;
  updateId?: string;
  runtimeVersion?: string;
  channel?: string;
  releaseId?: string;
  deploymentId?: string;
  environment?: string;
}

/** A cut ID could name another release, so a value that does not fit is dropped rather than shortened. */
const known = (value: unknown): string | undefined => {
  const text = typeof value === "string" ? value.trim() : "";
  // eslint-disable-next-line no-control-regex -- control characters are what it rejects
  return text && text.length <= LIMITS.context && !/[[\]\x00-\x1f\x7f]/.test(text) ? text : undefined;
};

export const deploymentContext = (deployment: Deployment | null | undefined): EventContext => {
  const context: EventContext = {};
  for (const key of ["releaseId", "deploymentId", "environment"] as const) {
    const value = known(deployment?.[key]);
    if (value) context[key] = value;
  }
  return context;
};
