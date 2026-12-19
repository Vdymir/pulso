package dev.pulso.events

import dev.pulso.Pulso

fun Pulso.track_purchase_completed(p_product: String, p_price: Double) = track("purchase_completed", mapOf("product" to p_product, "price" to p_price))
fun Pulso.track_trial_started(p_annual: Boolean) = track("trial_started", mapOf("annual" to p_annual))
fun Pulso.track_demo_tap() = track("demo_tap", mapOf())
