package dev.pulso.pulso_sdk

import android.app.ActivityManager
import android.app.ApplicationExitInfo
import android.content.Context
import android.os.Build
import io.flutter.embedding.engine.plugins.FlutterPlugin
import io.flutter.plugin.common.MethodCall
import io.flutter.plugin.common.MethodChannel

/** Reports crash exits that Android recorded for this app's main process (Android 11+). */
class PulsoSdkPlugin : FlutterPlugin, MethodChannel.MethodCallHandler {
    private var channel: MethodChannel? = null
    private var context: Context? = null

    override fun onAttachedToEngine(binding: FlutterPlugin.FlutterPluginBinding) {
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
        if (call.method != "readCrashes") return result.notImplemented()
        result.success(runCatching { readCrashes() }.getOrDefault(emptyList()))
    }

    private fun readCrashes(): List<Map<String, Any>> {
        val ctx = context ?: return emptyList()
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return emptyList()
        val manager = ctx.getSystemService(ActivityManager::class.java) ?: return emptyList()
        return manager.getHistoricalProcessExitReasons(ctx.packageName, 0, 50).mapNotNull { exit ->
            if (exit.processName != ctx.packageName) return@mapNotNull null
            val type =
                when (exit.reason) {
                    ApplicationExitInfo.REASON_CRASH -> "AndroidCrash"
                    ApplicationExitInfo.REASON_CRASH_NATIVE -> "AndroidNativeCrash"
                    else -> return@mapNotNull null
                }
            mapOf("type" to type, "ts" to exit.timestamp)
        }
    }
}
