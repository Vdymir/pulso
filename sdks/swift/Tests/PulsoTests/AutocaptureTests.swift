import XCTest

@testable import Pulso

final class AutocaptureTests: XCTestCase {
  private let endpoint = URL(string: "https://example.invalid")!

  private func client(_ suite: String, excludeScreens: Set<String> = []) throws -> Pulso {
    try Pulso(
      publicKey: "pk_auto", endpoint: endpoint, suite: suite, debug: true,
      excludeScreens: excludeScreens,
      transport: { request in
        let body = try JSONSerialization.jsonObject(with: request.httpBody!) as! Properties
        let count = (body["events"] as? [Properties])?.count ?? 0
        if count > 0, let path = ProcessInfo.processInfo.environment["PULSO_CAPTURE"] {
          try request.httpBody!.write(to: URL(fileURLWithPath: path + ".autocapture"))
        }
        return try JSONSerialization.data(withJSONObject: ["accepted": count, "rejected": 0])
      })
  }

  private func recorded(_ client: Pulso) async -> [Properties] {
    await client.inspect()["events"] as! [Properties]
  }

  private func names(_ events: [Properties]) -> [String] {
    events.map { "\($0["kind"]!):\($0["name"] as? String ?? "")" }
  }

  func testInstallThenUpdateAndNothingWhenUnchanged() async throws {
    let suite = UUID().uuidString
    defer { UserDefaults.standard.removePersistentDomain(forName: suite) }
    let first = try client(suite)
    await first.setSuperProperties(["plan": "pro"])
    _ = await first.startAutocapture(.lifecycle, version: "1.0", build: "1")
    var events = await recorded(first)
    XCTAssertEqual(names(events), ["session_start:", "track:app_installed", "track:app_opened"])
    // Reserved events carry only their own props, never super properties.
    XCTAssertEqual(events[1]["props"] as? [String: String], ["version": "1.0", "build": "1"])
    XCTAssertEqual(events[2]["props"] as? [String: Bool], ["fromBackground": false])
    XCTAssertNotNil(events[1]["sessionId"])
    // Once per launch, even when enabled again.
    _ = await first.startAutocapture(.lifecycle, version: "1.0", build: "1")
    let again = await recorded(first)
    XCTAssertEqual(again.count, 3)
    await first.close()

    let same = try client(suite)
    _ = await same.startAutocapture(.lifecycle, version: "1.0", build: "1")
    events = await recorded(same)
    XCTAssertEqual(names(events), ["session_start:", "track:app_opened"])
    await same.close()

    let updated = try client(suite)
    _ = await updated.startAutocapture(.all, version: String(repeating: "2", count: 150), build: "7")
    events = await recorded(updated)
    XCTAssertEqual(names(events), ["session_start:", "track:app_updated", "track:app_opened"])
    let props = try XCTUnwrap(events[1]["props"] as? [String: String])
    XCTAssertEqual(props["version"]?.count, 100)
    XCTAssertEqual(props["build"], "7")
    XCTAssertEqual(props["previousVersion"], "1.0")
    XCTAssertEqual(props["previousBuild"], "1")
    await updated.close()
  }

  func testNoInstallWhenPulsoStateExistedOrVersionIsUnknown() async throws {
    let suite = UUID().uuidString
    defer { UserDefaults.standard.removePersistentDomain(forName: suite) }
    let before = try client(suite)
    await before.close()
    // The app used Pulso before enabling autocapture: no false install.
    let upgraded = try client(suite)
    _ = await upgraded.startAutocapture(.lifecycle, version: "1.0", build: "1")
    var events = await recorded(upgraded)
    XCTAssertEqual(names(events), ["session_start:", "track:app_opened"])
    await upgraded.close()

    let fresh = UUID().uuidString
    defer { UserDefaults.standard.removePersistentDomain(forName: fresh) }
    let unknown = try client(fresh)
    _ = await unknown.startAutocapture(.lifecycle, version: nil, build: nil)
    events = await recorded(unknown)
    XCTAssertEqual(names(events), ["session_start:", "track:app_opened"])
    await unknown.close()
    // Detection did not run, so the next launch with a version is not an install.
    let later = try client(fresh)
    _ = await later.startAutocapture(.lifecycle, version: "1.0", build: nil)
    events = await recorded(later)
    XCTAssertEqual(names(events), ["session_start:", "track:app_opened"])
    await later.close()
  }

