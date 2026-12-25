// Error reports: exceptions, messages and crashes that the platform reported on an earlier launch.
import type { ClientCore } from "./core.js";
import { createRateLimiter, errorFields, isIgnored } from "./errors.js";
import { clip, clipOptional } from "./sanitize.js";
import type { CaptureOptions, Flags, PulsoClient, PulsoEvent } from "./types.js";
import { randomId } from "./util.js";

/** The same error repeated within this time counts once (for example, one per frame). */
const REPEAT_WINDOW_MS = 1_000;
const RECENT_ERRORS = 5;

export const createErrorCapture = (core: ClientCore) => {
  const { options, state, platform, breadcrumbs, emit, base, log } = core;
  let recentErrors: { type: string; message: string; ts: number }[] = [];
  let lastError: { type: string; message: string; stack: string | undefined; ts: number } | null = null;
  const allowError = createRateLimiter(options.maxErrorsPerMinute ?? 30);
  const errorSampleRate = options.errorSampleRate ?? 1;
  const ignore = options.ignoreErrors ?? [];

  const captureException = (error: unknown, opts: CaptureOptions = {}) => {
    if (!state.reporting || state.closed) return;
    try {
      const fields = errorFields(error, opts);
      if (isIgnored(fields.message, ignore)) return;
      const t = Date.now();
      // The same error repeated (one per frame) counts once.
      if (
        lastError &&
        t - lastError.ts < REPEAT_WINDOW_MS &&
        lastError.type === fields.type &&
        lastError.message === fields.message &&
        lastError.stack === fields.stack &&
        !fields.fatal
      )
        return;
      lastError = { type: fields.type, message: fields.message, stack: fields.stack, ts: t };
      if (!fields.fatal && (Math.random() >= errorSampleRate || !allowError())) return;
      recentErrors = [...recentErrors, { type: fields.type, message: fields.message.slice(0, 500), ts: t }].slice(-RECENT_ERRORS);
      const event: PulsoEvent = {
        ...base(),
        kind: "error",
        type: fields.type,
        message: fields.message,
        fatal: fields.fatal,
        handled: fields.handled,
        ...(fields.stack ? { stack: fields.stack } : {}),
        ...(fields.tags ? { tags: fields.tags } : {}),
        ...(fields.extra ? { extra: fields.extra } : {}),
        ...(fields.fingerprint ? { fingerprint: fields.fingerprint } : {}),
      };
      const crumbs = breadcrumbs.get();
      if (crumbs.length > 0) event.breadcrumbs = crumbs;
      breadcrumbs.add("error", `${fields.type}: ${fields.message}`);
      emit(event, { urgent: fields.fatal });
    } catch (e) {
      log("could not capture the error", e);
    }
  };

  const captureNativeCrash: PulsoClient<Flags>["captureNativeCrash"] = (report) => {
    if (!state.reporting || state.closed || !Number.isSafeInteger(report.ts) || report.ts <= 0) return;
    const appVersion = clipOptional(report.version, 80);
    const buildNumber = clipOptional(report.build, 80);
    emit(
      {
        kind: "error",
        id: randomId(),
        ts: report.ts,
        type: clip(report.type, 200),
        message: clip(report.message ?? "Native crash", 4000),
        fatal: report.fatal !== false,
        handled: false,
        ctx: {
          platform,
          ...(appVersion !== undefined ? { appVersion } : {}),
          ...(buildNumber !== undefined ? { buildNumber } : {}),
        },
        ...(report.stack != null ? { stack: report.stack.slice(0, 32000) } : {}),
        tags: { source: "native" },
      },
      { urgent: true },
    );
  };

  return {
    captureException,
    captureNativeCrash,
    recent: () => [...recentErrors],
    clear: () => {
      recentErrors = [];
      lastError = null;
    },
  };
};
