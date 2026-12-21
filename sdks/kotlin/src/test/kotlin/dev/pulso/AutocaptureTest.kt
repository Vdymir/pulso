package dev.pulso

import java.io.File
import java.nio.file.Files
import kotlin.test.*
import org.json.JSONObject

/** Stands in for android.app.Application.ActivityLifecycleCallbacks on the JVM. */
interface FakeCallbacks {
    fun onActivityStarted(activity: Any)

    fun onActivityResumed(activity: Any)

    fun onActivityStopped(activity: Any)
}

class FakeApplication {
    val registered = mutableListOf<FakeCallbacks>()

    fun registerActivityLifecycleCallbacks(callbacks: FakeCallbacks) {
        registered.add(callbacks)
    }

    fun unregisterActivityLifecycleCallbacks(callbacks: FakeCallbacks) {
        registered.remove(callbacks)
    }
}

class HomeActivity {
    fun isChangingConfigurations() = false
}

class DetailActivity {
    var changing = false

    fun isChangingConfigurations() = changing
}

class AutocaptureTest {
    private fun client(dir: File?, version: String? = "1.0", build: String? = "1") =
        Pulso(
            "pk_auto",
            "https://example.invalid",
            dir,
            version = version,
            buildNumber = build,
            debug = true,
        ) { _, body ->
            val count = JSONObject(body).optJSONArray("events")?.length() ?: 0
            """{"accepted":$count,"rejected":0}"""
        }

    private fun recorded(sdk: Pulso): List<JSONObject> {
        val events = sdk.inspect().get().getJSONArray("events")
        return (0 until events.length()).map { events.getJSONObject(it) }
    }

    private fun names(events: List<JSONObject>) = events.map { it.getString("kind") + ":" + it.optString("name") }

    private fun enable(sdk: Pulso, screens: Boolean = true, lifecycle: Boolean = true): Pair<FakeCallbacks, () -> Unit> {
        val app = FakeApplication()
        val stop = sdk.enableAutocapture(app, FakeCallbacks::class.java, screens, lifecycle)
        return app.registered.single() to stop
    }

    @Test
    fun opensBackgroundsAndSkipsRotationsAndRepeatedScreens() {
        val dir = Files.createTempDirectory("pulso").toFile()
        val sdk = client(dir)
        sdk.setSuperProperties(mapOf("plan" to "pro"))
        val (callbacks, _) = enable(sdk)
        // Nothing before an activity starts: a process started without UI is not an app open.
        assertEquals(emptyList(), recorded(sdk))
        val home = HomeActivity()
        val detail = DetailActivity()
        callbacks.onActivityStarted(home)
        callbacks.onActivityResumed(home)
        callbacks.onActivityStarted(detail)
        callbacks.onActivityResumed(detail)
        callbacks.onActivityStopped(home)
        detail.changing = true
        callbacks.onActivityStopped(detail)
        callbacks.onActivityStarted(detail)
        callbacks.onActivityResumed(detail)
        detail.changing = false
        callbacks.onActivityStopped(detail)
        callbacks.onActivityStarted(detail)
        callbacks.onActivityResumed(detail)
        val events = recorded(sdk)
        assertEquals(
            listOf(
                "session_start:",
                "track:app_installed",
                "track:app_opened",
                "screen:HomeActivity",
                "screen:DetailActivity",
                "track:app_backgrounded",
                "session_end:",
                "session_start:",
                "track:app_opened",
            ),
            names(events),
        )
        // Reserved events carry only their own props, never super properties.
        val installed = events[1].getJSONObject("props")
        assertEquals(setOf("version", "build"), installed.keySet())
        assertEquals("1.0", installed.getString("version"))
        assertEquals("1", installed.getString("build"))
        assertEquals(false, events[2].getJSONObject("props").getBoolean("fromBackground"))
        assertEquals(1, events[2].getJSONObject("props").length())
        assertEquals("pro", events[3].getJSONObject("props").getString("plan"))
        assertEquals(0, events[5].getJSONObject("props").length())
        assertEquals(events[2].getString("sessionId"), events[5].getString("sessionId"))
        assertEquals(true, events[8].getJSONObject("props").getBoolean("fromBackground"))
        assertNotEquals(events[2].getString("sessionId"), events[8].getString("sessionId"))
        sdk.close()

        // Same version and build: no install or update.
        val same = client(dir)
        enable(same).first.onActivityStarted(home)
        assertEquals(listOf("session_start:", "track:app_opened"), names(recorded(same)))
        same.close()

        val updated = client(dir, "2".repeat(150), "7")
        enable(updated, screens = false).first.apply {
            onActivityStarted(home)
            onActivityResumed(home)
        }
        val update = recorded(updated)
        assertEquals(listOf("session_start:", "track:app_updated", "track:app_opened"), names(update))
        val props = update[1].getJSONObject("props")
        assertEquals(100, props.getString("version").length)
        assertEquals("7", props.getString("build"))
        assertEquals("1.0", props.getString("previousVersion"))
        assertEquals("1", props.getString("previousBuild"))
        updated.close()
        dir.deleteRecursively()
    }

    @Test
    fun noInstallWhenPulsoStateExistedOrVersionIsUnknown() {
        val dir = Files.createTempDirectory("pulso").toFile()
        val before = client(dir)
        before.track("earlier")
        assertTrue(before.flush().get())
        before.close()
        val upgraded = client(dir)
        enable(upgraded).first.onActivityStarted(HomeActivity())
        assertEquals(listOf("session_start:", "track:app_opened"), names(recorded(upgraded)))
        upgraded.close()

        val fresh = Files.createTempDirectory("pulso").toFile()
        val unknown = client(fresh, version = null)
        enable(unknown).first.onActivityStarted(HomeActivity())
        assertEquals(listOf("session_start:", "track:app_opened"), names(recorded(unknown)))
        unknown.close()
        // Without a directory nothing persists, so detection is skipped too.
        val memory = client(null)
        enable(memory).first.onActivityStarted(HomeActivity())
        assertEquals(listOf("session_start:", "track:app_opened"), names(recorded(memory)))
        memory.close()
        dir.deleteRecursively()
        fresh.deleteRecursively()
    }

    @Test
    fun nothingWithoutConsentAfterStopOrOutsideAndroid() {
        val dir = Files.createTempDirectory("pulso").toFile()
        val sdk = client(dir)
        sdk.configureConsent(analytics = false)
        val (callbacks, stop) = enable(sdk)
        callbacks.onActivityStarted(HomeActivity())
        callbacks.onActivityResumed(HomeActivity())
        callbacks.onActivityStopped(HomeActivity())
        assertEquals(0, sdk.inspect().get().getInt("pending"))
        assertEquals(emptyList(), recorded(sdk))

        sdk.configureConsent(analytics = true)
        val app = FakeApplication()
        val stopScreens = sdk.enableAutocapture(app, FakeCallbacks::class.java, screens = true, lifecycle = false)
        val screens = app.registered.single()
        screens.onActivityStarted(HomeActivity())
        screens.onActivityResumed(HomeActivity())
        stopScreens()
        assertEquals(emptyList(), app.registered)
        screens.onActivityResumed(DetailActivity())
        assertEquals(listOf("session_start:", "screen:HomeActivity"), names(recorded(sdk)))
        stop()
        // Without Android's classes it does nothing.
        sdk.enableAutocapture(FakeApplication())()
        sdk.close()
        callbacks.onActivityStarted(HomeActivity())
        dir.deleteRecursively()
    }
}
