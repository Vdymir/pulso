package com.pulso.nativecrash

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class PulsoNativeModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("PulsoNative")
    OnCreate { AppLaunch.observe() }
    Function("readLaunch") { AppLaunch.read() }
    AsyncFunction("readCrashes") {
      readReports(appContext.reactContext)
    }
  }
}
