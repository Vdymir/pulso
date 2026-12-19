package dev.pulso
import java.io.File
import kotlin.test.*
import java.nio.file.Files
import org.json.JSONObject

class PulsoTest {
    @Test fun restoresAfterFailure(){
        val dir=Files.createTempDirectory("pulso").toFile()
        val first=Pulso("pk_test","https://example.invalid",dir){_,_->error("offline")}
        first.track("purchase_completed",mapOf("product" to "premium","price" to 9.99))
        assertFalse(first.flush().get())
        first.close()
        val next=Pulso("pk_test","https://example.invalid",dir){url,body->
            check(url.path=="/v1/ingest")
            check(JSONObject(body).getJSONArray("events").length()==2)
            System.getenv("PULSO_CAPTURE")?.let {File(it).writeText(body)}
            """{"accepted":2,"rejected":0}"""
        }
        assertTrue(next.flush().get())
        next.close()
        dir.deleteRecursively()
    }
}
