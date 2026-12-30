import dev.pulso.shared.*
import kotlin.test.*
import kotlinx.serialization.json.*

class ConfigTest {
    @Test fun configIsOptInAndUsesScopedHeaderAndTypedSnapshot() {
        var calls = 0
        var saved: String? = null
        val sdk = Pulso("https://example.invalid", "pk_config", "ios", null, { saved = it },
            modules = setOf(PulsoModule.CONFIG), configKey = "pck_demo",
            configDefaults = buildJsonObject { put("enabled", false); put("title", "default") }, configRefreshIntervalMs = 0,
            configFetch = { url, headers ->
                calls++
                assertEquals("https://example.invalid/v1/config", url)
                assertEquals("pck_demo", headers["x-pulso-config-key"])
                PulsoConfigResponse(200, """{"version":1,"values":{"enabled":{"type":"boolean","value":true},"title":{"type":"string","value":"live"}}}""", "e1")
            }, post = { _, _ -> "{}" })
        assertEquals(0, calls) // creating the client never waits for the network
        assertFalse(sdk.getBoolean("enabled"))
        assertTrue(sdk.refreshConfig())
        assertEquals(1, calls)
        assertTrue(sdk.getBoolean("enabled"))
        assertEquals("live", sdk.getString("title"))
        assertNotNull(saved)
        val offline = Pulso("https://example.invalid", "pk_config", "ios", saved, {}, modules = setOf(PulsoModule.CONFIG),
            configKey = "pck_demo", configDefaults = buildJsonObject { put("title", "default") }, configRefreshIntervalMs = 0,
            configFetch = { _, _ -> error("offline") }, post = { _, _ -> "{}" })
        assertEquals("live", offline.getString("title"))
        assertFalse(offline.refreshConfig()) // host exceptions are contained; cache remains available
    }

    @Test fun flushRefreshesOncePerIntervalAndFollowsARestoredServer() {
        var version = 9
        var calls = 0
        val sdk = Pulso("https://example.invalid", "pk_config", "ios", null, {}, modules = setOf(PulsoModule.CONFIG),
            configKey = "pck_demo",
            configFetch = { _, _ ->
                calls++
                PulsoConfigResponse(200, """{"version":$version,"values":{"title":{"type":"string","value":"v$version"}}}""", "e$version")
            }, post = { _, _ -> "{}" })
        sdk.flush()
        sdk.flush()
        assertEquals(1, calls)
        assertEquals("v9", sdk.getString("title"))
        version = 5 // the server went back to a backup
        assertTrue(sdk.refreshConfig())
        assertEquals("v5", sdk.getString("title"))
    }

    @Test fun missingKeyOrModuleNeverCallsHost() {
        var calls = 0
        Pulso("https://example.invalid", "pk_config", "ios", null, {}, configKey = "pk_wrong",
            configFetch = { _, _ -> calls++; PulsoConfigResponse(200) }, post = { _, _ -> "{}" }).refreshConfig()
        Pulso("https://example.invalid", "pk_config", "ios", null, {}, modules = emptySet(), configKey = "pck_demo",
            configFetch = { _, _ -> calls++; PulsoConfigResponse(200) }, post = { _, _ -> "{}" }).refreshConfig()
        assertEquals(0, calls)
    }
}
