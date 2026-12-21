import XCTest

@testable import Pulso

private let endpoint = URL(string: "https://example.invalid")!
private let queued = ["/v1/ingest", "/v1/feedback", "/v1/surveys/responses"]

/// Fake server that throttles the queued uploads while `status` is not 200.
private actor ThrottlingServer {
  var status: Int
  var retryAfter: (any Sendable)?
  var paths: [String] = []
  var ids: [String: [[String]]] = [:]
  var cancelled = false
  init(_ retryAfter: (any Sendable)?, status: Int = 429) {
    self.retryAfter = retryAfter
    self.status = status
  }
  func recover() { status = 200 }
  var queuedCount: Int { paths.filter { queued.contains($0) }.count }
  func count(_ path: String) -> Int { paths.filter { $0 == path }.count }
  func handle(_ request: URLRequest) throws -> Data {
    let path = request.url!.path
    let body = try JSONSerialization.jsonObject(with: request.httpBody!) as! Properties
    paths.append(path)
    if Task.isCancelled { cancelled = true }
    if path == "/v1/flags" { return Data(#"{"flags":{}}"#.utf8) }
    if path == "/v1/surveys" { return Data(#"{"surveys":[]}"#.utf8) }
    let events = body["events"] as? [Properties]
    ids[path, default: []].append(
      (events ?? [body]).compactMap { $0["id"] as? String })
    guard status == 200 else {
      var info: [String: Any] = ["status": status]
      info["retryAfter"] = retryAfter
      throw URLError(.badServerResponse, userInfo: info)
    }
    if let events {
      return try JSONSerialization.data(withJSONObject: ["accepted": events.count, "rejected": 0])
    }
    if path == "/v1/surveys/responses" { return Data(#"{"accepted":true}"#.utf8) }
    return try JSONSerialization.data(withJSONObject: ["id": body["id"]!])
  }
}

final class ThrottleTests: XCTestCase {
  private var suites: [String] = []
  override func tearDown() {
    for suite in suites { UserDefaults.standard.removePersistentDomain(forName: suite) }
    suites = []
  }
  private func client(_ server: ThrottlingServer) throws -> Pulso {
    let suite = UUID().uuidString
    suites.append(suite)
    return try Pulso(
      publicKey: "pk_throttle", endpoint: endpoint, suite: suite,
      transport: { try await server.handle($0) })
  }

  func testPausesTheThreeQueuesAndResumesWithTheSameIds() async throws {
    let server = ThrottlingServer("60")
    let sdk = try client(server)
    await sdk.track("first")
    await sdk.flush()
    var requests = await server.queuedCount
    XCTAssertEqual(requests, 1)

    for _ in 0..<60 { await sdk.track("more") }
    await sdk.flush()
    try await sdk.feedback("hello")
    await sdk.completeSurvey("s1", answers: [:])
    await sdk.captureNativeCrash("Crash", ts: 1_700_000_000_000)
    let stored = UserDefaults(suiteName: suites[0])!.data(forKey: "pulso.pk_throttle.queue")!
    XCTAssertTrue(String(decoding: stored, as: UTF8.self).contains("native"))
    await sdk.background()
    requests = await server.queuedCount
    XCTAssertEqual(requests, 1)
    var pending = await sdk.pending
    XCTAssertGreaterThan(pending, 61)
    let feedback = await sdk.pendingFeedback
    XCTAssertEqual(feedback, 1)
    let outcomes = await sdk.pendingSurveyResponses
    XCTAssertEqual(outcomes, 1)

    // Flags and survey fetches are not limited.
    try await sdk.refreshFlags()
    _ = await sdk.surveys()
    let flags = await server.count("/v1/flags")
    XCTAssertEqual(flags, 1)
    let fetches = await server.count("/v1/surveys")
    XCTAssertEqual(fetches, 1)

    await sdk.elapsePause(59)
    await sdk.flush()
    requests = await server.queuedCount
    XCTAssertEqual(requests, 1)

    await server.recover()
    await sdk.elapsePause(1.1)
    await sdk.flush()
    pending = await sdk.pending
    XCTAssertEqual(pending, 0)
    let batches = await server.ids["/v1/ingest"]!
    XCTAssertEqual(Array(batches[1].prefix(batches[0].count)), batches[0])
    let all = batches.dropFirst().flatMap { $0 }
    XCTAssertEqual(Set(all).count, all.count)
    let sentFeedback = await server.count("/v1/feedback")
    XCTAssertEqual(sentFeedback, 1)
    let sentOutcomes = await server.count("/v1/surveys/responses")
    XCTAssertEqual(sentOutcomes, 1)
    await sdk.close()
  }

  func testFeedbackAndSurveyOutcomesStartThePause() async throws {
    for path in ["/v1/feedback", "/v1/surveys/responses"] {
      let server = ThrottlingServer(60, status: 503)
      let sdk = try client(server)
      if path == "/v1/feedback" {
        try await sdk.feedback("hello")
      } else {
        await sdk.completeSurvey("s1", answers: [:])
      }
      await sdk.track("event")
      await sdk.flush()
      var requests = await server.queuedCount
      XCTAssertEqual(requests, 1)
      await server.recover()
      await sdk.elapsePause(60)
      await sdk.flush()
      let ids = await server.ids[path]!
      XCTAssertEqual(ids[1], ids[0])
      requests = await server.queuedCount
      XCTAssertEqual(requests, 3)
      await sdk.close()
    }
  }

  func testIgnoresMissingAndInvalidValues() async throws {
    let values: [(any Sendable)?] = [
      nil, "", "0", -5, "-5", "1.5", 1.5, "soon", "60, 60", "Wed, 21 Oct 2015 07:28:00 GMT",
    ]
    for (value, status) in values.map({ ($0, 429) }) + [("60", 500)] {
      let server = ThrottlingServer(value, status: status)
      let sdk = try client(server)
      await sdk.track("event")
      await sdk.flush()
      await sdk.flush()
      let requests = await server.queuedCount
      XCTAssertEqual(requests, 2, "\(String(describing: value)) \(status)")
      await sdk.close()
    }
  }

  func testWaitsOneHourAtMost() async throws {
    let values: [any Sendable] = [86_400, String(repeating: "9", count: 400)]
    for value in values {
      let server = ThrottlingServer(value)
      let sdk = try client(server)
      await sdk.track("event")
      await sdk.flush()
      await sdk.elapsePause(3_599)
      await sdk.flush()
      var requests = await server.queuedCount
      XCTAssertEqual(requests, 1)
      await sdk.elapsePause(1.1)
      await sdk.flush()
      requests = await server.queuedCount
      XCTAssertEqual(requests, 2)
      await sdk.close()
    }
  }

  func testSendsByItselfWhenThePauseEnds() async throws {
    let server = ThrottlingServer("1")
    let sdk = try client(server)
    await sdk.track("event")
    await sdk.flush()
    await server.recover()
    for _ in 0..<60 {
      if await server.queuedCount > 1 { break }
      try await Task.sleep(nanoseconds: 25_000_000)
    }
    let ids = await server.ids["/v1/ingest"]!
    XCTAssertEqual(ids.count, 2)
    XCTAssertEqual(ids[1], ids[0])
    // The timer used to cancel the task running its own flush.
    let cancelled = await server.cancelled
    XCTAssertFalse(cancelled)
    await sdk.close()
  }
}
