import Foundation

#if canImport(FoundationNetworking)
  import FoundationNetworking
#endif

public typealias Properties = [String: Any]
public typealias Transport = @Sendable (URLRequest) async throws -> Data

public actor Pulso {
  private let endpoint: URL, key: String, namespace: String, platform: String, send: Transport
  private let store: UserDefaults
  private var events: [Properties] = [], flags: Properties = [:], user: String?, anonymous: String,
    session = UUID().uuidString
  private var started = Date(), enabled = true, flushing = false, timer: Task<Void, Never>?
  public init(
    publicKey: String, endpoint: URL, platform: String = Pulso.system, suite: String? = nil,
    transport: Transport? = nil
  ) throws {
    guard publicKey.hasPrefix("pk_"), let host = endpoint.host,
      endpoint.scheme == "https"
        || (endpoint.scheme == "http" && ["localhost", "127.0.0.1"].contains(host))
    else { throw URLError(.badURL) }
    key = publicKey
    self.endpoint = endpoint
    self.platform = platform
    let ns = "pulso." + publicKey
    namespace = ns
    let defaults = suite.flatMap(UserDefaults.init(suiteName:)) ?? .standard
    store = defaults
    let id = defaults.string(forKey: ns + ".anon") ?? UUID().uuidString
    anonymous = id
    defaults.set(id, forKey: ns + ".anon")
    if let data = defaults.data(forKey: ns + ".queue"),
      let saved = try? JSONSerialization.jsonObject(with: data) as? [Properties]
    {
      events = saved
    }
    send =
      transport ?? { request in
        let (data, response) = try await URLSession.shared.data(for: request)
        guard (response as? HTTPURLResponse)?.statusCode == 200 else {
          throw URLError(.badServerResponse)
        }
        return data
      }
  }
  public static var system: String {
    #if os(iOS)
      return "ios"
    #elseif os(macOS)
      return "macos"
    #elseif os(tvOS)
      return "tvos"
    #elseif os(watchOS)
      return "watchos"
    #else
      return "swift"
    #endif
  }
  private var context: Properties {
    var c: Properties = ["platform": platform]
    c["appVersion"] = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String
    return c
  }
  private func persist() {
    store.set(try? JSONSerialization.data(withJSONObject: events), forKey: namespace + ".queue")
  }
  private func schedule(_ delay: UInt64 = 5) {
    guard timer == nil, enabled, !events.isEmpty else { return }
    timer = Task { [weak self] in
      try? await Task.sleep(nanoseconds: delay * 1_000_000_000)
      if !Task.isCancelled { await self?.flush() }
    }
  }
  private var began = false
  private func record(_ kind: String, _ fields: Properties = [:]) {
    guard enabled else { return }
    if !began {
      began = true
      started = Date()
      record("session_start")
    }
    var e = fields
    e["id"] = UUID().uuidString
    e["ts"] = Int64(Date().timeIntervalSince1970 * 1000)
    e["kind"] = kind
    e["ctx"] = context
    e["userId"] = user
    e["sessionId"] = session
    e["anonymousId"] = anonymous
    guard JSONSerialization.isValidJSONObject(e),
      let data = try? JSONSerialization.data(withJSONObject: e), data.count <= 18_000
    else { return }
    events.append(e)
    if events.count > 500 { events.removeFirst() }
    persist()
    schedule()
  }
  private func post(_ route: String, _ body: Properties) async throws -> Properties {
    guard enabled,
      var url = URLComponents(
        url: endpoint.appendingPathComponent("v1/" + route), resolvingAgainstBaseURL: false)
    else { throw URLError(.cancelled) }
    url.queryItems = [URLQueryItem(name: "key", value: key)]
    guard let target = url.url else { throw URLError(.badURL) }
    var request = URLRequest(url: target, timeoutInterval: 15)
    request.httpMethod = "POST"
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.httpBody = try JSONSerialization.data(withJSONObject: body)
    let data = try await send(request)
    guard let result = try JSONSerialization.jsonObject(with: data) as? Properties else {
      throw URLError(.cannotParseResponse)
    }
    return result
  }
  public func flush() async {
    guard enabled, !flushing else { return }
    timer?.cancel()
    timer = nil
    flushing = true
    defer {
      flushing = false
      schedule(30)
    }
    while enabled && !events.isEmpty {
      let batch = Array(events.prefix(50))
      let metadata: Properties = [
        "name": "pulso-swift", "language": "swift", "version": "0.1.0", "protocol": 1,
      ]
      guard let response = try? await post("ingest", ["sdk": metadata, "events": batch]),
        let a = response["accepted"] as? Int, let r = response["rejected"] as? Int,
        a + r == batch.count
      else { return }
      let ids = Set(batch.compactMap { $0["id"] as? String })
      events.removeAll { ids.contains($0["id"] as? String ?? "") }
      persist()
    }
  }
  public func track(_ name: String, _ props: Properties = [:]) {
    record("track", ["name": name, "props": props])
  }
  public func screen(_ name: String) { record("screen", ["name": name]) }
  public func identify(_ id: String, traits: Properties = [:]) {
    if user != nil && user != id { reset() }
    user = id
    flags = [:]
    record("identify", ["traits": traits])
  }
  public func reset() {
    user = nil
    anonymous = UUID().uuidString
    store.set(anonymous, forKey: namespace + ".anon")
    session = UUID().uuidString
    began = false
    flags = [:]
  }
  public func setConsent(_ granted: Bool) {
    enabled = granted
    if !granted {
      timer?.cancel()
      timer = nil
      events = []
      persist()
      reset()
    }
  }
  public func linkRevenueCat(_ id: String) {
    record("alias", ["provider": "revenuecat", "externalId": id])
  }
  public func captureException(_ error: Error) {
    record(
      "error",
      [
        "type": String(describing: type(of: error)), "message": String(describing: error),
        "fatal": false,
      ])
  }
  public func metric(_ name: String, _ value: Double, unit: String = "ms") {
    record("perf", ["name": name, "value": value, "unit": unit])
  }
  public func background() async {
    if began {
      record("session_end", ["durationMs": max(0, Date().timeIntervalSince(started) * 1000)])
    }
    began = false
    session = UUID().uuidString
    await flush()
  }
  public func refreshFlags() async throws {
    var c = context
    c["anonymousId"] = anonymous
    c["userId"] = user
    let identity = anonymous
    let account = user
    let data = try await post("flags", ["context": c])
    if enabled && account == user && identity == anonymous {
      flags = data["flags"] as? Properties ?? [:]
    }
  }
  public func flag<T>(_ key: String, fallback: T) -> T { flags[key] as? T ?? fallback }
  public func experiment(_ key: String) -> String? {
    guard let value = flags[key] as? String else { return nil }
    track("experiment_exposure", ["experiment": key, "variant": value])
    return value
  }
  public func feedback(_ message: String, kind: String = "idea") async throws {
    var data: Properties = [
      "kind": kind, "message": message, "id": UUID().uuidString, "anonymousId": anonymous,
      "platform": platform,
    ]
    data["userId"] = user
    _ = try await post("feedback", data)
  }
  public var pending: Int { events.count }
}
