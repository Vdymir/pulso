import Foundation

/// Where an app open came from: the `utm_*` query parameters without their prefix.
public struct PulsoCampaign: Sendable, Equatable {
  public var source, medium, campaign, term, content: String?

  public init(
    source: String? = nil, medium: String? = nil, campaign: String? = nil, term: String? = nil,
    content: String? = nil
  ) {
    self.source = source
    self.medium = medium
    self.campaign = campaign
    self.term = term
    self.content = content
  }

  /// Reads the `utm_*` parameters of a deep or universal link. Only those values are kept, never the URL.
  /// Returns nil when the link has no source, medium or campaign.
  public init?(url: URL) {
    let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
    func value(_ name: String) -> String? { items.first { $0.name == "utm_" + name }?.value }
    self.init(
      source: value("source"), medium: value("medium"), campaign: value("campaign"),
      term: value("term"), content: value("content"))
    guard props != nil else { return nil }
  }

  /// The allowed fields, trimmed and cut to 100 characters. Values that look like a URL, query or email are dropped.
  /// Nil when source, medium and campaign are all missing.
  var props: [String: String]? {
    func clean(_ raw: String?) -> String? {
      guard let raw else { return nil }
      let value = String(raw.trimmingCharacters(in: .whitespacesAndNewlines).prefix(100))
        .trimmingCharacters(in: .whitespacesAndNewlines)
      guard !value.isEmpty, !value.contains("://"), !value.contains(where: { "@?&=".contains($0) })
      else { return nil }
      return value
    }
    var out: [String: String] = [:]
    for (key, raw) in [
      ("source", source), ("medium", medium), ("campaign", campaign), ("term", term),
      ("content", content),
    ] {
      if let value = clean(raw) { out[key] = value }
    }
    return (out["source"] ?? out["medium"] ?? out["campaign"]) == nil ? nil : out
  }
}
