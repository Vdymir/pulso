import XCTest

@testable import Pulso

final class ModulesTests: XCTestCase {
  private let suite = UUID().uuidString
  override func tearDown() { UserDefaults.standard.removePersistentDomain(forName: suite) }

  private func client(_ modules: Set<PulsoModule>, _ sent: Requests) throws -> Pulso {
    try Pulso(
      publicKey: "pk_modules", endpoint: URL(string: "https://example.invalid")!, suite: suite,
      modules: modules,
      transport: { request in
        let body = try JSONSerialization.jsonObject(with: request.httpBody!) as! Properties
        await sent.add(request.url!.lastPathComponent, body)
        switch request.url!.lastPathComponent {
        case "flags": return Data(#"{"flags":{"paywall":"B"}}"#.utf8)
        case "feedback": return try JSONSerialization.data(withJSONObject: ["id": body["id"]!])
        default:
          let count = (body["events"] as! [Properties]).count
          return try JSONSerialization.data(withJSONObject: ["accepted": count, "rejected": 0])
        }
      })
  }
  private func useEverything(_ client: Pulso) async {
    await client.identify("u1")
    await client.track("checkout")
    await client.screen("Home")
    await client.metric("load", 12)
    await client.addBreadcrumb("ui", "tap")
    await client.captureMessage("oops")
    try? await client.refreshFlags()
    try? await client.reportBug("broken")
    _ = await client.surveys()
    await client.background()
  }

  func testOnlyErrorsSendsWhoHadThemAndNothingElse() async throws {
    let sent = Requests()
    let client = try client([.errors], sent)
    await useEverything(client)
    let events = await sent.events
    XCTAssertEqual(events.map { $0["kind"] as? String }, ["error"])
    XCTAssertEqual(events[0]["userId"] as? String, "u1")
    XCTAssertNotNil(events[0]["anonymousId"])
    XCTAssertEqual((events[0]["breadcrumbs"] as? [Properties])?.count, 1)
    XCTAssertNil(events[0]["sessionId"])
    let routes = await sent.routes
    XCTAssertEqual(routes, ["ingest"])
    let consent = await client.consent
    XCTAssertEqual(consent, ["analytics": false, "crashes": true, "performance": false])
    await client.close()
  }

  func testSessionsAreOptIn() async throws {
    let sent = Requests()
    let client = try client([.errors, .sessions], sent)
    await useEverything(client)
    let events = await sent.events
    XCTAssertEqual(
      events.map { $0["kind"] as? String }, ["session_start", "identify", "error", "session_end"])
    XCTAssertNotNil(events[2]["sessionId"])
    await client.close()
  }

  func testFlagsAndFeedbackDoNotNeedAnalytics() async throws {
    let sent = Requests()
    let client = try client([.flags, .feedback], sent)
    await client.configureConsent(analytics: false)
    await useEverything(client)
    let variant = await client.flag("paywall", fallback: "A")
    XCTAssertEqual(variant, "B")
    let routes = await sent.routes
    XCTAssertEqual(routes, ["flags", "feedback"])
    let feedback = await sent.bodies[1]
    XCTAssertEqual(feedback["userId"] as? String, "u1")
    XCTAssertNil(feedback["sessionId"])
    await client.close()
  }

  func testAModuleAddedLaterFindsWhatThePersonGranted() async throws {
    let errors = try client([.errors], Requests())
    await errors.configureConsent(crashes: true)
    await errors.close()
    let all = try client(Set(PulsoModule.allCases), Requests())
    let consent = await all.consent
    XCTAssertEqual(consent, ["analytics": true, "crashes": true, "performance": true])
    await all.close()
  }
}

private actor Requests {
  var routes: [String] = [], bodies: [Properties] = []
  var events: [Properties] { bodies.flatMap { $0["events"] as? [Properties] ?? [] } }
  func add(_ route: String, _ body: Properties) {
    routes.append(route)
    bodies.append(body)
  }
}
