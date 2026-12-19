import XCTest

@testable import Pulso

final class ClientTests: XCTestCase {
  func testDelivery() async throws {
    let suite = UUID().uuidString
    defer { UserDefaults.standard.removePersistentDomain(forName: suite) }
    let client = try Pulso(
      publicKey: "pk_test", endpoint: URL(string: "https://example.invalid")!, suite: suite
    ) { request in
      XCTAssertEqual(request.url?.path, "/v1/ingest")
      if let path = ProcessInfo.processInfo.environment["PULSO_CAPTURE"] {
        try request.httpBody!.write(to: URL(fileURLWithPath: path))
      }
      return Data(#"{"accepted":2,"rejected":0}"#.utf8)
    }
    await client.track("purchase_completed", ["product": "premium", "price": 9.99])
    await client.flush()
    let pending = await client.pending
    XCTAssertEqual(pending, 0)
    await client.setConsent(false)
    await client.track("hidden")
    let after = await client.pending
    XCTAssertEqual(after, 0)
  }
}
