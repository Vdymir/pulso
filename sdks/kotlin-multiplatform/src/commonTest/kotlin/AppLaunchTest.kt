package dev.pulso.shared

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class AppLaunchTest {
    @Test
    fun countsFromTheProcessAndSaysWhatCameBeforeTheClient() {
        val (value, attrs) = AppLaunch(800.0).start(200.0)!!
        assertEquals(1000.0, value)
        assertEquals("""{"type":"cold","source":"process","beforeSdkMs":800.0}""", attrs.toString())
    }

    @Test
    fun countsFromTheClientWhenTheProcessStartIsUnknown() {
        val (value, attrs) = AppLaunch(null).start(200.0)!!
        assertEquals(200.0, value)
        assertEquals("""{"type":"cold","source":"sdk_init"}""", attrs.toString())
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
        val sdk = Pulso("https://example.invalid", "pk_demo", "ios") { _, _ -> error("offline") }
        sdk.appLaunch = AppLaunch(800.0, background = true)
        sdk.markAppReady()
        sdk.appLaunch = AppLaunch(800.0)
        sdk.markAppReady()
        assertEquals(0, sdk.pending)
    }
}
