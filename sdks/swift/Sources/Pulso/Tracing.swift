import Foundation

#if canImport(FoundationNetworking)
  import FoundationNetworking
#endif

// Metrics, app start, spans and traced requests.
extension Pulso {
  public func metric(_ name: String, _ value: Double, unit: String = "ms", attrs: Properties = [:])
  {
    record("perf", ["name": name, "value": value, "unit": unit, "attrs": attrs])
  }
  public func screenDuration(_ name: String, _ ms: Double) {
    if let name = route(name), ms > 0 { metric("screen.duration", ms, attrs: ["screen": name]) }
  }
  /// Record `app.start` once, as the root span of its own trace. It counts from the start of the process,
  /// or from the creation of the client when iOS prewarmed the app. Only cold starts are measured:
  /// background launches are not recorded. Create the client at launch.
  public func markAppReady() {
    guard !ready && enabled && performance else { return }
    ready = true
    let elapsed = (ProcessInfo.processInfo.systemUptime - launch) * 1000
    guard let start = appLaunch.start(elapsed: elapsed) else { return }
    record(
      "perf",
      [
        "name": "app.start", "value": start.value, "unit": "ms", "attrs": start.attrs,
        "traceId": Trace.id(16), "spanId": Trace.id(8), "status": "ok",
      ])
  }
  public func startSpan(_ name: String, attrs: Properties = [:]) -> () async -> Double {
    let span = SpanClock()
    return { await span.end(self, name, attrs) }
  }
  /// Start a span. Pass `parent` to nest it in the parent's trace; otherwise it starts a new trace.
  public nonisolated func beginSpan(
    _ name: String, attrs: Properties = [:], parent: PulsoSpan? = nil
  ) -> PulsoSpan {
    PulsoSpan(client: self, name: name, attrs: attrs, parent: parent)
  }
  /// Start a `screen.load` span. End it when the screen shows its content.
  public func startScreenLoad(_ screen: String, parent: PulsoSpan? = nil) -> PulsoSpan {
    let name = route(screen)
    return PulsoSpan(
      client: self, name: "screen.load", attrs: name.map { ["screen": $0] } ?? [:], parent: parent,
      record: name != nil)
  }
  /// Origins (`https://api.example.com`) whose requests get a `traceparent` header. Empty by default.
  public func setTracePropagationTargets(_ origins: [String]) {
    propagationTargets = Set(origins.compactMap { URL(string: $0).flatMap(Trace.origin) })
  }
  /// Start an `http.request` span for a request your code sends. Add `headers` to the request (or call
  /// `apply(to:)`) and `end(status:)` when it finishes. Only the host and route are recorded.
  public func startRequest(_ method: String, url: URL, parent: PulsoSpan? = nil) -> PulsoRequest {
    let (host, path) = Trace.normalize(url)
    let allowed =
      !closed && enabled && performance
      && Trace.origin(url).map(propagationTargets.contains) == true
    let span = PulsoSpan(
      client: self, name: "http.request",
      attrs: ["method": String(method.uppercased().prefix(16)), "host": host, "path": path],
      parent: parent, propagated: propagationTargets.isEmpty ? nil : allowed)
    return PulsoRequest(span: span, headers: allowed ? ["traceparent": span.traceparent] : [:])
  }
  func recordSpan(_ span: PulsoSpan, duration: Double, status: String, attrs: Properties) {
    var fields: Properties = [
      "name": span.name, "value": duration, "unit": "ms", "attrs": attrs,
      "traceId": span.traceId, "spanId": span.spanId, "status": status,
    ]
    fields["parentSpanId"] = span.parentSpanId
    fields["propagated"] = span.propagated
    record("perf", fields)
  }
  public func measure<T>(_ name: String, attrs: Properties = [:], _ action: () async throws -> T)
    async rethrows -> T
  {
    let start = ProcessInfo.processInfo.systemUptime
    defer { metric(name, (ProcessInfo.processInfo.systemUptime - start) * 1000, attrs: attrs) }
    return try await action()
  }
}

private actor SpanClock {
  let start = ProcessInfo.processInfo.systemUptime
  var duration: Double?
  func end(_ client: Pulso, _ name: String, _ attrs: Properties) async -> Double {
    if let duration { return duration }
    let elapsed = (ProcessInfo.processInfo.systemUptime - start) * 1000
    duration = elapsed
    await client.metric(name, elapsed, attrs: attrs)
    return elapsed
  }
}

