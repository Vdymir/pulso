// Error tracking on its own: the whole client is the errors module and what sends it.
import { type ClientOptions, createClient, type ModularClient, type ModularOptions, type PulsoModule } from "./compose.js";
import { errors, type ErrorsApi, type ErrorsOptions } from "./modules/errors.js";

type Modules = readonly [PulsoModule<"errors", ErrorsApi>];
export type ErrorsClient = ModularClient<Modules>;
export type CreateErrorsOptions = ClientOptions & ErrorsOptions & Pick<ModularOptions<Modules>, "integrations">;

/**
 * Track errors and nothing else: unhandled errors, the exceptions the app reports and native crashes. No events, no
 * sessions, no flags and no timers.
 *
 * @example
 * export const pulso = createErrors({ endpoint: "https://pulso.example.com", publicKey: "pk_demo" });
 * pulso.captureException(error);
 */
export const createErrors = (options: CreateErrorsOptions): ErrorsClient => {
  const { sessions, captureUnhandled, errorSampleRate, maxErrorsPerMinute, ignoreErrors, maxBreadcrumbs, ...shared } = options;
  const own: ErrorsOptions = {
    ...(sessions !== undefined ? { sessions } : {}),
    ...(captureUnhandled !== undefined ? { captureUnhandled } : {}),
    ...(errorSampleRate !== undefined ? { errorSampleRate } : {}),
    ...(maxErrorsPerMinute !== undefined ? { maxErrorsPerMinute } : {}),
    ...(ignoreErrors !== undefined ? { ignoreErrors } : {}),
    ...(maxBreadcrumbs !== undefined ? { maxBreadcrumbs } : {}),
  };
  return createClient({ ...shared, modules: [errors(own)] });
};

export { errors, type ErrorsApi, type ErrorsOptions };
export { memoryStorage, mmkvStorage } from "./storage.js";
export type { CaptureOptions, Consent, StorageAdapter } from "./types.js";
