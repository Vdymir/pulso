import dev.pulso.shared.*
import kotlin.test.*
import kotlinx.serialization.json.*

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
    private var state: String? = null

    // Callbacks run inline, as if the test thread were both the main thread and the client's worker.
    private val worker: (() -> Unit) -> Unit = { it() }

    private fun client(version: String? = "1.0", build: String? = "1", excludeScreens: Set<String> = emptySet()) =
        Pulso(
            "https://example.invalid",
            "pk_auto",
            "android",
            state,
            { state = it },
            debug = true,
            excludeScreens = excludeScreens,
            appVersion = version,
            buildNumber = build,
        ) { _, body ->
            val count = Json.parseToJsonElement(body).jsonObject["events"]?.jsonArray?.size ?: 0
            """{"accepted":$count,"rejected":0}"""
        }

    private fun Pulso.names() =
        inspect().getValue("events").jsonArray.map {
            it.jsonObject.getValue("kind").jsonPrimitive.content + ":" + (it.jsonObject["name"]?.jsonPrimitive?.content ?: "")
        }

    private fun Pulso.event(index: Int) = inspect().getValue("events").jsonArray[index].jsonObject

    private fun enable(sdk: Pulso, screens: Boolean = true, lifecycle: Boolean = true): Pair<FakeCallbacks, () -> Unit> {
        val app = FakeApplication()
        val stop = sdk.enableAutocapture(app, FakeCallbacks::class.java, worker, screens, lifecycle)
        return app.registered.single() to stop
    }

    @Test
    fun opensBackgroundsAndSkipsRotationsAndRepeatedScreens() {
        val sdk = client(excludeScreens = setOf("LoginActivity"))
        sdk.setSuperProperties(buildJsonObject { put("plan", "pro") })
        val (callbacks, _) = enable(sdk)
        // Nothing before an activity starts: a process started without UI is not an app open.
        assertEquals(emptyList(), sdk.names())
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
            sdk.names(),
        )
        // Reserved events carry only their own props, never super properties.
        assertEquals(
            buildJsonObject {
                put("version", "1.0")
                put("build", "1")
            },
            sdk.event(1)["props"],
        )
        assertEquals(buildJsonObject { put("fromBackground", false) }, sdk.event(2)["props"])
        assertEquals("pro", sdk.event(3).getValue("props").jsonObject.getValue("plan").jsonPrimitive.content)
        assertEquals(buildJsonObject {}, sdk.event(5)["props"])
        assertEquals(sdk.event(2)["sessionId"], sdk.event(5)["sessionId"])
        assertEquals(buildJsonObject { put("fromBackground", true) }, sdk.event(8)["props"])
        assertNotEquals(sdk.event(2)["sessionId"], sdk.event(8)["sessionId"])
        sdk.close()

        // Same version and build: no install or update.
        val same = client()
        enable(same).first.onActivityStarted(home)
        assertEquals(listOf("session_start:", "track:app_opened"), same.names())
        same.close()

        val updated = client("2".repeat(150), "7")
        enable(updated, screens = false).first.apply {
            onActivityStarted(home)
            onActivityResumed(home)
        }
        assertEquals(listOf("session_start:", "track:app_updated", "track:app_opened"), updated.names())
        val props = updated.event(1).getValue("props").jsonObject
        assertEquals(100, props.getValue("version").jsonPrimitive.content.length)
        assertEquals("7", props.getValue("build").jsonPrimitive.content)
        assertEquals("1.0", props.getValue("previousVersion").jsonPrimitive.content)
        assertEquals("1", props.getValue("previousBuild").jsonPrimitive.content)
        updated.close()
    }

    @Test
    fun noInstallWhenPulsoStateExistedOrVersionIsUnknown() {
        val before = client()
        before.track("earlier")
        assertTrue(before.flush())
        before.close()
        val upgraded = client()
        enable(upgraded).first.onActivityStarted(HomeActivity())
        assertEquals(listOf("session_start:", "track:app_opened"), upgraded.names())
        upgraded.close()

        state = null
        val unknown = client(version = null)
        enable(unknown).first.onActivityStarted(HomeActivity())
        assertEquals(listOf("session_start:", "track:app_opened"), unknown.names())
        assertFalse(state!!.contains("appVersion"))
        unknown.close()
    }

    @Test
    fun nothingWithoutConsentAfterStopOrOutsideAndroid() {
        val sdk = client()
        sdk.configureConsent(analytics = false)
        val (callbacks, stop) = enable(sdk)
        callbacks.onActivityStarted(HomeActivity())
        callbacks.onActivityResumed(HomeActivity())
        callbacks.onActivityStopped(HomeActivity())
        assertEquals(0, sdk.pending)
        assertEquals(emptyList(), sdk.names())

        sdk.configureConsent(analytics = true)
        val app = FakeApplication()
        val stopScreens = sdk.enableAutocapture(app, FakeCallbacks::class.java, worker, screens = true, lifecycle = false)
        val screens = app.registered.single()
        screens.onActivityStarted(HomeActivity())
        screens.onActivityResumed(HomeActivity())
        stopScreens()
        assertEquals(emptyList(), app.registered)
        screens.onActivityResumed(DetailActivity())
        assertEquals(listOf("session_start:", "screen:HomeActivity"), sdk.names())
        stop()
        // Without Android's classes it does nothing.
        sdk.enableAutocapture(FakeApplication(), worker)()
        sdk.close()
        val closed = client()
        closed.close()
        val pending = closed.pending
        enable(closed).first.onActivityStarted(HomeActivity())
        assertEquals(pending, closed.pending)
        assertEquals(emptyList(), closed.names())
    }
}
