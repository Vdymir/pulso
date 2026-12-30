import Foundation
import XCTest

@testable import Pulso

final class RemoteConfigTests: XCTestCase {
  func testTypedValuesAndConfigRequest() async throws {
    let suite = UUID().uuidString
    defer { UserDefaults.standard.removePersistentDomain(forName: suite) }
    let endpoint = URL(string: "https://example.invalid")!
    let client = try Pulso(
      publicKey: "pk_demo", endpoint: endpoint, suite: suite,
      config: PulsoConfig(
        configKey: "pck_demo",
        defaults: ["enabled": false, "title": "Default", "count": 1, "layout": ["dense": false]],
        refreshIntervalMs: 0),
      responseTransport: { request in
        XCTAssertEqual(request.httpMethod, "GET")
        XCTAssertEqual(request.url?.path, "/v1/config")
        XCTAssertNil(URLComponents(url: request.url!, resolvingAgainstBaseURL: false)?.query)
        XCTAssertEqual(request.value(forHTTPHeaderField: "x-pulso-config-key"), "pck_demo")
        return PulsoResponse(
          status: 200, headers: ["ETag": "\"v1\""],
          body: Data(#"{"version":1,"values":{"enabled":{"type":"boolean","value":true},"title":{"type":"string","value":"Published"},"count":{"type":"number","value":4.5},"layout":{"type":"json","value":{"dense":true}}}}"#.utf8))
      })
    await client.waitForConfigStartup()
    let enabled = await client.configBoolean("enabled")
    let title = await client.configString("title")
    let count = await client.configNumber("count")
    let layout = await client.configJSON("layout") as? [String: Bool]
    let version = await client.configVersion
    XCTAssertTrue(enabled)
    XCTAssertEqual(title, "Published")
    XCTAssertEqual(count, 4.5)
    XCTAssertEqual(layout, ["dense": true])
    XCTAssertEqual(version, 1)
    await client.close()
  }

  func testInvalidKeyMakesNoConfigRequestAndDefaultsRemainAvailable() async throws {
    let suite = UUID().uuidString
    defer { UserDefaults.standard.removePersistentDomain(forName: suite) }
    let client = try Pulso(
      publicKey: "pk_demo", endpoint: URL(string: "https://example.invalid")!, suite: suite,
      config: PulsoConfig(configKey: "pk_not_config", defaults: ["enabled": true]),
      responseTransport: { _ in XCTFail("disabled config must not make a request"); return PulsoResponse() })
    await client.waitForConfigStartup()
    let enabled = await client.configBoolean("enabled")
    let values = await client.configValues()
    XCTAssertTrue(enabled)
    XCTAssertEqual(values["enabled"] as? Bool, true)
    await client.close()
  }

  func testRevokedKeyKeepsDefaultsAndDoesNotPersistARejectedSnapshot() async throws {
    let suite = UUID().uuidString
    defer { UserDefaults.standard.removePersistentDomain(forName: suite) }
    let client = try Pulso(
      publicKey: "pk_demo", endpoint: URL(string: "https://example.invalid")!, suite: suite,
      config: PulsoConfig(configKey: "pck_revoked", defaults: ["title": "Local"], refreshIntervalMs: 0),
      responseTransport: { _ in PulsoResponse(status: 401) })
    await client.waitForConfigStartup()
    let title = await client.configString("title")
    let cacheKeys = UserDefaults(suiteName: suite)!.dictionaryRepresentation().keys.filter {
      $0.contains(".config.")
    }
    XCTAssertEqual(title, "Local")
    XCTAssertTrue(cacheKeys.isEmpty)
    await client.close()
  }

  func testConditionalCacheAnd304() async throws {
    let suite = UUID().uuidString
    defer { UserDefaults.standard.removePersistentDomain(forName: suite) }
    let endpoint = URL(string: "https://example.invalid")!
    let first = try Pulso(
      publicKey: "pk_demo", endpoint: endpoint, suite: suite,
      config: PulsoConfig(configKey: "pck_demo", refreshIntervalMs: 0),
      responseTransport: { _ in
        PulsoResponse(status: 200, headers: ["ETag": "\"v7\""],
          body: Data(#"{"version":7,"values":{"title":{"type":"string","value":"Cached"}}}"#.utf8))
      })
    await first.waitForConfigStartup()
    await first.close()

    let second = try Pulso(
      publicKey: "pk_demo", endpoint: endpoint, suite: suite,
      config: PulsoConfig(configKey: "pck_demo", refreshIntervalMs: 0),
      responseTransport: { request in
        XCTAssertEqual(request.value(forHTTPHeaderField: "If-None-Match"), "\"v7\"")
        return PulsoResponse(status: 304)
      })
    let cachedTitle = await second.configString("title")
    await second.waitForConfigStartup()
    let version = await second.configVersion
    XCTAssertEqual(cachedTitle, "Cached")
    XCTAssertEqual(version, 7)
    await second.close()
  }

  func testAServerRestoredFromABackupIsFollowedToItsLowerVersion() async throws {
    let suite = UUID().uuidString
    defer { UserDefaults.standard.removePersistentDomain(forName: suite) }
    let count = Counter()
    let client = try Pulso(
      publicKey: "pk_demo", endpoint: URL(string: "https://example.invalid")!, suite: suite,
      config: PulsoConfig(configKey: "pck_demo", refreshIntervalMs: 0),
      responseTransport: { _ in
        await count.increment()
        let version = await count.value == 1 ? 9 : 5
        return PulsoResponse(
          status: 200,
          body: Data(#"{"version":\#(version),"values":{"title":{"type":"string","value":"v\#(version)"}}}"#.utf8))
      })
    await client.waitForConfigStartup()
    let first = await client.configString("title")
    await client.refreshConfig()
    let second = await client.configString("title")
    let version = await client.configVersion
    XCTAssertEqual([first, second], ["v9", "v5"])
    XCTAssertEqual(version, 5)
    await client.close()
  }

  func testASlowConfigServerDoesNotHoldTheLifecycle() async throws {
    let suite = UUID().uuidString
    defer { UserDefaults.standard.removePersistentDomain(forName: suite) }
    let gate = Gate()
    let client = try Pulso(
      publicKey: "pk_demo", endpoint: URL(string: "https://example.invalid")!, suite: suite,
      config: PulsoConfig(configKey: "pck_demo", refreshIntervalMs: 0),
      responseTransport: { request in
        if request.url?.path == "/v1/config" { await gate.wait() }
        return PulsoResponse(status: 304)
      })
    // Returns while the config request is still waiting; before, it hung here until the server answered.
    await client.autocaptured(.foreground)
    await client.autocaptured(.screen("Home"))
    await gate.open()
    await client.waitForConfigStartup()
    await client.close()
  }

  func testConcurrentManualRefreshesShareRequestAndCloseStopsListeners() async throws {
    let suite = UUID().uuidString
    defer { UserDefaults.standard.removePersistentDomain(forName: suite) }
    let count = Counter()
    let client = try Pulso(
      publicKey: "pk_demo", endpoint: URL(string: "https://example.invalid")!, suite: suite,
      config: PulsoConfig(configKey: "pck_demo", refreshIntervalMs: 0),
      responseTransport: { _ in
        await count.increment()
        try await Task.sleep(nanoseconds: 30_000_000)
        return PulsoResponse(status: 304)
      })
    await client.waitForConfigStartup()
    let before = await count.value
    await withTaskGroup(of: Void.self) { group in
      for _ in 0..<8 { group.addTask { await client.refreshConfig() } }
    }
    let after = await count.value
    XCTAssertEqual(after - before, 1)
    let token = await client.onConfigChange {}
    await client.close()
    await client.removeConfigListener(token)
  }
}

private actor Gate {
  private var isOpen = false
  private var waiting: [CheckedContinuation<Void, Never>] = []
  func wait() async {
    if !isOpen { await withCheckedContinuation { waiting.append($0) } }
  }
  func open() {
    isOpen = true
    waiting.forEach { $0.resume() }
    waiting = []
  }
}

private actor Counter {
  private(set) var value = 0
  func increment() { value += 1 }
}
