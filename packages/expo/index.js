import { createElement, useEffect, useRef } from "react";
import { AppState, Platform } from "react-native";
import { useSegments } from "expo-router";
import * as Application from "expo-application";
import * as Device from "expo-device";
import * as Updates from "expo-updates";
import AsyncStorage from "@react-native-async-storage/async-storage";
import NetInfo from "@react-native-community/netinfo";
import { createPulso, PulsoProvider as Provider } from "@pulso/sdk/react";

export function createExpoPulso(options) {
  const { autoTrack = true, storage = AsyncStorage, ...config } = options;
  const enabled = key => autoTrack !== false && autoTrack[key] !== false;
  const client = createPulso({
    ...config,
    storage,
    appState: AppState,
    app: {
      version: Application.nativeApplicationVersion,
      buildNumber: Application.nativeBuildVersion,
      platform: Platform.OS,
      updateId: Updates.updateId,
      runtimeVersion: Updates.runtimeVersion,
      channel: Updates.channel,
      ...config.app,
    },
    device: { ...(enabled("device") && {model:Device.modelName,os:Platform.Version}), ...config.device },
    connectivity: config.connectivity ?? (enabled("network") ? notify => NetInfo.addEventListener(state=>{
      if (state.isConnected != null) notify(state.isConnected && state.isInternetReachable !== false);
    }) : undefined),
    integrations: [...(config.integrations ?? []), sdk => {
      let live = true;
      const key = "pulso:install:" + config.publicKey;
      if (enabled("install") && config.analytics !== false && config.consent?.analytics !== false) {
        void Promise.resolve().then(()=>storage.getItem(key)).then(seen=>{
          if (!live || seen) return;
          sdk.track("first_open");
          return storage.setItem(key,"1");
        }).catch(()=>{});
      }
      if (enabled("opens")) sdk.track("app_open");
      let background = false;
      const sub = AppState.addEventListener("change",state=>{
        if (state==="background") background=true;
        if (state==="active" && background) {
          background=false;
          if (enabled("opens")) sdk.track("app_open");
        }
      });
      return ()=>{live=false;sub.remove();};
    }],
  });
  return client;
}

// El cliente vive fuera del árbol para sobrevivir a remontajes de React.
export function PulsoProvider({client,children,autoTrack=true}) {
  const segments = useSegments();
  const route = "/" + segments.join("/");
  const last = useRef(null);
  const screens = autoTrack !== false && autoTrack.screens !== false;
  const startup = autoTrack !== false && autoTrack.startup !== false;
  useEffect(()=>{
    if (startup) client.markAppReady();
  },[client,startup]);
  useEffect(()=>{
    if (!screens) return;
    if (last.current !== route) client.screen(route);
    last.current = route;
    let start = AppState.currentState==="background" ? null : Date.now();
    let elapsed = 0;
    const stop = ()=>{
      if (start!==null) elapsed+=Math.max(0,Date.now()-start);
      start=null;
    };
    const sub=AppState.addEventListener("change",state=>{
      if (state!=="active") stop();
      else if (start===null) start=Date.now();
    });
    return ()=>{
      stop();
      sub.remove();
      if (elapsed>0) client.screen(route,{durationMs:elapsed,measurement:"duration"});
    };
  },[client,route,screens]);
  return createElement(Provider,{client},children);
}
