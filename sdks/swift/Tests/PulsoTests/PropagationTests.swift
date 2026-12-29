import XCTest

@testable import Pulso

/// Which requests get a `traceparent`: the cases that every SDK runs.
final class PropagationTests: XCTestCase {
  private struct Cases: Decodable {
    struct Request: Decodable {
      let id: String, targets: [String], url: String, send: Bool, except: [String]?
    }
    struct State: Decodable {
      let id: String, analytics: Bool, performance: Bool, closed: Bool, send: Bool
    }
    let requests: [Request], states: [State]
  }
  private func cases() throws -> Cases {
    let root = URL(fileURLWithPath: #filePath).appendingPathComponent("../../../../../").standardized
    let file = root.appendingPathComponent("protocol/fixtures/trace-propagation.json")
    return try JSONDecoder().decode(Cases.self, from: Data(contentsOf: file))
  }
  private func client() throws -> Pulso {
    try Pulso(
      publicKey: "pk_propagation", endpoint: URL(string: "https://example.invalid")!,
      suite: "pulso.propagation.\(UUID())", debug: true)
  }

  func testSharedRequests() async throws {
    for item in try cases().requests {
      // Some versions of Foundation refuse some of these, and then there is no request.
      guard let url = URL(string: item.url) else { continue }
      let client = try client()
      await client.setTracePropagationTargets(item.targets)
      let request = await client.startRequest("GET", url: url)
      let expected = item.send != (item.except ?? []).contains("swift")
      XCTAssertEqual(request.headers.keys.sorted(), expected ? ["traceparent"] : [], item.id)
      await client.close()
    }
  }

  func testSharedStates() async throws {
    let api = URL(string: "https://api.example.invalid/x")!
    for item in try cases().states {
      let client = try client()
      await client.setTracePropagationTargets(["https://api.example.invalid"])
      await client.configureConsent(analytics: item.analytics, performance: item.performance)
      if item.closed { await client.close() }
      let request = await client.startRequest("GET", url: api)
      XCTAssertEqual(request.headers.isEmpty, !item.send, item.id)
      await client.close()
    }
  }

  func testSpansSayWhetherTheHeaderWent() async throws {
    let client = try client()
    let api = URL(string: "https://api.example.invalid/x")!
    await client.startRequest("GET", url: api).end(status: 200)
    await client.setTracePropagationTargets(["https://api.example.invalid"])
    await client.startRequest("GET", url: api).end(status: 200)
    await client.startRequest("GET", url: URL(string: "https://other.invalid")!).end(status: 200)
    let events = await client.inspect()["events"] as! [Properties]
    let sent = events.filter { $0["name"] as? String == "http.request" }.map { $0["propagated"] as? Bool }
    XCTAssertEqual(sent, [nil, true, false])
    await client.close()
  }

  func testTheHeaderOfTheAppStays() async throws {
    let client = try client()
    let api = URL(string: "https://api.example.invalid/x")!
    await client.setTracePropagationTargets(["https://api.example.invalid"])
    var request = URLRequest(url: api)
    request.setValue("of-the-app", forHTTPHeaderField: "traceparent")
    await client.startRequest("GET", url: api).apply(to: &request)
    XCTAssertEqual(request.value(forHTTPHeaderField: "traceparent"), "of-the-app")
    await client.close()
  }
}
