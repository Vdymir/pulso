#if canImport(SwiftUI) && canImport(Combine)
  import SwiftUI
  import XCTest

  @testable import Pulso

  /// Records the survey outcomes the client sends. With `hold`, each outcome request stays in flight
  /// until `release()`.
  private actor Outcomes {
    var items: [Properties] = []
    private let hold: Bool
    private var held: [CheckedContinuation<Void, Never>] = []
    init(hold: Bool = false) { self.hold = hold }
    func handle(_ request: URLRequest) async throws -> Data {
      let body = try JSONSerialization.jsonObject(with: request.httpBody!) as! Properties
      switch request.url!.path {
      case "/v1/surveys/responses":
        items.append(body)
        if hold { await withCheckedContinuation { held.append($0) } }
        return Data(#"{"accepted":true}"#.utf8)
      case "/v1/surveys": return Data(#"{"surveys":[]}"#.utf8)
      case "/v1/ingest":
        let events = body["events"] as? [Properties] ?? []
        return try JSONSerialization.data(withJSONObject: ["accepted": events.count, "rejected": 0])
      default: return Data("{}".utf8)
      }
    }
    var kinds: [String] { items.compactMap { $0["kind"] as? String } }
    var inFlight: Int { held.count }
    func release() {
      for continuation in held { continuation.resume() }
      held = []
    }
  }

  private let survey = PulsoSurvey(
    id: "checkout", name: "Checkout",
    questions: [
      PulsoSurveyQuestion(id: "stars", type: .rating, prompt: "Rate us", required: true),
      PulsoSurveyQuestion(
        id: "nps", type: .nps, prompt: "Recommend us?", required: true, lowLabel: "No", highLabel: "Yes"),
      PulsoSurveyQuestion(id: "plan", type: .single, prompt: "Plan", choices: ["Free", "Pro"]),
      PulsoSurveyQuestion(
        id: "uses", type: .multiple, prompt: "Uses", required: true, choices: ["Charts", "Alerts", "Flags"]),
      PulsoSurveyQuestion(id: "why", type: .text, prompt: "Anything else?"),
    ])

  @MainActor
  final class SurveyViewTests: XCTestCase {
    private var suites: [String] = []
    override func tearDown() {
      for suite in suites { UserDefaults.standard.removePersistentDomain(forName: suite) }
      suites = []
    }
    private func client(_ server: Outcomes) throws -> Pulso {
      let suite = UUID().uuidString
      suites.append(suite)
      return try Pulso(
        publicKey: "pk_survey_view", endpoint: URL(string: "https://example.invalid")!, platform: "ios",
        suite: suite, transport: { try await server.handle($0) })
    }

    func testAnswersFollowEachQuestionType() throws {
      let model = PulsoSurveyModel(client: try client(Outcomes()), survey: survey)
      let q = survey.questions
      model.setNumber(4, q[0])
      model.setNumber(6, q[0])  // outside 1...5
      model.setNumber(0, q[1])
      model.choose("Free", q[2])
      model.choose("Pro", q[2])  // single keeps one choice
      model.choose("Flags", q[3])
      model.choose("Charts", q[3])
      model.choose("Alerts", q[3])
      model.choose("Alerts", q[3])  // toggled off
      model.choose("Other", q[3])  // not a choice
      model.setText("  Faster charts \n", q[4])
      XCTAssertEqual(
        model.answers,
        [
          "stars": .number(4), "nps": .number(0), "plan": .text("Pro"), "uses": .choices(["Charts", "Flags"]),
          "why": .text("Faster charts"),
        ])
      XCTAssertTrue(model.isChosen("Pro", q[2]))
      XCTAssertFalse(model.isChosen("Free", q[2]))

      // Blank text and an empty selection count as skipped; text is capped at 2000 UTF-16 code units.
      model.setText("   ", q[4])
      model.choose("Charts", q[3])
      model.choose("Flags", q[3])
      XCTAssertNil(model.answers["why"])
      XCTAssertNil(model.answers["uses"])
      model.setText(String(repeating: "a", count: 2500), q[4])
      XCTAssertEqual(model.text(q[4]).count, 2000)
    }

    func testTextCapCountsUTF16LikeTheServer() throws {
      let model = PulsoSurveyModel(client: try client(Outcomes()), survey: survey)
      let why = survey.questions[4]
      // 1,500 emoji are 3,000 UTF-16 code units: only 1,000 fit.
      model.setText(String(repeating: "😀", count: 1500), why)
      XCTAssertEqual(model.text(why), String(repeating: "😀", count: 1000))
      // An emoji that would cross the limit is dropped whole, never split into half a surrogate pair.
      model.setText("a" + String(repeating: "😀", count: 1000), why)
      XCTAssertEqual(model.text(why), "a" + String(repeating: "😀", count: 999))
      // So is a grapheme made of several scalars, such as a family emoji (11 code units).
      let family = "👨‍👩‍👧‍👦"
      model.setText(String(repeating: "b", count: 1995) + family, why)
      XCTAssertEqual(model.text(why), String(repeating: "b", count: 1995))
      model.setText(String(repeating: "b", count: 1989) + family, why)
      XCTAssertEqual(model.answers["why"], .text(String(repeating: "b", count: 1989) + family))
    }

    func testRequiredQuestionsBlockSubmit() async throws {
      let server = Outcomes()
      let model = PulsoSurveyModel(client: try client(server), survey: survey)
      let q = survey.questions
      model.setNumber(5, q[0])
      let sent = model.submit()
      XCTAssertFalse(sent)
      XCTAssertEqual(model.missing, ["nps", "uses"])
      XCTAssertNil(model.outcome)
      let none = await server.items
      XCTAssertTrue(none.isEmpty)

      // Answering a question clears its error; optional questions may stay empty.
      model.setNumber(10, q[1])
      XCTAssertEqual(model.missing, ["uses"])
      model.choose("Alerts", q[3])
      XCTAssertEqual(model.missing, [])
      let completed = model.submit()
      XCTAssertTrue(completed)
      XCTAssertEqual(
        model.outcome, .completed(["stars": .number(5), "nps": .number(10), "uses": .choices(["Alerts"])]))
      await model.recorded()
      let items = await server.items
      XCTAssertEqual(items.count, 1)
      XCTAssertEqual(items[0]["kind"] as? String, "completed")
      XCTAssertEqual(items[0]["surveyId"] as? String, "checkout")
      let answers = items[0]["answers"] as? Properties
      XCTAssertEqual(answers?["nps"] as? Int, 10)
      XCTAssertEqual(answers?["uses"] as? [String], ["Alerts"])
      XCTAssertNil(answers?["plan"])
      XCTAssertNil(answers?["why"])
    }

    func testShownOnceAndOneOutcome() async throws {
      let server = Outcomes()
      let sdk = try client(server)
      let model = PulsoSurveyModel(client: sdk, survey: survey)
      await model.appear()
      await model.appear()
      XCTAssertTrue(model.dismiss())
      XCTAssertFalse(model.dismiss())
      model.setNumber(3, survey.questions[0])  // locked after the outcome
      XCTAssertFalse(model.submit())
      await model.appear()
      await model.recorded()
      XCTAssertEqual(model.outcome, .dismissed)
      XCTAssertNil(model.answers["stars"])
      let kinds = await server.kinds
      XCTAssertEqual(kinds, ["shown", "dismissed"])
      let pending = await sdk.pendingSurveyResponses
      XCTAssertEqual(pending, 0)
    }

    func testWithoutConsentNothingIsSent() async throws {
      let server = Outcomes()
      let sdk = try client(server)
      await sdk.setConsent(false)
      let model = PulsoSurveyModel(client: sdk, survey: survey)
      await model.appear()
      XCTAssertTrue(model.dismiss())
      await model.recorded()
      XCTAssertEqual(model.outcome, .dismissed)  // the view still closes
      await sdk.setConsent(true)
      let after = PulsoSurveyModel(client: sdk, survey: survey)
      await sdk.close()
      await after.appear()
      let items = await server.items
      XCTAssertTrue(items.isEmpty)
      let pending = await sdk.pendingSurveyResponses
      XCTAssertEqual(pending, 0)
    }

    /// Waits until `count` outcome requests are blocked in the transport.
    private func waitInFlight(_ server: Outcomes, _ count: Int) async throws {
      for _ in 0..<500 where await server.inFlight < count { try await Task.sleep(nanoseconds: 2_000_000) }
      let inFlight = await server.inFlight
      XCTAssertEqual(inFlight, count)
    }

    func testSwipeWhileSubmitIsInFlightRecordsOnlyCompleted() async throws {
      let server = Outcomes(hold: true)
      let sdk = try client(server)
      let sheet = PulsoSurveySheetState()
      let model = PulsoSurveyModel(client: sdk, survey: survey)
      sheet.opened(survey)
      let q = survey.questions
      model.setNumber(5, q[0])
      model.setNumber(9, q[1])
      model.choose("Charts", q[3])
      // Submit decides the outcome before the request leaves, as the form's onFinish does.
      XCTAssertTrue(model.submit())
      sheet.finished(model.outcome!)
      try await waitInFlight(server, 1)
      // The person swipes the sheet down while the request waits for the network.
      let outcome = sheet.closed(client: sdk)
      XCTAssertEqual(outcome, model.outcome)
      XCTAssertNil(sheet.recording)
      XCTAssertNil(sheet.open)
      await server.release()
      await model.recorded()
      let kinds = await server.kinds
      XCTAssertEqual(kinds, ["completed"])
    }

    func testNotNowThenCloseRecordsOneDismissal() async throws {
      let server = Outcomes(hold: true)
      let sdk = try client(server)
      let sheet = PulsoSurveySheetState()
      let model = PulsoSurveyModel(client: sdk, survey: survey)
      sheet.opened(survey)
      XCTAssertTrue(model.dismiss())
      sheet.finished(.dismissed)
      try await waitInFlight(server, 1)
      XCTAssertEqual(sheet.closed(client: sdk), .dismissed)
      XCTAssertNil(sheet.recording)
      XCTAssertNil(sheet.closed(client: sdk))  // a second close does nothing
      await server.release()
      await model.recorded()
      let kinds = await server.kinds
      XCTAssertEqual(kinds, ["dismissed"])
    }

    func testSwipeBeforeAnOutcomeRecordsADismissal() async throws {
      let server = Outcomes()
      let sdk = try client(server)
      let sheet = PulsoSurveySheetState()
      sheet.opened(survey)
      XCTAssertEqual(sheet.closed(client: sdk), .dismissed)
      await sheet.recording?.value
      let kinds = await server.kinds
      XCTAssertEqual(kinds, ["dismissed"])

      // An outcome decided for one survey does not carry over to the next one.
      let next = PulsoSurvey(id: "onboarding", name: "", questions: survey.questions)
      sheet.opened(survey)
      sheet.finished(.dismissed)
      sheet.opened(next)
      XCTAssertEqual(sheet.closed(client: sdk), .dismissed)
      await sheet.recording?.value
      let items = await server.items
      XCTAssertEqual(items.last?["surveyId"] as? String, "onboarding")
    }

    func testLabelsFollowPreferredLanguage() {
      XCTAssertEqual(PulsoSurveyLabels.labels(for: ["es-MX", "en"]).submit, "Enviar")
      XCTAssertEqual(PulsoSurveyLabels.labels(for: ["ES"]).dismiss, "Ahora no")
      XCTAssertEqual(PulsoSurveyLabels.labels(for: ["en-US", "es"]).submit, "Submit")
      XCTAssertEqual(PulsoSurveyLabels.labels(for: []).submit, "Submit")
      XCTAssertEqual(PulsoSurveyLabels.english.scaleValue(4, 5), "4 of 5")
      XCTAssertEqual(PulsoSurveyLabels.spanish.scaleValue(9, 10), "9 de 10")
    }

    func testViewBuildsForEveryQuestionType() throws {
      let sdk = try client(Outcomes())
      let view = PulsoSurveyView(client: sdk, survey: survey, labels: .spanish) { _ in }
      #if os(macOS)
        let host = NSHostingView(rootView: view.frame(width: 320, height: 640))
        host.layout()
        // Every type draws its input below the prompt.
        func height(_ view: some View) -> CGFloat { NSHostingView(rootView: view.frame(width: 320)).fittingSize.height }
        let model = PulsoSurveyModel(client: sdk, survey: survey)
        for question in survey.questions {
          XCTAssertGreaterThan(
            height(PulsoSurveyQuestionView(model: model, question: question, labels: .spanish)),
            height(Text(question.prompt)) + 10, "\(question.type)")
        }
      #endif
    }
  }
#endif
