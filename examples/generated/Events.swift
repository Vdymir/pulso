import Pulso

public extension Pulso {
  func track_purchase_completed(p_product: String, p_price: Double) { track("purchase_completed", ["product": p_product, "price": p_price]) }
  func track_trial_started(p_annual: Bool) { track("trial_started", ["annual": p_annual]) }
  func track_demo_tap() { track("demo_tap", [:]) }
}
