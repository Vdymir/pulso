import XCTest

@testable import Pulso

final class ClientTests: XCTestCase {
  func testParity() async throws {
    let suite = UUID().uuidString
    defer { UserDefaults.standard.removePersistentDomain(forName: suite) }
    let endpoint = URL(string: "https://example.invalid")!
    let client = try Pulso(
      publicKey: "pk_demo", endpoint: endpoint, suite: suite, debug: true,
      transport: {
        request in
        if request.url!.path == "/v1/flags" { return Data(#"{"flags":{"test":"A"}}"#.utf8) }
        if request.url!.path == "/v1/feedback" { throw URLError(.notConnectedToInternet) }
        let body = try JSONSerialization.jsonObject(with: request.httpBody!) as! Properties
        let events = body["events"] as! [Properties]
        XCTAssertEqual(events.count, 14)
        if let path = ProcessInfo.processInfo.environment["PULSO_CAPTURE"] {
          try request.httpBody!.write(to: URL(fileURLWithPath: path + ".parity"))
        }
        return try JSONSerialization.data(withJSONObject: ["accepted": events.count, "rejected": 0])
      })
    await client.identify("tester")
    await client.setSuperProperties(["plan": "pro"])
    await client.screen("Home?token=private", ["password": "hidden"])
    await client.addBreadcrumb("ui", "tap")
    await client.captureMessage("oops")
    await client.captureNativeCrash("Crash", ts: 1_700_000_000_000)
    await client.screenDuration("Home", 42)
    await client.markAppReady()
    await client.markAppReady()
    await client.setTracePropagationTargets(["https://api.example.invalid"])
    let load = await client.startScreenLoad("Home")
    let request = await client.startRequest(
      "get", url: URL(string: "https://api.example.invalid/items/42?token=private")!, parent: load)
    XCTAssertEqual(request.headers, ["traceparent": "00-\(load.traceId)-\(request.span.spanId)-01"])
    let other = await client.startRequest("GET", url: URL(string: "https://other.invalid/x")!)
    XCTAssertEqual(other.headers, [:])
    await request.end(status: 200)
    await load.end()
    try await client.refreshFlags()
    await client.simulateFlag("test", value: "B")
    let simulated = await client.experiment("test")
    XCTAssertNil(simulated)
    await client.simulateFlag("test")
    let real = await client.experiment("test")
    XCTAssertEqual(real, "A")
    _ = await client.experiment("test")
    await client.updateSubscription("rc", active: ["pro"])
    await client.updateSubscription("rc", active: ["pro"])
    let result = await client.commerce("purchase", product: "pro") { 42 }
    XCTAssertEqual(result, 42)
    await client.flush()
    try await client.reportBug("offline")
    let count = await client.pendingFeedback
    XCTAssertEqual(count, 1)
    await client.close()
    let restored = try Pulso(
      publicKey: "pk_demo", endpoint: endpoint, suite: suite, debug: true,
      transport: {
        req in
        let item = try JSONSerialization.jsonObject(with: req.httpBody!) as! Properties
        XCTAssertEqual(item["kind"] as? String, "bug")
        return req.httpBody!
      })
    await restored.flush()
    let remaining = await restored.pendingFeedback
    XCTAssertEqual(remaining, 0)
    await restored.setConsent(false)
    await restored.close()
    let disabled = try Pulso(publicKey: "pk_demo", endpoint: endpoint, suite: suite, debug: true)
    await disabled.identify("hidden")
    await disabled.track("hidden")
    let pending = await disabled.pending
    XCTAssertEqual(pending, 0)
    await disabled.configureConsent(crashes: true)
    await disabled.captureMessage("detached")
    let errors = await disabled.recentErrors
    XCTAssertEqual(errors.count, 1)
    XCTAssertNil(errors.first?["sessionId"])
    await disabled.close()
  }
  func testDelivery() async throws {
    let suite = UUID().uuidString
    defer { UserDefaults.standard.removePersistentDomain(forName: suite) }
    let client = try Pulso(
      publicKey: "pk_test", endpoint: URL(string: "https://example.invalid")!, suite: suite,
      debug: true,
      transport: { request in
        XCTAssertEqual(request.url?.path, "/v1/ingest")
        if let path = ProcessInfo.processInfo.environment["PULSO_CAPTURE"] {
          try request.httpBody!.write(to: URL(fileURLWithPath: path))
        }
        return Data(#"{"accepted":2,"rejected":0}"#.utf8)
      })
    await client.track("purchase_completed", ["product": "premium", "price": 9.99])
    await client.flush()
    let pending = await client.pending
    XCTAssertEqual(pending, 0)
    await client.setConsent(false)
    await client.track("hidden")
    let after = await client.pending
    XCTAssertEqual(after, 0)
  }
  func testNativeCrashCursor() async throws {
    let suite = UUID().uuidString
    defer { UserDefaults.standard.removePersistentDomain(forName: suite) }
    let endpoint = URL(string: "https://example.invalid")!
    let client = try Pulso(publicKey: "pk_native", endpoint: endpoint, suite: suite, debug: true)
    let first = await client.captureNativeCrashes([
      NativeCrash(type: "MetricKitCrash", ts: 100, stack: "{}", version: "1.0"),
      NativeCrash(type: "MetricKitCrash", ts: 100),
    ])
    XCTAssertEqual(first, 2)
    await client.close()
    let restarted = try Pulso(publicKey: "pk_native", endpoint: endpoint, suite: suite, debug: true)
    let second = await restarted.captureNativeCrashes([
      NativeCrash(type: "MetricKitCrash", ts: 100), NativeCrash(type: "MetricKitCrash", ts: 200),
    ])
    XCTAssertEqual(second, 1)
    let errors = await restarted.recentErrors
    XCTAssertEqual(errors.first?["ts"] as? Int64, 200)
    XCTAssertNil(errors.first?["sessionId"])
    await restarted.configureConsent(crashes: false)
    let blocked = await restarted.captureNativeCrashes([NativeCrash(type: "MetricKitCrash", ts: 300)])
    XCTAssertEqual(blocked, 0)
    _ = await restarted.collectNativeCrashes()
    await restarted.close()
  }
  func testTracing() async throws {
    let suite = UUID().uuidString
    defer { UserDefaults.standard.removePersistentDomain(forName: suite) }
    let client = try Pulso(
      publicKey: "pk_trace", endpoint: URL(string: "https://example.invalid")!, suite: suite,
      debug: true)
    await client.setTracePropagationTargets(["https://api.example.invalid:443"])
    let root = client.beginSpan("checkout", attrs: ["step": "pay"])
    XCTAssertNotNil(root.traceparent.range(of: #"^00-[0-9a-f]{32}-[0-9a-f]{16}-01$"#, options: .regularExpression))
    let child = root.child("db.query")
    await child.end(status: "error")
    await child.end()
    await root.end()
    var request = URLRequest(url: URL(string: "https://api.example.invalid/users/123")!)
    request.setValue("Bearer app", forHTTPHeaderField: "Authorization")
    let traced = await client.startRequest("POST", url: request.url!, parent: root)
    traced.apply(to: &request)
    XCTAssertEqual(request.value(forHTTPHeaderField: "traceparent"), traced.span.traceparent)
    XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer app")
    await traced.end(status: 0)
    let events = await client.inspect()["events"] as! [Properties]
    let spans = events.filter { $0["kind"] as? String == "perf" }
    XCTAssertEqual(spans.map { $0["name"] as? String }, ["db.query", "checkout", "http.request"])
    XCTAssertEqual(spans[0]["parentSpanId"] as? String, root.spanId)
    XCTAssertEqual(spans[0]["status"] as? String, "error")
    XCTAssertNil(spans[1]["parentSpanId"])
    XCTAssertEqual(spans[2]["status"] as? String, "error")
    XCTAssertEqual((spans[2]["attrs"] as? Properties)?["path"] as? String, "/users/:id")

    await client.configureConsent(performance: false)
    let blocked = await client.startRequest("GET", url: URL(string: "https://api.example.invalid/x")!)
    XCTAssertEqual(blocked.headers, [:])
    await blocked.end(status: 200)
    await client.configureConsent(performance: true)
    let late = client.beginSpan("late")
    await client.close()
    await late.end()
    let closed = await client.startRequest("GET", url: URL(string: "https://api.example.invalid/x")!)
    XCTAssertEqual(closed.headers, [:])
    // Consent changes clear the inspector, so anything here was recorded without consent or after close.
    let after = await client.inspect()["events"] as! [Properties]
    XCTAssertEqual(after.filter { $0["kind"] as? String == "perf" }.count, 0)
  }
}
