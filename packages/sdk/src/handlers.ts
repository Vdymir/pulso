import type { PulsoClient } from "./types.js";

type Client = Pick<PulsoClient, "captureException" | "flush">;

const installed = new WeakMap<Client, () => void>();
/** Hermes solo admite un tracker de rechazos y no se puede quitar: se registra una vez y reparte. */
const hermesClients = new Set<Client>();
let hermesTrackerEnabled = false;

/**
 * Captura de errores no controlados:
 *  - React Native: ErrorUtils (crashes JS) + promesas rechazadas en Hermes.
 *  - Web: `error` y `unhandledrejection`; envía la cola en `pagehide` y al ocultar la pestaña.
 *  - Node: `uncaughtExceptionMonitor` (observa sin cambiar el comportamiento de Node: el proceso
 *    sigue muriendo como siempre, y con el modo por defecto también cubre los rechazos no manejados).
 * Idempotente por cliente. Devuelve la función para desinstalar.
 */
export const installGlobalHandlers = (client: Client): (() => void) => {
  const existing = installed.get(client);
  if (existing) return existing;
  const g = globalThis as Record<string, any>;
  const cleanups: (() => void)[] = [];
  let active = true;

  if (g.ErrorUtils) {
    const errorUtils = g.ErrorUtils;
    const previous = errorUtils.getGlobalHandler?.();
    const handler = (error: unknown, isFatal?: boolean) => {
      if (active) {
        client.captureException(error, { fatal: !!isFatal, handled: false, tags: { mechanism: "ErrorUtils" } });
        if (isFatal) void client.flush();
      }
      previous?.(error, isFatal);
    };
    errorUtils.setGlobalHandler(handler);
    cleanups.push(() => {
      // Solo se restaura si nadie ha encadenado otro handler encima.
      if (errorUtils.getGlobalHandler?.() === handler) errorUtils.setGlobalHandler(previous);
    });
    const enableTracker = g.HermesInternal?.enablePromiseRejectionTracker;
    if (enableTracker) {
      hermesClients.add(client);
      cleanups.push(() => hermesClients.delete(client));
      if (!hermesTrackerEnabled) {
        hermesTrackerEnabled = true;
        enableTracker({
          allRejections: true,
          onUnhandled: (_id: number, error: unknown) => {
            for (const c of hermesClients)
              c.captureException(error, { handled: false, tags: { mechanism: "unhandledrejection" } });
          },
        });
      }
    }
  } else if (g.addEventListener && g.document) {
    const onError = (e: { error?: unknown; message?: string }) =>
      client.captureException(e.error ?? new Error(e.message ?? "Unknown error"), {
        handled: false,
        tags: { mechanism: "onerror" },
      });
    const onRejection = (e: { reason?: unknown }) =>
      client.captureException(e.reason, { handled: false, tags: { mechanism: "unhandledrejection" } });
    const onHide = () => void client.flush({ keepalive: true });
    const onVisibility = () => {
      if (g.document.visibilityState === "hidden") onHide();
    };
    g.addEventListener("error", onError);
    g.addEventListener("unhandledrejection", onRejection);
    g.addEventListener("pagehide", onHide);
    g.document.addEventListener?.("visibilitychange", onVisibility);
    cleanups.push(() => {
      g.removeEventListener?.("error", onError);
      g.removeEventListener?.("unhandledrejection", onRejection);
      g.removeEventListener?.("pagehide", onHide);
      g.document.removeEventListener?.("visibilitychange", onVisibility);
    });
  } else if (typeof g.process?.on === "function" && g.process.versions?.node) {
    const proc = g.process;
    const onUncaught = (error: unknown, origin: string) => {
      client.captureException(error, {
        fatal: true,
        handled: false,
        tags: { mechanism: origin === "unhandledRejection" ? "unhandledrejection" : "uncaughtException" },
      });
    };
    proc.on("uncaughtExceptionMonitor", onUncaught);
    cleanups.push(() => proc.off?.("uncaughtExceptionMonitor", onUncaught));
  }

  const uninstall = () => {
    if (installed.get(client) !== uninstall) return;
    installed.delete(client);
    active = false;
    for (const c of cleanups) c();
  };
  installed.set(client, uninstall);
  return uninstall;
};
