package com.pulso.nativecrash

import android.app.ActivityManager
import android.app.ApplicationExitInfo
import android.content.Context
import android.os.Build
import java.io.ByteArrayOutputStream
import java.io.InputStream

private const val SUMMARY = "pulso1"

/**
 * Crash and ANR exits of the main process since the last call (Android 11+). Each process stores its
 * version and build in its exit record, so every report names the build it came from.
 */
internal fun readReports(context: Context?): List<Map<String, Any>> {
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
        ApplicationExitInfo.REASON_ANR -> "ANR"
        else -> continue
      }
      val report = mutableMapOf<String, Any>("type" to kind, "ts" to exit.timestamp)
      parseSummary(exit.processStateSummary)?.let { (version, build) ->
        version?.let { report["version"] = it }
        build?.let { report["build"] = it }
      }
      if (exit.reason == ApplicationExitInfo.REASON_CRASH) report["message"] = "JVM crash"
      if (exit.reason == ApplicationExitInfo.REASON_CRASH_NATIVE) {
        // Android 12+ keeps the tombstone of a native crash; only its crashing thread is sent.
        runCatching { exit.traceInputStream?.use { Tombstone.read(readAtMost(it, 4_000_000)) } }
          .getOrNull()
          ?.let { tombstone ->
            report["message"] = tombstone.message
            tombstone.stack?.let { report["stack"] = it }
          }
      }
      if (exit.reason == ApplicationExitInfo.REASON_ANR) {
        report["message"] = exit.description?.let { "Application Not Responding: ${it.take(300)}" }
          ?: "Application Not Responding"
        runCatching { exit.traceInputStream?.use { mainThread(readAtMost(it, 2_000_000).toString(Charsets.UTF_8)) } }
          .getOrNull()
          ?.let { report["stack"] = it }
      }
      reports.add(report)
    }
    prefs.edit().putLong("last", maxOf(last, exits.maxOfOrNull { it.timestamp } ?: last)).apply()
    recordBuild(context, manager)
  }
  return reports
}

private fun recordBuild(context: Context, manager: ActivityManager) {
  runCatching {
    val info = context.packageManager.getPackageInfo(context.packageName, 0)
    val build = if (Build.VERSION.SDK_INT >= 28) info.longVersionCode.toString()
      else @Suppress("DEPRECATION") info.versionCode.toString()
    manager.setProcessStateSummary(
      listOf(SUMMARY, info.versionName.orEmpty().take(50), build).joinToString("\n").toByteArray()
    )
  }
}

internal fun parseSummary(bytes: ByteArray?): Pair<String?, String?>? {
  val parts = bytes?.toString(Charsets.UTF_8)?.split("\n") ?: return null
  if (parts.size != 3 || parts[0] != SUMMARY) return null
  return parts[1].ifEmpty { null } to parts[2].ifEmpty { null }
}

/** The main thread of an ANR dump, from its `"main"` header to the next blank line. */
internal fun mainThread(trace: String): String? {
  val lines = trace.lines()
  val start = lines.indexOfFirst { it.startsWith("\"main\"") }
  if (start < 0) return null
  val end = (start until lines.size).firstOrNull { lines[it].isBlank() } ?: lines.size
  return lines.subList(start, end).joinToString("\n").take(10000)
}

private fun readAtMost(input: InputStream, limit: Int): ByteArray {
  val out = ByteArrayOutputStream()
  val buffer = ByteArray(8192)
  while (out.size() < limit) {
    val n = input.read(buffer, 0, minOf(buffer.size, limit - out.size()))
    if (n < 0) break
    out.write(buffer, 0, n)
  }
  return out.toByteArray()
}
