import type { AppStateLike, Integration } from "./types.js";
import { monotonic, unref } from "./util.js";
export { instrumentFetch, observeWebVitals } from "./perf.js";

export function stalls({ appState, threshold = 500 }: { appState?: AppStateLike; threshold?: number } = {}): Integration {
  return (client) => {
    let previous = monotonic();
    let active = !appState?.currentState || appState.currentState === "active";
    const sub = appState?.addEventListener("change", (state) => {
      active = state === "active";
      previous = monotonic();
    });
    const timer = unref(
      setInterval(() => {
        const now = monotonic();
        const lag = now - previous - 250;
        previous = now;
        if (active && lag >= threshold) client.recordMetric("js.stall", lag);
      }, 250),
    );
    return () => {
      clearInterval(timer);
      sub?.remove();
    };
  };
}