  func testBackgroundAndForegroundSequence() async throws {
    let suite = UUID().uuidString
    defer { UserDefaults.standard.removePersistentDomain(forName: suite) }
    let pulso = try client(suite)
    _ = await pulso.startAutocapture(.lifecycle, version: "1.0", build: "1")
    let session = await pulso.sessionId
    await pulso.autocaptured(.background)
    await pulso.autocaptured(.foreground)
    let events = await recorded(pulso)
    XCTAssertEqual(
      names(events),
      [
        "session_start:", "track:app_installed", "track:app_opened", "track:app_backgrounded",
        "session_end:", "session_start:", "track:app_opened",
      ])
    XCTAssertEqual(events[3]["props"] as? Properties as NSDictionary?, [:] as NSDictionary)
    XCTAssertEqual(events[3]["sessionId"] as? String, session)
    XCTAssertEqual(events[6]["props"] as? [String: Bool], ["fromBackground": true])
    XCTAssertNotEqual(events[6]["sessionId"] as? String, session)
    // background() flushed the queue: only the new session's two events wait.
    let pending = await pulso.pending
    XCTAssertEqual(pending, 2)
    await pulso.close()
  }

  func testScreensSkipDuplicatesAndExcludedNames() async throws {
    let suite = UUID().uuidString
    defer { UserDefaults.standard.removePersistentDomain(forName: suite) }
    let pulso = try client(suite, excludeScreens: ["LoginViewController"])
    let stop = await pulso.startAutocapture(.screens, version: "1.0", build: "1")
    for name in ["HomeViewController", "HomeViewController", "LoginViewController", "SettingsViewController", "HomeViewController"] {
      await pulso.autocaptured(.screen(name))
    }
    let events = await recorded(pulso)
    XCTAssertEqual(
      names(events),
      ["session_start:", "screen:HomeViewController", "screen:SettingsViewController", "screen:HomeViewController"])
    // Screens only: no lifecycle events.
    XCTAssertFalse(names(events).contains("track:app_opened"))
    // Signals go through the session in order until it stops.
    let active = await pulso.autocapture
    let session = try XCTUnwrap(active)
    session.send(.screen("FeedViewController"))
    for _ in 0..<100 {
      if await recorded(pulso).count >= 5 { break }
      try await Task.sleep(nanoseconds: 10_000_000)
    }
    var after = await recorded(pulso)
    XCTAssertEqual(after.last?["name"] as? String, "FeedViewController")
    stop()
    session.send(.screen("OtherViewController"))
    try await Task.sleep(nanoseconds: 50_000_000)
    after = await recorded(pulso)
    XCTAssertEqual(after.count, 5)
    await pulso.close()
  }

  func testScreenNames() {
    XCTAssertEqual(AutocaptureScreens.name("Shop.HomeViewController"), "HomeViewController")
    XCTAssertEqual(AutocaptureScreens.name("ListController<Item>"), "ListController")
    XCTAssertEqual(AutocaptureScreens.name("CheckoutViewController"), "CheckoutViewController")
    XCTAssertNil(AutocaptureScreens.name("UINavigationController"))
    XCTAssertNil(AutocaptureScreens.name("UIHostingController<ContentView>"))
    XCTAssertNil(AutocaptureScreens.name("PresentationHostingController<AnyView>"))
    XCTAssertNil(AutocaptureScreens.name("_UIAlertControllerTextFieldViewController"))
    XCTAssertNil(AutocaptureScreens.name("(unknown context at $1004)"))
    XCTAssertNil(AutocaptureScreens.name(""))
  }

  func testNothingWithoutConsentOrAfterClose() async throws {
    let suite = UUID().uuidString
    defer { UserDefaults.standard.removePersistentDomain(forName: suite) }
    let pulso = try client(suite)
    await pulso.configureConsent(analytics: false)
    _ = await pulso.startAutocapture(.all, version: "1.0", build: "1")
    await pulso.autocaptured(.screen("HomeViewController"))
    await pulso.autocaptured(.background)
    await pulso.autocaptured(.foreground)
    var pending = await pulso.pending
    XCTAssertEqual(pending, 0)
    var events = await recorded(pulso)
    XCTAssertEqual(events.count, 0)
    await pulso.close()

    let closed = try client(UUID().uuidString)
    await closed.close()
    let stop = await closed.startAutocapture(.all, version: "1.0", build: "1")
    stop()
    await closed.autocaptured(.foreground)
    pending = await closed.pending
    XCTAssertEqual(pending, 0)
    events = await recorded(closed)
    XCTAssertEqual(events.count, 0)
  }
}
