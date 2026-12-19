package dev.pulso.events

import dev.pulso.shared.Pulso
import kotlinx.serialization.json.*

fun Pulso.track_purchase_completed(p_product: String, p_price: Double) = track("purchase_completed", buildJsonObject {
    put("product", p_product)
    put("price", p_price)
})
fun Pulso.track_trial_started(p_annual: Boolean) = track("trial_started", buildJsonObject {
    put("annual", p_annual)
})
fun Pulso.track_demo_tap() = track("demo_tap", buildJsonObject {

})
