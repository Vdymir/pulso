package dev.pulso.pulso_sdk

import android.app.ActivityManager
import android.app.ApplicationExitInfo
import android.content.Context
import android.os.Build
import io.flutter.embedding.engine.plugins.FlutterPlugin
import io.flutter.plugin.common.MethodCall
import io.flutter.plugin.common.MethodChannel
import java.io.ByteArrayOutputStream
import java.io.InputStream

/**
 * Reports crash and ANR exits that Android recorded for this app's main process (Android 11+). Each
 * process stores its version and build in the exit record, so a report names the build it came from.
 */
class PulsoSdkPlugin : FlutterPlugin, MethodChannel.MethodCallHandler {
    private var channel: MethodChannel? = null
    private var context: Context? = null

    override fun onAttachedToEngine(binding: FlutterPlugin.FlutterPluginBinding) {
        AppLaunch.observe()
        context = binding.applicationContext
        channel = MethodChannel(binding.binaryMessenger, "dev.pulso/diagnostics").also {
            it.setMethodCallHandler(this)
        }
    }

    override fun onDetachedFromEngine(binding: FlutterPlugin.FlutterPluginBinding) {
        channel?.setMethodCallHandler(null)
        channel = null
        context = null
    }

    override fun onMethodCall(call: MethodCall, result: MethodChannel.Result) {
        when (call.method) {
            "readCrashes" -> result.success(runCatching { readCrashes() }.getOrDefault(emptyList()))
            "readLaunch" -> result.success(runCatching { AppLaunch.read() }.getOrNull())
            else -> result.notImplemented()
        }
    }

    private fun readCrashes(): List<Map<String, Any>> {
        val ctx = context ?: return emptyList()
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return emptyList()
        val manager = ctx.getSystemService(ActivityManager::class.java) ?: return emptyList()
        val reports =
            manager.getHistoricalProcessExitReasons(ctx.packageName, 0, 50).mapNotNull { exit ->
                if (exit.processName != ctx.packageName) return@mapNotNull null
                val type =
                    when (exit.reason) {
                        ApplicationExitInfo.REASON_CRASH -> "AndroidCrash"
                        ApplicationExitInfo.REASON_CRASH_NATIVE -> "AndroidNativeCrash"
                        ApplicationExitInfo.REASON_ANR -> "ANR"
                        else -> return@mapNotNull null
                    }
                val report = mutableMapOf<String, Any>("type" to type, "ts" to exit.timestamp)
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
                    report["message"] =
                        exit.description?.let { "Application Not Responding: ${it.take(300)}" }
                            ?: "Application Not Responding"
                    runCatching {
                            exit.traceInputStream?.use { mainThread(readAtMost(it, 2_000_000).toString(Charsets.UTF_8)) }
                        }
                        .getOrNull()
                        ?.let { report["stack"] = it }
                }
                report
            }
        recordBuild(ctx, manager)
        return reports
    }

    private fun recordBuild(ctx: Context, manager: ActivityManager) {
        runCatching {
            val info = ctx.packageManager.getPackageInfo(ctx.packageName, 0)
            val build =
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) info.longVersionCode.toString()
                else @Suppress("DEPRECATION") info.versionCode.toString()
            manager.setProcessStateSummary(
                listOf(SUMMARY, info.versionName.orEmpty().take(50), build).joinToString("\n").toByteArray()
            )
        }
    }

    companion object {
        private const val SUMMARY = "pulso1"

        fun parseSummary(bytes: ByteArray?): Pair<String?, String?>? {
            val parts = bytes?.toString(Charsets.UTF_8)?.split("\n") ?: return null
            if (parts.size != 3 || parts[0] != SUMMARY) return null
            return parts[1].ifEmpty { null } to parts[2].ifEmpty { null }
        }

        /** The main thread of an ANR dump, from its `"main"` header to the next blank line. */
        fun mainThread(trace: String): String? {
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
    }
}
