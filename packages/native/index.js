import {requireOptionalNativeModule} from "expo";
export function nativeCrashes() {
  return async client => {
    const native=requireOptionalNativeModule("PulsoNative");
    if (!native) return;
    for (const report of await native.readCrashes()) client.captureNativeCrash(report);
  };
}
