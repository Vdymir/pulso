import dev.pulso.shared.Pulso
import kotlinx.serialization.json.*
import kotlin.test.*
import java.io.File

class DeliveryTest {
    @Test fun restoreAndRetry() {
        var state: String? = null
        fun client(send: (String,String) -> String) =
            Pulso("https://example.invalid", "pk_demo", "android", state, { state = it }, send)
        val offline = client { _,_ -> error("offline") }
        offline.identify("test")
        offline.track("purchase_completed", buildJsonObject {
            put("product", "premium")
            put("price", 9.99)
        })
        assertFalse(offline.flush())
        val online = client { url, body ->
            assertEquals("https://example.invalid/v1/ingest?key=pk_demo", url)
            System.getenv("PULSO_CAPTURE")?.let { File(it).writeText(body) }
            """{"accepted":1,"rejected":0}"""
        }
        assertEquals(1, online.pending)
        assertTrue(online.flush())
        assertEquals(0, online.pending)
        online.screen("Home")
        online.setConsent(false)
        val disabled = client { _,_ -> error("unexpected call") }
        disabled.track("ignored")
        assertEquals(0, disabled.pending)
        assertFalse(state!!.contains("test"))
    }
}