/// A timed operation in a W3C trace. Create it with `beginSpan`, `startScreenLoad` or `startRequest`.
public actor PulsoSpan {
  public nonisolated let name: String, traceId: String, spanId: String
  public nonisolated let parentSpanId: String?
  /// `traceparent` header value for this span.
  public nonisolated var traceparent: String { "00-\(traceId)-\(spanId)-01" }
  nonisolated let client: Pulso
  /// Whether the request got a `traceparent`. Nil when the app lists no origin, or it is not a request.
  nonisolated let propagated: Bool?
  let start = ProcessInfo.processInfo.systemUptime, attrs: Properties, record: Bool
  private var duration: Double?
  init(
    client: Pulso, name: String, attrs: Properties, parent: PulsoSpan?, record: Bool = true,
    propagated: Bool? = nil
  ) {
    self.client = client
    self.name = name
    self.attrs = attrs
    self.record = record
    self.propagated = propagated
    traceId = parent?.traceId ?? Trace.id(16)
    spanId = Trace.id(8)
    parentSpanId = parent?.spanId
  }
  /// Start a span in the same trace whose parent is this span.
  public nonisolated func child(_ name: String, attrs: Properties = [:]) -> PulsoSpan {
    PulsoSpan(client: client, name: name, attrs: attrs, parent: self)
  }
  /// Record the span once and return its duration in milliseconds. `status` is "ok" or "error".
  @discardableResult
  public func end(status: String = "ok", attrs extra: Properties = [:]) async -> Double {
    if let duration { return duration }
    let elapsed = (ProcessInfo.processInfo.systemUptime - start) * 1000
    duration = elapsed
    if record {
      await client.recordSpan(
        self, duration: elapsed, status: status == "error" ? "error" : "ok",
        attrs: attrs.merging(extra) { _, v in v })
    }
    return elapsed
  }
}

/// An outgoing HTTP request measured as an `http.request` span.
public struct PulsoRequest: Sendable {
  public let span: PulsoSpan
  /// `traceparent` when the URL's origin is a propagation target and performance consent is granted.
  public let headers: [String: String]
  /// Add `headers` to a request without replacing a header the app already set.
  public func apply(to request: inout URLRequest) {
    for (name, value) in headers where request.value(forHTTPHeaderField: name) == nil {
      request.setValue(value, forHTTPHeaderField: name)
    }
  }
  /// Record the request with its HTTP status (0 for a network failure). 0 and 5xx mark an error.
  @discardableResult
  public func end(status: Int) async -> Double {
    await span.end(status: status == 0 || status >= 500 ? "error" : "ok", attrs: ["status": status])
  }
}

enum Trace {
  /// Random lowercase hex of `bytes` bytes, never all zeros.
  static func id(_ bytes: Int) -> String {
    var raw = (0..<bytes).map { _ in UInt8.random(in: 0...255) }
    if raw.allSatisfy({ $0 == 0 }) { raw[bytes - 1] = 1 }
    return raw.map { String(format: "%02x", $0) }.joined()
  }
  /// `scheme://host[:port]` of an http(s) URL, without default ports, as browsers define origins.
  static func origin(_ url: URL) -> String? {
    guard let scheme = url.scheme?.lowercased(), scheme == "https" || scheme == "http",
      let host = url.host?.lowercased(), !host.isEmpty
    else { return nil }
    let port = url.port.flatMap { ($0 == 443 && scheme == "https") || ($0 == 80 && scheme == "http") ? nil : $0 }
    // Without its brackets, the end of an IPv6 address reads like a port.
    return "\(scheme)://" + (host.contains(":") && !host.hasPrefix("[") ? "[\(host)]" : host) + (port.map { ":\($0)" } ?? "")
  }
  /// Host and route of a URL: no query or fragment, and identifier segments replaced by `:id`.
  static func normalize(_ url: URL) -> (host: String, path: String) {
    let pattern =
      #"^(?:\d+|[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}|[0-9a-fA-F]{16,}|[A-Za-z0-9_-]{24,})$"#
    let raw = URLComponents(url: url, resolvingAgainstBaseURL: false)?.percentEncodedPath ?? ""
    let path = raw.split(separator: "/", omittingEmptySubsequences: false).map {
      $0.range(of: pattern, options: .regularExpression) != nil ? ":id" : String($0)
    }.joined(separator: "/")
    var host = url.host ?? ""
    if let port = url.port { host += ":\(port)" }
    return (host, String(path.prefix(200)))
  }
}
