import { createElement, useEffect, useRef, useState } from "react";
import { AppState, Platform } from "react-native";
import { requireOptionalNativeModule } from "expo";
import { useSegments } from "expo-router";
import * as Application from "expo-application";
import * as Device from "expo-device";
import * as Updates from "expo-updates";
import AsyncStorage from "@react-native-async-storage/async-storage";
import NetInfo from "@react-native-community/netinfo";
import { createPulso, PulsoProvider as Provider } from "@vdymirlabs/pulso/react";
import { analytics, config as configModule, createClient, errors, feedback, flags, performance } from "@vdymirlabs/pulso/modules";

/** What pulso-native knows about this launch. Null without it (Expo Go, web), or after a JavaScript reload. */
function readLaunch() {
  try {
    return requireOptionalNativeModule("PulsoNative")?.readLaunch?.() ?? null;
  } catch {
    return null;
  }
}

export function createExpoPulso(options) {
  const { autoTrack = true, storage = AsyncStorage, config, ...rest } = options;
  const enabled = (key) => autoTrack !== false && autoTrack[key] !== false;
  let current;
  const base = {
    launch: readLaunch(),
    ...rest,
    storage,
    appState: AppState,
    app: {
      version: Application.nativeApplicationVersion,
      buildNumber: Application.nativeBuildVersion,
      platform: Platform.OS,
      updateId: Updates.updateId,
      runtimeVersion: Updates.runtimeVersion,
      channel: Updates.channel,
      ...(rest.app ?? {}),
    },
    device: { ...(enabled("device") && { model: Device.modelName, os: Platform.Version }), ...(rest.device ?? {}) },
    connectivity:
      rest.connectivity ??
      (enabled("network")
        ? (notify) =>
            NetInfo.addEventListener((state) => {
              if (state.isConnected == null) return;
              const online = state.isConnected && state.isInternetReachable !== false;
              notify(online);
              if (current !== undefined && online !== current)
                queueMicrotask(() => client.track("connectivity_changed", { online }));
              current = online;
            })
        : undefined),
    integrations: [
      ...(rest.integrations ?? []),
      (sdk) => {
        let live = true;
        const key = "pulso:install:" + rest.publicKey;
        let checking = false;
        const install = () => {
          if (!enabled("install") || checking || !sdk.getConsent().analytics) return;
          checking = true;
          void Promise.resolve()
            .then(() => storage.getItem(key))
            .then((seen) => {
              if (!live || seen || !sdk.getConsent().analytics) return;
              sdk.track("first_open");
              return storage.setItem(key, "1");
            })
            .catch(() => {})
            .finally(() => {
              checking = false;
            });
        };
        install();
        const stop = sdk.onConsentChange(install);
        if (enabled("opens")) sdk.track("app_open");
        let background = false;
        const sub = AppState.addEventListener("change", (state) => {
          if (state === "background") background = true;
          if (state === "active" && background) {
            background = false;
            if (enabled("opens")) sdk.track("app_open");
          }
        });
        return () => {
          live = false;
          stop();
          sub.remove();
        };
      },
    ],
  };
  // Remote config is opt-in: without `config` the client is the plain one, with no extra requests. With it, the client
  // has the modules of `createPulso` and one more.
  const client = config
    ? createClient({
        ...base,
        modules: [
          analytics(),
          errors(),
          performance(),
          flags(rest.defaults ? { defaults: rest.defaults } : {}),
          feedback(),
          configModule(config),
        ],
      })
    : createPulso(base);
  tracking.set(client, autoTrack);
  return client;
}

// The client lives outside the tree so that it survives React remounts.
const tracking = new WeakMap();
export function PulsoProvider({ client, children, autoTrack, apiKey, endpoint, options }) {
  const [owned, setOwned] = useState(null);
  const initial = useRef({ apiKey, endpoint, options, autoTrack });
  useEffect(() => {
    if (client) return;
    const config = initial.current;
    const instance = createExpoPulso({
      ...config.options,
      publicKey: config.apiKey,
      endpoint: config.endpoint,
      autoTrack: config.autoTrack,
    });
    setOwned(instance);
    return () => instance.close();
  }, [client]);
  const sdk = client ?? owned;
  if (!sdk) return null;
  return createElement(TrackedProvider, { client: sdk, autoTrack: autoTrack ?? tracking.get(sdk) }, children);
}

function TrackedProvider({ client, children, autoTrack = true }) {
  const segments = useSegments();
  const route = "/" + segments.join("/");
  const last = useRef(null);
  const screens = autoTrack !== false && autoTrack.screens !== false;
  const startup = autoTrack !== false && autoTrack.startup !== false;
  useEffect(() => {
    if (startup) client.markAppReady();
  }, [client, startup]);
  useEffect(() => {
    if (!screens) return;
    if (last.current !== route) client.screen(route);
    last.current = route;
    let start = AppState.currentState === "background" ? null : Date.now();
    let elapsed = 0;
    const stop = () => {
      if (start !== null) elapsed += Math.max(0, Date.now() - start);
      start = null;
    };
    const sub = AppState.addEventListener("change", (state) => {
      if (state !== "active") stop();
      else if (start === null) start = Date.now();
    });
    return () => {
      stop();
      sub.remove();
      if (elapsed > 0) client.screenDuration(route, elapsed);
    };
  }, [client, route, screens]);
  return createElement(Provider, { client }, children);
}
