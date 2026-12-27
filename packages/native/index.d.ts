import type { AnyPulsoClient, AppLaunch } from "@vdymirlabs/pulso";
/** For the `integrations` of `createPulso`, or of `createErrors` and any client with the errors module. */
export function nativeCrashes(): (
  client: Pick<AnyPulsoClient, "getConsent" | "captureNativeCrash">,
) => Promise<void | (() => void)>;
export function nativeLaunch(): AppLaunch | null;
