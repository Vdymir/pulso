import XCTest

@testable import Pulso

/// Counts deliveries and, like `URLSession`, fails when the task that sends is cancelled.
private actor CancellableServer {
  var delivered = 0
  var cancelled = 0
  func handle(_ request: URLRequest) async throws -> Data {
    do {
      try await Task.sleep(nanoseconds: 10_000_000)
    } catch {
      cancelled += 1
      throw URLError(.cancelled)
    }
    let body = try JSONSerialization.jsonObject(with: request.httpBody!) as! Properties
    let events = (body["events"] as? [Properties])?.count ?? 0
    delivered += events
    return try JSONSerialization.data(withJSONObject: ["accepted": events, "rejected": 0])
  }
}

final class AutomaticFlushTests: XCTestCase {
  func testTheTimerDeliversWithoutAnExplicitFlush() async throws {
    let suite = UUID().uuidString
    defer { UserDefaults.standard.removePersistentDomain(forName: suite) }
    let server = CancellableServer()
    let sdk = try Pulso(
      publicKey: "pk_automatic", endpoint: URL(string: "https://example.invalid")!, suite: suite,
      transport: { try await server.handle($0) })
    // The timer waits 5 seconds after the first event, which is only a wait here.
    await sdk.setFlushDelay(0.2)
    await sdk.track("event")
    let early = await server.delivered
    XCTAssertEqual(early, 0, "the event waits for the timer")
    for _ in 0..<1000 {
      if await sdk.pending == 0 { break }
      if await server.cancelled > 0 { break }
      try await Task.sleep(nanoseconds: 10_000_000)
    }
    let cancelled = await server.cancelled
    XCTAssertEqual(cancelled, 0, "the timer cancelled its own request")
    let delivered = await server.delivered
    XCTAssertGreaterThan(delivered, 0)
    let pending = await sdk.pending
    XCTAssertEqual(pending, 0)
    await sdk.close()
  }
}
