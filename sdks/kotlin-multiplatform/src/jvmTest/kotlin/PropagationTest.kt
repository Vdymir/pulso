import dev.pulso.shared.*
import java.io.File
import kotlin.test.*
import kotlinx.serialization.json.*

/** Which requests get a `traceparent`: the cases that every SDK runs. */
class PropagationTest {
    private val api = "https://api.example.invalid"
    private val cases = Json.parseToJsonElement(File("../../protocol/fixtures/trace-propagation.json").readText()).jsonObject

    private fun cases(name: String) = cases.getValue(name).jsonArray.map { it.jsonObject }

    private fun JsonObject.text(name: String) = getValue(name).jsonPrimitive.content

    private fun JsonObject.flag(name: String) = getValue(name).jsonPrimitive.boolean

    private fun JsonObject.texts(name: String) = this[name]?.jsonArray?.map { it.jsonPrimitive.content }.orEmpty()

    private fun client() = Pulso("https://example.invalid", "pk_trace", "android", debug = true) { _, _ -> error("offline") }

    @Test
    fun sharedRequests() {
        for (case in cases("requests")) {
            val sdk = client()
            sdk.setTracePropagationTargets(case.texts("targets"))
            val expected = case.flag("send") != ("kotlin-multiplatform" in case.texts("except"))
            val headers = sdk.startRequest("GET", case.text("url")).headers
            assertEquals(if (expected) setOf("traceparent") else emptySet(), headers.keys, case.text("id"))
            sdk.close()
        }
    }

    @Test
    fun sharedStates() {
        for (case in cases("states")) {
            val sdk = client()
            sdk.setTracePropagationTargets(listOf(api))
            sdk.configureConsent(case.flag("analytics"), null, case.flag("performance"))
            if (case.flag("closed")) sdk.close()
            assertEquals(case.flag("send"), sdk.startRequest("GET", api).headers.isNotEmpty(), case.text("id"))
            sdk.close()
        }
    }
}
