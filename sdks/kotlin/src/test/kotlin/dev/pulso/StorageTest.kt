package dev.pulso

import java.io.File
import java.nio.file.Files
import java.util.concurrent.Callable
import kotlin.test.*
import org.json.JSONArray
import org.json.JSONObject

/** What is on disk always matches the queue, although each event is encoded only once. */
class StorageTest {
    private val dir = Files.createTempDirectory("pulso").toFile()
    private val file = File(dir, "pulso-pk_storage.json")
    @Volatile private var online = false

    private fun client() =
        Pulso("pk_storage", "https://example.invalid", dir, "android", "1") { _, text ->
            // Fail after the first batch, so that part of the queue stays.
            check(online && JSONObject(text).getJSONArray("events").length() == 50)
            """{"accepted":50,"rejected":0}"""
        }

    private fun saved() = JSONObject(file.readText())

    private fun assertSaved(sdk: Pulso, count: Int) {
        val queue = sdk.worker.submit(Callable { JSONArray(sdk.queue.map { JSONObject(it.toString()) }) }).get()
        assertEquals(count, queue.length())
        assertTrue(queue.similar(saved().getJSONArray("events")))
    }

    @Test
    fun savedQueueMatchesTheQueueAfterEveryChange() {
        client().use { sdk ->
            repeat(40) { sdk.track("view", mapOf("position" to it, "label" to "ñ \"🎉\" \\ /", "email" to "a@b.co")) }
            sdk.captureMessage("write to a@b.co")
            assertSaved(sdk, 42)
            assertFalse("a@b.co" in file.readText())
        }
        client().use { sdk ->
            assertSaved(sdk, 42)
            // The 50th event starts a drain, which fails: nothing leaves the queue.
            repeat(20) { sdk.track("after restart") }
            assertSaved(sdk, 63)
            online = true
            assertFalse(sdk.flush().get())
            assertSaved(sdk, 13)
            sdk.configureConsent(analytics = false)
            assertSaved(sdk, 0)
            assertFalse(saved().getBoolean("enabled"))
        }
    }

    @Test
    fun dropsTheOldestEventsFromDisk() {
        client().use { sdk ->
            repeat(510) { sdk.track("view", mapOf("position" to it)) }
            assertSaved(sdk, 500)
            val first = saved().getJSONArray("events").getJSONObject(0)
            assertEquals(10, first.getJSONObject("props").getInt("position"))
        }
    }
}
