import Foundation

// Subscription status and purchase flows.
extension Pulso {
  public func linkRevenueCat(_ id: String) {
    record("alias", ["provider": "revenuecat", "externalId": id])
  }
  public func updateSubscription(_ id: String, active: [String], entitlement: String? = nil) {
    guard enabled else { return }
    if customer != id {
      linkRevenueCat(id)
      customer = id
      subscription = nil
    }
    let keys = Set(active).sorted()
    let premium = entitlement.map { active.contains($0) } ?? !active.isEmpty
    setSuperProperties(["premium": premium])
    let signature = [String(premium)] + keys
    if subscription != signature {
      track(
        subscription == nil ? "subscription_status" : "subscription_changed", ["entitlements": keys]
      )
    }
    subscription = signature
  }
  public func commerce<T>(
    _ kind: String, product: String? = nil,
    cancelled: (Error) -> Bool = { $0 is CancellationError }, action: () async throws -> T
  ) async rethrows -> T {
    var props: Properties = [:]
    props["product"] = product
    track(kind == "paywall" ? "paywall_viewed" : kind + "_started", props)
    defer { if kind == "paywall" { track("paywall_closed") } }
    do {
      let result = try await action()
      if kind != "paywall" { track(kind + "_completed", props) }
      return result
    } catch {
      track(kind + (cancelled(error) ? "_cancelled" : "_failed"), props)
      throw error
    }
  }
}
