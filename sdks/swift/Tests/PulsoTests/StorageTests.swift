import XCTest

@testable import Pulso

/// What is on disk always matches the queue, although each event is encoded only once.
final class StorageTests: XCTestCase {
  private let suite = UUID().uuidString
  private var store: UserDefaults { UserDefaults(suiteName: suite)! }
  override func tearDown() { UserDefaults.standard.removePersistentDomain(forName: suite) }

  private func client(online: Bool = false) throws -> Pulso {
    try Pulso(
      publicKey: "pk_storage", endpoint: URL(string: "https://example.invalid")!, suite: suite,
      transport: { request in
        guard online else { throw URLError(.notConnectedToInternet) }
        let body = try JSONSerialization.jsonObject(with: request.httpBody!) as! Properties
        // Fail after the first batch, so that part of the queue stays.
        guard let events = body["events"] as? [Properties], events.count == 50 else { throw URLError(.timedOut) }
        return try JSONSerialization.data(withJSONObject: ["accepted": 50, "rejected": 0])
      })
  }
  private func saved() throws -> NSArray {
    let data = try XCTUnwrap(store.data(forKey: "pulso.pk_storage.queue"))
    return try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? NSArray)
  }
  private func assertSaved(_ client: Pulso, count: Int, line: UInt = #line) async throws {
    let queue = await client.events as NSArray
    XCTAssertEqual(queue.count, count, line: line)
    XCTAssertEqual(try saved(), queue, line: line)
  }

  func testSavedQueueMatchesTheQueueAfterEveryChange() async throws {
    let first = try client()
    for i in 0..<60 { await first.track("view", ["position": i, "label": "ñ \"🎉\" \\ /", "email": "a@b.co"]) }
    await first.captureMessage("write to a@b.co")
    try await assertSaved(first, count: 62)
    let text = String(decoding: try XCTUnwrap(store.data(forKey: "pulso.pk_storage.queue")), as: UTF8.self)
    XCTAssertFalse(text.contains("a@b.co"))
    await first.close()

    let second = try client(online: true)
    try await assertSaved(second, count: 62)
    await second.track("after restart")
    try await assertSaved(second, count: 64)
    await second.flush()
    try await assertSaved(second, count: 14)
    await second.configureConsent(analytics: false)
    try await assertSaved(second, count: 0)
    await second.close()
  }

  func testDropsTheOldestEventsFromDisk() async throws {
    let client = try client()
    for i in 0..<510 { await client.track("view", ["position": i]) }
    try await assertSaved(client, count: 500)
    let first = try XCTUnwrap(try saved().firstObject as? Properties)
    XCTAssertEqual((first["props"] as? Properties)?["position"] as? Int, 10)
    await client.close()
  }

  func testRestoresEventsWithoutAnID() async throws {
    let old: [Properties] = [["kind": "track", "name": "a"], ["kind": "track", "name": "b"]]
    store.set(try JSONSerialization.data(withJSONObject: old), forKey: "pulso.pk_storage.queue")
    let client = try client()
    await client.track("c")
    let names = try saved().compactMap { ($0 as? Properties)?["name"] as? String }
    XCTAssertEqual(names, ["a", "b", "c"])
    await client.close()
  }
}
