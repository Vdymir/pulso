package com.pulso.nativecrash

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class PulsoNativeModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("PulsoNative")
    AsyncFunction("readCrashes") {
      readReports(appContext.reactContext)
    }
  }
}
