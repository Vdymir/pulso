import Foundation

// Feedback, bug reports and feature requests, kept on the device until they are sent.
extension Pulso {
  public var pendingFeedback: Int { outbox.count }
  public func feedback(
    _ message: String, kind: String = "idea", email: String? = nil, screenshot: String? = nil,
    metadata: Properties = [:]
  ) async throws {
    guard access.feedback && !closed else { throw URLError(.cancelled) }
    guard !message.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
      message.utf16.count <= 10000,
      ["bug", "idea", "other"].contains(kind), (email?.utf16.count ?? 0) <= 200,
      (screenshot?.utf16.count ?? 0) <= 8_000_000,
      JSONSerialization.isValidJSONObject(metadata)
    else { throw URLError(.badURL) }
    var item: Properties = [
      "kind": kind, "message": message, "id": UUID().uuidString, "anonymousId": anonymous,
      "platform": platform, "metadata": redact(metadata),
    ]
    item["userId"] = user
    item["sessionId"] = enabled ? session : nil
    item["email"] = email
    item["screenshot"] = screenshot
    outbox.append(item)
    if outbox.count > 10 { outbox.removeFirst() }
    persist()
    await flush()
  }
  public func reportBug(_ message: String, screenshot: String? = nil) async throws {
    try await feedback(message, kind: "bug", screenshot: screenshot)
  }
  public func requestFeature(_ message: String) async throws { try await feedback(message) }
}
