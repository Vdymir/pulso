import { requireOptionalNativeModule } from "expo";

/** Emitted by the iOS module when MetricKit delivers crash or hang reports while the app runs. */
const DELIVERED = "onCrashesDelivered";

/**
 * Forward native crash and hang reports: MetricKit diagnostics on iOS, process exit records on Android.
 * Reports waiting at start are sent once the client is ready. On iOS, MetricKit usually delivers a crash
 * a few seconds after the next launch, so later deliveries are forwarded as they arrive until the client
 * closes. Requires crash consent; without the native module it does nothing.
 */
export function nativeCrashes() {
  return async (client) => {
    if (!client.getConsent().crashes) return;
    const native = requireOptionalNativeModule("PulsoNative");
    if (!native) return;
    let closed = false;
    // Reading moves the native cursor, so never read without consent or the reports would be lost.
    const forward = async () => {
      if (closed || !client.getConsent().crashes) return;
      for (const report of await native.readCrashes()) client.captureNativeCrash(report);
    };
    // Listen before the first read so a delivery during it is not missed. The native cursor returns each
    // report once, however many reads overlap. Android never emits the event.
    const subscription =
      typeof native.addListener === "function"
        ? native.addListener(DELIVERED, () => {
            forward().catch(() => {});
          })
        : undefined;
    try {
      await forward();
    } catch (e) {
      subscription?.remove();
      throw e;
    }
    return () => {
      closed = true;
      subscription?.remove();
    };
  };
}
