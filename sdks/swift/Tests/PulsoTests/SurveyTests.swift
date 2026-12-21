import XCTest

@testable import Pulso

private let endpoint = URL(string: "https://example.invalid")!

private let delivered: Properties = [
  "surveys": [
    [
      "id": "checkout", "name": "Checkout", "trigger": "checkout_completed",
      "questions": [
        [
          "id": "nps", "type": "nps", "prompt": "Recommend us?", "required": true, "lowLabel": "No",
          "highLabel": "Yes",
        ],
        [
          "id": "uses", "type": "multiple", "prompt": "What do you use?", "required": false,
          "choices": ["Charts", "Alerts"],
        ],
        ["id": "why", "type": "text", "prompt": "Anything else?", "required": false],
      ],
    ],
    [
      "id": "anytime", "name": "Anytime", "trigger": NSNull(),
      "questions": [["id": "stars", "type": "rating", "prompt": "Rate us", "required": true]],
    ],
  ]
]

/// Fake server: records every request body by path and answers with a status per path.
private actor FakeServer {
  var bodies: [String: [Properties]] = [:]
  var surveys: Properties = delivered
  var responseStatus = 200
  var offline = false
  func count(_ path: String) -> Int { bodies[path]?.count ?? 0 }
  func setStatus(_ status: Int) { responseStatus = status }
  func setOffline(_ value: Bool) { offline = value }
  func setSurveys(_ value: Properties) { surveys = value }
  func handle(_ request: URLRequest) throws -> Data {
    let path = request.url!.path
    let body = try JSONSerialization.jsonObject(with: request.httpBody!) as! Properties
    bodies[path, default: []].append(body)
    if offline { throw URLError(.notConnectedToInternet) }
    switch path {
    case "/v1/surveys": return try JSONSerialization.data(withJSONObject: surveys)
    case "/v1/surveys/responses":
      guard responseStatus == 200 else {
        throw URLError(.badServerResponse, userInfo: ["status": responseStatus])
      }
      return Data(#"{"accepted":true}"#.utf8)
    case "/v1/ingest":
      let events = body["events"] as! [Properties]
      return try JSONSerialization.data(withJSONObject: ["accepted": events.count, "rejected": 0])
    default: return Data("{}".utf8)
    }
  }
}

private actor Seen {
  var ids: [String] = []
  func add(_ id: String) { ids.append(id) }
}

private func client(_ server: FakeServer, suite: String) throws -> Pulso {
  try Pulso(
    publicKey: "pk_surveys", endpoint: endpoint, platform: "ios", suite: suite,
    transport: { try await server.handle($0) })
}

/// Waits for asynchronous listeners, which never run inside `track`.
private func settle() async { try? await Task.sleep(nanoseconds: 200_000_000) }

final class SurveyTests: XCTestCase {
  func testFetchCachesGatesAndExcludes() async throws {
    let suite = UUID().uuidString
    defer { UserDefaults.standard.removePersistentDomain(forName: suite) }
    let server = FakeServer()
    let sdk = try client(server, suite: suite)
    let surveys = await sdk.surveys()
    XCTAssertEqual(surveys.map(\.id), ["checkout", "anytime"])
    XCTAssertEqual(surveys[0].questions.map(\.type), [.nps, .multiple, .text])
    XCTAssertEqual(surveys[0].questions[1].choices, ["Charts", "Alerts"])
    XCTAssertEqual(surveys[0].questions[0].lowLabel, "No")
    XCTAssertNil(surveys[1].trigger)
    let request = await server.bodies["/v1/surveys"]![0]
    XCTAssertEqual(request["platform"] as? String, "ios")
    let anonymous = await sdk.anonymousId
    XCTAssertEqual(request["anonymousId"] as? String, anonymous)
    XCTAssertNil(request["userId"])
    XCTAssertNil(request["context"])

    // Cached, then refreshed once stale and after identify.
    _ = await sdk.surveys()
    var fetches = await server.count("/v1/surveys")
    XCTAssertEqual(fetches, 1)
    await sdk.expireSurveyCache()
    _ = await sdk.surveys()
    fetches = await server.count("/v1/surveys")
    XCTAssertEqual(fetches, 2)
    await sdk.identify("user-1")
    _ = await sdk.surveys()
    let identified = await server.bodies["/v1/surveys"]!.last!
    XCTAssertEqual(identified["userId"] as? String, "user-1")

    // A network error keeps the previous cache.
    await server.setOffline(true)
    await sdk.expireSurveyCache()
    let offline = await sdk.surveys()
    XCTAssertEqual(offline.count, 2)
    await server.setOffline(false)

    // Shown doesn't exclude; dismissed and completed do, across a restart.
    await sdk.surveyShown("anytime")
    await sdk.dismissSurvey("checkout")
    let afterDismiss = await sdk.surveys()
    XCTAssertEqual(afterDismiss.map(\.id), ["anytime"])
    await sdk.completeSurvey("anytime", answers: ["stars": .number(5)])
    await sdk.close()
    let restarted = try client(server, suite: suite)
    let excluded = await restarted.surveys()
    XCTAssertEqual(excluded, [])

    // Without consent: nothing, and no request.
    await restarted.setConsent(false)
    let before = await server.count("/v1/surveys")
    let none = await restarted.surveys()
    XCTAssertEqual(none, [])
    await restarted.completeSurvey("anytime", answers: [:])
    let pending = await restarted.pendingSurveyResponses
    XCTAssertEqual(pending, 0)
    let after = await server.count("/v1/surveys")
    XCTAssertEqual(after, before)
    // Revoking consent resets the person, so a new one may see both surveys again.
    await restarted.setConsent(true)
    let fresh = await restarted.surveys()
    XCTAssertEqual(fresh.map(\.id), ["checkout", "anytime"])
    await restarted.close()
  }

  func testTriggersFireOnceWithConsent() async throws {
    let suite = UUID().uuidString
    defer { UserDefaults.standard.removePersistentDomain(forName: suite) }
    let server = FakeServer()
    let sdk = try client(server, suite: suite)
    // No listener, no fetch.
    await sdk.track("checkout_completed")
    await settle()
    var fetches = await server.count("/v1/surveys")
    XCTAssertEqual(fetches, 0)

    let seen = Seen()
    let token = await sdk.onSurvey { survey in Task { await seen.add(survey.id) } }
    await sdk.track("checkout_completed")
    await settle()
    await sdk.track("checkout_completed")
    await sdk.track("anything")
    await settle()
    var ids = await seen.ids
    XCTAssertEqual(ids, ["checkout"])
    fetches = await server.count("/v1/surveys")
    XCTAssertEqual(fetches, 1)

    // Without consent the listener never fires.
    let other = try client(server, suite: UUID().uuidString)
    let blocked = Seen()
    _ = await other.onSurvey { survey in Task { await blocked.add(survey.id) } }
    await other.setConsent(false)
    await other.track("checkout_completed")
    await settle()
    ids = await blocked.ids
    XCTAssertEqual(ids, [])
    await other.close()

    await sdk.removeSurveyListener(token)
    await sdk.close()
  }

  func testNullTriggerNeverFires() async throws {
    let suite = UUID().uuidString
    defer { UserDefaults.standard.removePersistentDomain(forName: suite) }
    let server = FakeServer()
    await server.setSurveys([
      "surveys": [
        [
          "id": "anytime", "name": "Anytime", "trigger": NSNull(),
          "questions": [["id": "stars", "type": "rating", "prompt": "Rate us", "required": true]],
        ]
      ]
    ])
    let sdk = try client(server, suite: suite)
    let seen = Seen()
    _ = await sdk.onSurvey { survey in Task { await seen.add(survey.id) } }
    await sdk.track("anytime")
    await sdk.track("checkout_completed")
    await settle()
    let ids = await seen.ids
    XCTAssertEqual(ids, [])
    let surveys = await sdk.surveys()
    XCTAssertEqual(surveys.map(\.id), ["anytime"])
    await sdk.close()
  }

  func testOutboxPersistsRetriesAndDrops() async throws {
    let suite = UUID().uuidString
    defer { UserDefaults.standard.removePersistentDomain(forName: suite) }
    let server = FakeServer()
    await server.setOffline(true)
    let sdk = try client(server, suite: suite)
    await sdk.identify("user-1")
    await sdk.completeSurvey(
      "checkout", answers: ["nps": .number(9), "uses": .choices(["Charts"]), "why": .text("Fast")])
    var pending = await sdk.pendingSurveyResponses
    XCTAssertEqual(pending, 1)
    await sdk.close()

    // Restored after a restart, retried on 500 and 429 with the same ID, then sent.
    await server.setOffline(false)
    let restored = try client(server, suite: suite)
    pending = await restored.pendingSurveyResponses
    XCTAssertEqual(pending, 1)
    for status in [500, 429, 408] {
      await server.setStatus(status)
      await restored.flush()
      pending = await restored.pendingSurveyResponses
      XCTAssertEqual(pending, 1, "retries \(status)")
    }
    await server.setStatus(200)
    await restored.flush()
    pending = await restored.pendingSurveyResponses
    XCTAssertEqual(pending, 0)
    let attempts = await server.bodies["/v1/surveys/responses"]!
    XCTAssertEqual(attempts.count, 4)
    XCTAssertEqual(Set(attempts.compactMap { $0["id"] as? String }).count, 1)
    let sent = attempts.last!
    XCTAssertEqual(sent["surveyId"] as? String, "checkout")
    XCTAssertEqual(sent["kind"] as? String, "completed")
    XCTAssertEqual(sent["userId"] as? String, "user-1")
    XCTAssertEqual(sent["platform"] as? String, "ios")
    XCTAssertNotNil(sent["sessionId"])
    XCTAssertNotNil(sent["anonymousId"])
    XCTAssertGreaterThan((sent["ts"] as? Int64) ?? 0, 0)
    let answers = try XCTUnwrap(sent["answers"] as? Properties)
    XCTAssertEqual(answers["nps"] as? Int, 9)
    XCTAssertEqual(answers["uses"] as? [String], ["Charts"])
    XCTAssertEqual(answers["why"] as? String, "Fast")

    // Dropped on 422 and 404, without blocking the next outcome.
    for status in [422, 404] {
      await server.setStatus(status)
      await restored.surveyShown("gone")
      pending = await restored.pendingSurveyResponses
      XCTAssertEqual(pending, 0, "drops \(status)")
    }
    await server.setStatus(200)
    await restored.dismissSurvey("checkout")
    await restored.surveyShown("anytime")
    pending = await restored.pendingSurveyResponses
    XCTAssertEqual(pending, 0)
    let all = await server.bodies["/v1/surveys/responses"]!
    for body in all.suffix(2) { XCTAssertNil(body["answers"]) }
    _ = await restored.surveys()
    await restored.close()

    // Requests for the conformance check against the protocol schemas.
    if let path = ProcessInfo.processInfo.environment["PULSO_CAPTURE"] {
      let fetches = await server.bodies["/v1/surveys"]
      let fetch = try XCTUnwrap(fetches?.first)
      // One body per outcome: retries repeat the same ID.
      var seen = Set<String>()
      let unique = all.filter { seen.insert($0["id"] as! String).inserted }
      try JSONSerialization.data(withJSONObject: ["request": fetch, "responses": unique]).write(
        to: URL(fileURLWithPath: path + ".surveys"))
    }
  }

  func testLenientDecoding() throws {
    let unknownOptional: Properties = [
      "id": "a", "name": "A", "trigger": "open",
      "questions": [
        ["id": "slider", "type": "slider", "prompt": "New type", "required": false],
        ["id": "stars", "type": "rating", "prompt": "Rate us", "required": true],
        ["id": "pick", "type": "single", "prompt": "No choices", "required": false],
      ],
    ]
    let survey = try XCTUnwrap(PulsoSurvey(json: unknownOptional))
    XCTAssertEqual(survey.questions.map(\.id), ["stars"])
    XCTAssertEqual(survey.trigger, "open")
    let unknownRequired: Properties = [
      "id": "b", "name": "B",
      "questions": [
        ["id": "slider", "type": "slider", "prompt": "New type", "required": true],
        ["id": "stars", "type": "rating", "prompt": "Rate us", "required": true],
      ],
    ]
    XCTAssertNil(PulsoSurvey(json: unknownRequired))
    let nothingLeft: Properties = [
      "id": "c", "name": "C", "questions": [["id": "x", "type": "slider", "prompt": "?"]],
    ]
    XCTAssertNil(PulsoSurvey(json: nothingLeft))
    XCTAssertNil(PulsoSurvey(json: ["id": "d"]))
  }

  func testLenientDeliveryKeepsTheUsableSurveys() async throws {
    let suite = UUID().uuidString
    defer { UserDefaults.standard.removePersistentDomain(forName: suite) }
    let server = FakeServer()
    await server.setSurveys([
      "surveys": [
        "not a survey",
        [
          "id": "future", "name": "Future", "trigger": NSNull(),
          "questions": [["id": "x", "type": "slider", "prompt": "?", "required": true]],
        ],
        [
          "id": "ok", "name": "OK", "trigger": NSNull(), "extra": ["new": true],
          "questions": [["id": "why", "type": "text", "prompt": "Why?", "required": true]],
        ],
      ]
    ])
    let sdk = try client(server, suite: suite)
    let surveys = await sdk.surveys()
    XCTAssertEqual(surveys.map(\.id), ["ok"])
    await sdk.close()
  }
}
