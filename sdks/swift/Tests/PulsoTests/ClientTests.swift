import XCTest

@testable import Pulso

final class ClientTests: XCTestCase {
  func testParity() async throws {
    let suite = UUID().uuidString
    defer { UserDefaults.standard.removePersistentDomain(forName: suite) }
    let endpoint = URL(string: "https://example.invalid")!
    let client = try Pulso(
      publicKey: "pk_demo", endpoint: endpoint, suite: suite, debug: true,
      deployment: PulsoDeployment(
        releaseId: " checkout-2.1.0 ", deploymentId: "deploy-7", environment: "preview"),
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
    await client.pretendLaunch(.process(beforeSDK: 1500))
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
  func testMetricKitFramesForSymbolication() throws {
    // Shape of MXCallStackTree.jsonRepresentation() for a crash: the root frame is where it crashed.
    let tree = Data(
      #"""
      {"callStackPerThread":true,"callStacks":[
        {"threadAttributed":false,"callStackRootFrames":[{"binaryUUID":"0B1B2C3D-4E5F-4061-8293-A4B5C6D7E8F9","offsetIntoBinaryTextSegment":10,"binaryName":"libsystem_kernel.dylib","address":1}]},
        {"threadAttributed":true,"callStackRootFrames":[{"binaryUUID":"7240c87c-8bc8-3118-b7ea-c4ede7c9382a","offsetIntoBinaryTextSegment":1204,"binaryName":"Checkout","address":4294968500,
          "subFrames":[{"binaryUUID":"7240C87C-8BC8-3118-B7EA-C4EDE7C9382A","offsetIntoBinaryTextSegment":1140,"binaryName":"Checkout","address":4294968436}]}]}
      ]}
      """#.utf8)
    XCTAssertEqual(
      NativeFormat.frames(callStackTree: tree),
      "  at Checkout + 0x4b4 {7240C87C-8BC8-3118-B7EA-C4EDE7C9382A}\n"
        + "  at Checkout + 0x474 {7240C87C-8BC8-3118-B7EA-C4EDE7C9382A}")
    XCTAssertNil(NativeFormat.frames(callStackTree: Data("{}".utf8)))
    XCTAssertEqual(
      NativeFormat.crashMessage(exceptionType: 1, signal: 11), "EXC_BAD_ACCESS (SIGSEGV)")
    XCTAssertEqual(
      NativeFormat.crashMessage(exceptionType: 10, signal: 6, reason: "boom"),
      "EXC_CRASH (SIGABRT): boom")
  }
  func testHangsAreNotFatalAndKeepTheirBuild() async throws {
    let suite = UUID().uuidString
    defer { UserDefaults.standard.removePersistentDomain(forName: suite) }
    let client = try Pulso(
      publicKey: "pk_hang", endpoint: URL(string: "https://example.invalid")!, suite: suite,
      debug: true)
    let count = await client.captureNativeCrashes([
      NativeCrash(
        type: "AppHang", ts: 100, stack: "  at Checkout + 0x4b4 {7240C87C-8BC8-3118-B7EA-C4EDE7C9382A}",
        version: "1.3.0", message: "App hang for 2500 ms", fatal: false, build: "41"),
      NativeCrash(
        type: "MetricKitCrash", ts: 100, message: "EXC_BAD_ACCESS (SIGSEGV)", build: "41"),
    ])
    XCTAssertEqual(count, 2)
    let errors = await client.recentErrors
    let hang = try XCTUnwrap(errors.first { $0["type"] as? String == "AppHang" })
    XCTAssertEqual(hang["fatal"] as? Bool, false)
    XCTAssertEqual(hang["message"] as? String, "App hang for 2500 ms")
    // Reported after the process ended, so detached from the current session even when not fatal.
    XCTAssertNil(hang["sessionId"])
    let ctx = try XCTUnwrap(hang["ctx"] as? Properties)
    XCTAssertEqual(ctx["buildNumber"] as? String, "41")
    XCTAssertEqual(ctx["appVersion"] as? String, "1.3.0")
    let crash = try XCTUnwrap(errors.first { $0["type"] as? String == "MetricKitCrash" })
    XCTAssertEqual(crash["message"] as? String, "EXC_BAD_ACCESS (SIGSEGV)")
    XCTAssertEqual(crash["fatal"] as? Bool, true)
    await client.close()
  }
  func testCampaign() async throws {
    let link = URL(
      string: "myapp://open?utm_source=%20newsletter%20&utm_medium=email&utm_term=a%3Db&token=secret")!
    XCTAssertEqual(PulsoCampaign(url: link)?.props, ["source": "newsletter", "medium": "email"])
    XCTAssertNil(PulsoCampaign(url: URL(string: "https://example.invalid/?utm_term=shoes")!))
    XCTAssertEqual(
      PulsoCampaign(source: "https://ads.example.invalid", medium: "cpc", content: "me@example.invalid").props,
      ["medium": "cpc"])
    XCTAssertEqual(PulsoCampaign(source: String(repeating: "x", count: 150)).props?["source"]?.count, 100)

    let suite = UUID().uuidString
    defer { UserDefaults.standard.removePersistentDomain(forName: suite) }
    let sent = Sent()
    let client = try Pulso(
      publicKey: "pk_demo", endpoint: URL(string: "https://example.invalid")!, suite: suite,
      transport: { request in
        let body = try JSONSerialization.jsonObject(with: request.httpBody!) as! Properties
        await sent.add(body["events"] as! [Properties])
        return Data(#"{"accepted":1,"rejected":0}"#.utf8)
      })
    await client.setSuperProperties(["plan": "pro"])
    await client.trackCampaign(PulsoCampaign(source: "ads", medium: "cpc", campaign: "spring"))
    await client.trackCampaign(PulsoCampaign(term: "only-term"))
    await client.flush()
    let opens = await sent.events.filter { $0["name"] as? String == "campaign_open" }
    XCTAssertEqual(opens.count, 1)
    XCTAssertEqual(
      opens.first?["props"] as? [String: String],
      ["source": "ads", "medium": "cpc", "campaign": "spring"])
    XCTAssertNotNil(opens.first?["sessionId"])
    await client.setConsent(false)
    await client.trackCampaign(PulsoCampaign(source: "ads"))
    let pending = await client.pending
    XCTAssertEqual(pending, 0)
    await client.close()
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

private actor Sent {
  var events: [Properties] = []
  func add(_ batch: [Properties]) { events += batch }
}
