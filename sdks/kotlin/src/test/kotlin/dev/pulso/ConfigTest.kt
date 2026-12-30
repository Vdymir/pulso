package dev.pulso

import java.io.File
import java.net.URL
import java.nio.file.Files
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import org.json.JSONObject

class ConfigTest {
    private fun client(
        dir: File,
        configKey: String? = "pck_demo",
        modules: Set<PulsoModule> = setOf(PulsoModule.CONFIG),
        fetch: (URL, Map<String, String>) -> PulsoConfigResponse,
    ) = Pulso("pk_config", "https://example.invalid", dir, modules = modules, configKey = configKey,
        configDefaults = mapOf("enabled" to false, "title" to "default", "count" to 2, "theme" to mapOf("dark" to false)),
        configRefreshIntervalMs = 0, configFetch = fetch, send = { _, _ -> "{}" })

    @Test fun optInAndTypedDeliveryUseHeaderAndConditionalEtag() {
        val dir = Files.createTempDirectory("pulso-config").toFile()
        val seen = mutableListOf<Map<String, String>>()
        var calls = 0
        client(dir, fetch = { url, headers ->
            assertEquals("https://example.invalid/v1/config", url.toString())
            seen += headers
            calls++
            if (calls == 1) PulsoConfigResponse(200, """{"version":1,"values":{"enabled":{"type":"boolean","value":true},"title":{"type":"string","value":"live"},"count":{"type":"number","value":4.5},"theme":{"type":"json","value":{"dark":true}}}}""", "v1")
            else PulsoConfigResponse(304, etag = "v1")
        }).use { sdk ->
            assertTrue(sdk.refreshConfig().get())
            assertTrue(sdk.getBoolean("enabled"))
            assertEquals("live", sdk.getString("title"))
            assertEquals(4.5, sdk.getNumber("count"))
            assertEquals(true, (sdk.getJson("theme") as JSONObject).getBoolean("dark"))
            assertEquals("pck_demo", seen.first()["x-pulso-config-key"])
            assertTrue(sdk.refreshConfig().get())
            assertEquals("v1", seen.last()["if-none-match"])
        }
    }

    @Test fun invalidOrUnselectedConfigDoesNotCallHost() {
        val dir = Files.createTempDirectory("pulso-config").toFile()
        var calls = 0
        client(dir, configKey = "pk_not_config", fetch = { _, _ -> calls++; PulsoConfigResponse(200) }).use {
            assertFalse(it.getBoolean("enabled"))
            assertFalse(it.refreshConfig().get())
        }
        client(dir, modules = emptySet(), fetch = { _, _ -> calls++; PulsoConfigResponse(200) }).use { }
        assertEquals(0, calls)
    }

    @Test fun followsAServerRestoredFromABackupToItsLowerVersion() {
        val dir = Files.createTempDirectory("pulso-config").toFile()
        val version = java.util.concurrent.atomic.AtomicInteger(9)
        client(dir, fetch = { _, _ ->
            val v = version.get()
            PulsoConfigResponse(200, """{"version":$v,"values":{"title":{"type":"string","value":"v$v"}}}""", "e$v")
        }).use { sdk ->
            assertTrue(sdk.refreshConfig().get())
            assertEquals("v9", sdk.getString("title"))
            version.set(5)
            assertTrue(sdk.refreshConfig().get())
            assertEquals("v5", sdk.getString("title"))
        }
    }

    @Test fun cacheIsScopedAndRestoredBeforeOfflineRefresh() {
        val dir = Files.createTempDirectory("pulso-config").toFile()
        client(dir, fetch = { _, _ -> PulsoConfigResponse(200, """{"version":2,"values":{"title":{"type":"string","value":"cached"}}}""", "etag-2") }).use {
            assertTrue(it.refreshConfig().get())
        }
        client(dir, fetch = { _, headers -> assertEquals("etag-2", headers["if-none-match"]); error("offline") }).use {
            assertEquals("cached", it.getString("title"))
        }
    }
}
