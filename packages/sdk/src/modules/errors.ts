// The errors module: exceptions, messages, native crashes and the global handlers.
import type { BaseClient, PulsoModule } from "../compose.js";
import { createErrorCapture } from "../error-capture.js";
import { installGlobalHandlers } from "../handlers.js";
import type { PulsoClient, PulsoOptions } from "../types.js";
import { noop } from "../util.js";

export type ErrorsApi = Pick<
  PulsoClient,
  "captureException" | "captureMessage" | "captureNativeCrash" | "addBreadcrumb" | "getRecentErrors" | "setErrorReporting"
>;

export interface ErrorsOptions extends Pick<
  PulsoOptions,
  "captureUnhandled" | "errorSampleRate" | "maxErrorsPerMinute" | "ignoreErrors" | "maxBreadcrumbs"
> {
  /**
   * Also send when sessions start and end, so the dashboard can tell which share of them had no crash. They follow
   * analytics consent. Off by default: errors alone say nothing about how much the app is used.
   */
  sessions?: boolean;
}

/** Unhandled errors, exceptions the app catches and native crashes, with breadcrumbs. */
export const errors = ({ sessions = false, ...options }: ErrorsOptions = {}): PulsoModule<"errors", ErrorsApi> => ({
  name: "errors",
  consents: sessions ? ["crashes", "analytics"] : ["crashes"],
  options,
  inert: () => ({
    captureException: noop,
    captureMessage: noop,
    captureNativeCrash: noop,
    addBreadcrumb: noop,
    getRecentErrors: () => [],
    setErrorReporting: noop,
  }),
  setup: (host) => {
    const { state, breadcrumbs, options: merged } = host.core;
    const capture = createErrorCapture(host.core);
    host.recentErrors = capture.recent;
    let handled: Parameters<typeof installGlobalHandlers>[0] | undefined;
    let uninstall: (() => void) | null = null;
    const install = () => {
      if (handled && state.reporting && merged.captureUnhandled !== false && !uninstall)
        uninstall = installGlobalHandlers(handled);
    };
    const remove = () => {
      uninstall?.();
      uninstall = null;
    };
    return {
      // `setErrorReporting` is the client's: consent is shared, and `reporting` tells this module.
      api: {
        captureException: capture.captureException,
        captureMessage: (message, opts) => capture.captureException({ name: "Message", message }, opts),
        captureNativeCrash: capture.captureNativeCrash,
        addBreadcrumb: ({ category, message, data }) => breadcrumbs.add(category, message, data),
        getRecentErrors: capture.recent,
      } as ErrorsApi,
      attach: (client) => {
        handled = client as BaseClient & ErrorsApi;
        install();
      },
      identity: (rotated) => {
        if (rotated) capture.clear();
      },
      reporting: (enabled) => {
        if (enabled) return install();
        remove();
        capture.clear();
      },
      close: remove,
    };
  },
});
