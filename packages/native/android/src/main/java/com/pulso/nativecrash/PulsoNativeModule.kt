package com.pulso.nativecrash

import android.app.ActivityManager
import android.app.ApplicationExitInfo
import android.os.Build
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class PulsoNativeModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("PulsoNative")
    AsyncFunction("readCrashes") {
      val context = appContext.reactContext
      val reports = mutableListOf<Map<String, Any>>()
      if (context != null && Build.VERSION.SDK_INT >= 30) {
        val prefs = context.getSharedPreferences("pulso.crash", 0)
        val last = prefs.getLong("last", 0)
        val manager = context.getSystemService(ActivityManager::class.java)
        val exits = manager.getHistoricalProcessExitReasons(context.packageName, 0, 50)
        for (exit in exits) {
          if (exit.timestamp <= last || exit.processName != context.packageName) continue
          val kind = when (exit.reason) {
            ApplicationExitInfo.REASON_CRASH -> "AndroidCrash"
            ApplicationExitInfo.REASON_CRASH_NATIVE -> "AndroidNativeCrash"
            else -> continue
          }
          reports.add(mapOf("type" to kind, "ts" to exit.timestamp))
        }
        prefs.edit().putLong("last", maxOf(last, exits.maxOfOrNull { it.timestamp } ?: last)).apply()
      }
      reports
    }
  }
}
