package dev.pulso.shared

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

/** What the parity scenario of every SDK declares. The spaces must not reach the server. */
internal val PARITY_DEPLOYMENT = PulsoDeployment(" checkout-2.1.0 ", "deploy-7", "preview")

class DeploymentTest {
    @Test
    fun dropsWhatCannotIdentifyADeployment() {
        assertNull(PulsoDeployment().releaseId)
        for (value in listOf("", "  ", "[redacted]", "a\nb", "x".repeat(81))) assertNull(PulsoDeployment(value).releaseId)
        assertEquals("x".repeat(80), PulsoDeployment("x".repeat(80)).releaseId)
        assertEquals("Producción EU", PulsoDeployment(environment = " Producción EU ").environment)
    }
}
