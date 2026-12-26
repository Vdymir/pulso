package dev.pulso

import java.util.concurrent.Callable
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class AppLaunchTest {
    @Test
    fun countsFromTheProcessAndSaysWhatCameBeforeTheClient() {
        val (value, attrs) = AppLaunch(800.0).start(200.0)!!
        assertEquals(1000.0, value)
        assertEquals(mapOf("type" to "cold", "source" to "process", "beforeSdkMs" to 800.0), attrs.toMap())
    }

    @Test
    fun countsFromTheClientWhenTheProcessStartIsUnknown() {
        val (value, attrs) = AppLaunch(null).start(200.0)!!
        assertEquals(200.0, value)
        assertEquals(mapOf<String, Any>("type" to "cold", "source" to "sdk_init"), attrs.toMap())
    }

    @Test
    fun onlyTheFirstClientOfAProcessCountsFromItsStart() {
        AppLaunch.current()
        assertNull(AppLaunch.current().beforeSdkMs)
    }

    @Test
    fun dropsStartsNobodyWaitedFor() {
        assertNull(AppLaunch(800.0, background = true).start(200.0))
        assertNull(AppLaunch(179_900.0).start(200.0))
        assertNull(AppLaunch(null).start(180_001.0))
    }

    @Test
    fun aBackgroundLaunchIsNotRecordedWhenThePersonOpensTheAppLater() {
        Pulso("pk_demo", "https://example.invalid", send = { _, _ -> error("offline") }).use { sdk ->
            sdk.appLaunch = AppLaunch(800.0, background = true)
            sdk.markAppReady()
            sdk.worker.submit { sdk.appLaunch = AppLaunch(800.0) }.get()
            sdk.markAppReady()
            assertEquals(0, sdk.worker.submit(Callable { sdk.queue.size }).get())
        }
    }
}
