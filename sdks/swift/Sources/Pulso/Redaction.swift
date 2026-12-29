import Foundation

// Removes identifiers from screen names, and secrets and personal data from everything the SDK records.
extension Pulso {
  func route(_ name: String) -> String? {
    guard !excludeScreens.contains(name) else { return nil }
    let clean = String(name.prefix { $0 != "?" && $0 != "#" }).replacingOccurrences(
      of: #"(^|/)(?:[0-9]+|[a-fA-F0-9-]{32,36})(?=/|$)"#, with: "$1[id]",
      options: .regularExpression)
    return clean.isEmpty || excludeScreens.contains(clean) ? nil : clean
  }
  func redact(_ value: Any, key: String = "") -> Any {
    if key.range(
      of:
        "password|passwd|token|authorization|cookie|secret|api[_-]?key|email|phone|credit[_-]?card",
      options: [.regularExpression, .caseInsensitive]) != nil
    {
      return "[redacted]"
    }
    if let obj = value as? Properties {
      return obj.reduce(into: Properties()) { $0[$1.key] = redact($1.value, key: $1.key) }
    }
    if let array = value as? [Any] { return array.map { redact($0) } }
    guard let text = value as? String,
      !["id", "userId", "sessionId", "anonymousId", "externalId"].contains(key)
    else { return value }
    // Only from the start of a word, or where the email before ended. Otherwise a long word without an email is
    // read again from each of its characters.
    return text.replacingOccurrences(
      of: #"(?i)(?:(?<![\w.+-])|\G)[\w.+-]++@[\w.-]+\.[a-z]{2,}"#, with: "[email]", options: .regularExpression
    )
    .replacingOccurrences(
      of: #"(?i)Bearer\s+\S+"#, with: "Bearer [redacted]", options: .regularExpression
    )
    .replacingOccurrences(
      of: #"(?i)([?&](?:token|key|password|secret)=)[^&\s]+"#, with: "$1[redacted]",
      options: .regularExpression)
  }
}
