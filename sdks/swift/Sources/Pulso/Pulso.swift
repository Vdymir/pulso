import Foundation

#if canImport(FoundationNetworking)
  import FoundationNetworking
#endif

public typealias Properties = [String: Any]
/// Sends one request and returns the body of a 200 response. For any other status, throw
/// `URLError(.badServerResponse, userInfo: ["status": statusCode])` so that survey outcomes the server
/// rejects (4xx other than 408 and 429) are dropped instead of retried.
///
/// For a 429 or 503 you may add the `Retry-After` header as `userInfo["retryAfter"]`, either its text or an
/// `Int` of whole seconds: the client then sends nothing queued for that long, one hour at most.
public typealias Transport = @Sendable (URLRequest) async throws -> Data

public actor Pulso {
  private let endpoint: URL, key: String, namespace: String, platform: String, send: Transport
  let store: UserDefaults
  var diagnostics: AnyObject?
  private var events: [Properties] = [], flags: Properties = [:], user: String?, anonymous: String,
    session = UUID().uuidString
  private var started = Date(), enabled = true, flushing = false, timer: Task<Void, Never>?
  // The pause a `Retry-After` asked for, in memory only and measured in uptime.
  private var pausedUntil: TimeInterval = 0
  private var crashes = true, performance = true, closed = false, ready = false
  private var outbox: [Properties] = [], history: [Properties] = [], crumbs: [Properties] = []
  private var extras: Properties = [:], overrides: Properties = [:], sent = 0
  private var customer: String?, subscription: [String]?
  private let launch = ProcessInfo.processInfo.systemUptime
  private var observers: [UUID: @Sendable () -> Void] = [:]
  private let debug: Bool, excludeScreens: Set<String>, eventSampleRates: [String: Double]
  private let beforeSend: @Sendable (Properties) throws -> Bool
  private var exposures: [String: String] = [:]
  private var propagationTargets: Set<String> = []
  /// Whether this key had stored state (an anonymous ID) before this process created the client.
  private let preexisting: Bool
  private var launched = false
  var autocapture: AutocaptureSession?
  var lastAutoScreen: String?
  // Surveys: an in-memory cache, one fetch at a time, a persisted outbox of outcomes and the persisted IDs
  // of surveys completed or dismissed on this device.
  private var surveyCache: [PulsoSurvey] = [], surveysAt: Date?, surveysFailedAt: Date?
  private var surveyFetch: Task<Void, Never>?, surveyFetchEpoch = 0, surveyEpoch = 0
  private var surveyOutbox: [Properties] = [], surveysDone: Set<String> = []
  private var surveysTriggered: Set<String> = []
  private var surveyListeners: [UUID: @Sendable (PulsoSurvey) -> Void] = [:]
  static let surveyTTL: TimeInterval = 300
  private func route(_ name: String) -> String? {
    guard !excludeScreens.contains(name) else { return nil }
    let clean = String(name.prefix { $0 != "?" && $0 != "#" }).replacingOccurrences(
      of: #"(^|/)(?:[0-9]+|[a-fA-F0-9-]{32,36})(?=/|$)"#, with: "$1[id]",
      options: .regularExpression)
    return clean.isEmpty || excludeScreens.contains(clean) ? nil : clean
  }
  private func redact(_ value: Any, key: String = "") -> Any {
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
    return text.replacingOccurrences(
      of: #"(?i)[\w.+-]+@[\w.-]+\.[a-z]{2,}"#, with: "[email]", options: .regularExpression
    )
    .replacingOccurrences(
      of: #"(?i)Bearer\s+\S+"#, with: "Bearer [redacted]", options: .regularExpression
    )
    .replacingOccurrences(
      of: #"(?i)([?&](?:token|key|password|secret)=)[^&\s]+"#, with: "$1[redacted]",
      options: .regularExpression)
  }
  public init(
    publicKey: String, endpoint: URL, platform: String = Pulso.system, suite: String? = nil,
    debug: Bool = false, excludeScreens: Set<String> = [], eventSampleRates: [String: Double] = [:],
    beforeSend: @escaping @Sendable (Properties) throws -> Bool = { _ in true },
    transport: Transport? = nil
  ) throws {
    guard publicKey.hasPrefix("pk_"), let host = endpoint.host,
      endpoint.scheme == "https"
        || (endpoint.scheme == "http" && ["localhost", "127.0.0.1"].contains(host))
    else { throw URLError(.badURL) }
    self.debug = debug
    self.excludeScreens = excludeScreens
    self.eventSampleRates = eventSampleRates
    self.beforeSend = beforeSend
    key = publicKey
    self.endpoint = endpoint
    self.platform = platform
    let ns = "pulso." + publicKey
    namespace = ns
    let defaults = suite.flatMap(UserDefaults.init(suiteName:)) ?? .standard
    store = defaults
    preexisting = defaults.string(forKey: ns + ".anon") != nil
    let id = defaults.string(forKey: ns + ".anon") ?? UUID().uuidString
    anonymous = id
    defaults.set(id, forKey: ns + ".anon")
    if let data = defaults.data(forKey: ns + ".queue"),
      let saved = try? JSONSerialization.jsonObject(with: data) as? [Properties]
    {
      events = saved
    }
    let mask = defaults.object(forKey: ns + ".consent") as? Int ?? 7
    enabled = mask & 1 != 0
    crashes = mask & 2 != 0
    performance = mask & 4 != 0
    if enabled, let data = defaults.data(forKey: ns + ".feedback"),
      let saved = try? JSONSerialization.jsonObject(with: data) as? [Properties]
    {
      outbox = saved
    }
    if enabled, let data = defaults.data(forKey: ns + ".surveyOutbox"),
      let saved = try? JSONSerialization.jsonObject(with: data) as? [Properties]
    {
      surveyOutbox = saved
    }
    surveysDone = Set(defaults.stringArray(forKey: ns + ".surveysDone") ?? [])
    let analytics = enabled
    let errors = crashes
    let perf = performance
    events.removeAll {
      $0["kind"] as? String == "error"
        ? !errors : !analytics || ($0["kind"] as? String == "perf" && !perf)
    }
    send =
      transport ?? { request in
        let (data, response) = try await URLSession.shared.data(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard status == 200 else {
          var info: [String: Any] = ["status": status]
          info["retryAfter"] = (response as? HTTPURLResponse)?.value(forHTTPHeaderField: "Retry-After")
          throw URLError(.badServerResponse, userInfo: info)
        }
        return data
      }
    Task { [weak self] in await self?.schedule() }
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
  private var appVersion: String? {
    Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String
  }
  private var context: Properties {
    var c: Properties = ["platform": platform]
    c["appVersion"] = appVersion
    c["buildNumber"] = Bundle.main.infoDictionary?["CFBundleVersion"] as? String
    return c
  }
  private func persist() {
    store.set(try? JSONSerialization.data(withJSONObject: outbox), forKey: namespace + ".feedback")
    store.set(try? JSONSerialization.data(withJSONObject: events), forKey: namespace + ".queue")
  }
  private func persistSurveys() {
    store.set(
      try? JSONSerialization.data(withJSONObject: surveyOutbox), forKey: namespace + ".surveyOutbox")
    store.set(surveysDone.sorted(), forKey: namespace + ".surveysDone")
  }
  private func schedule(_ delay: Double? = nil) {
    guard timer == nil, !closed, !events.isEmpty || !outbox.isEmpty || !surveyOutbox.isEmpty else {
      return
    }
    let pause = pauseLeft
    let wait = pause > 0 ? pause : delay ?? flushDelay
    timer = Task { [weak self] in
      try? await Task.sleep(nanoseconds: UInt64((wait * 1_000_000_000).rounded(.up)))
      if !Task.isCancelled { await self?.timerFired() }
    }
  }
  private func timerFired() async {
    guard !Task.isCancelled else { return }
    // `flush` cancels the pending timer: forget this one first, or it would cancel its own requests.
    timer = nil
    await flush()
  }
  private var pauseLeft: TimeInterval { max(0, pausedUntil - ProcessInfo.processInfo.systemUptime) }
  /// Seconds between the first queued item and its upload.
  private var flushDelay: Double = 5
  /// Shorten the wait before an upload (tests).
  func setFlushDelay(_ seconds: Double) { flushDelay = seconds }
  /// Let `seconds` of the pause go by (tests).
  func elapsePause(_ seconds: TimeInterval) { pausedUntil -= seconds }
  /// Honor the `Retry-After` of a throttled upload: whole seconds, one hour at most.
  private func throttle(_ error: Error) {
    guard let info = (error as? URLError)?.userInfo, let status = info["status"] as? Int,
      status == 429 || status == 503
    else { return }
    var seconds: Double?
    if let number = info["retryAfter"] as? Int {
      seconds = Double(number)
    } else if let text = (info["retryAfter"] as? String)?.trimmingCharacters(in: .whitespaces),
      !text.isEmpty, text.allSatisfy({ "0123456789".contains($0) })
    {
      seconds = Double(text)
    }
    guard let seconds, seconds > 0 else { return }
    pausedUntil = max(pausedUntil, ProcessInfo.processInfo.systemUptime + min(seconds, 3600))
    // A timer created while this request was in flight does not know about the pause: `flush` sets another.
    timer?.cancel()
    timer = nil
  }
  private var began = false
  private func record(_ kind: String, _ fields: Properties = [:], native: Bool = false) {
    guard !closed, kind == "error" ? crashes : enabled && (kind != "perf" || performance) else {
      return
    }
    // Reports of an earlier process never belong to the current session.
    let detached = native || !enabled || fields["fatal"] as? Bool == true
    if !began && !detached {
      began = true
      started = Date()
      record("session_start")
    }
    var e = fields
    e["id"] = UUID().uuidString
    e["ts"] = fields["ts"] ?? Int64(Date().timeIntervalSince1970 * 1000)
    e["kind"] = kind
    e["ctx"] = fields["ctx"] ?? context
    if !detached {
      if kind == "error" { e["breadcrumbs"] = crumbs }
      e["userId"] = user
      e["sessionId"] = session
      e["anonymousId"] = anonymous
    }
    guard (try? beforeSend(e)) == true, JSONSerialization.isValidJSONObject(e),
      let data = try? JSONSerialization.data(withJSONObject: e), data.count <= 18_000
    else { return }
    guard let snapshot = try? JSONSerialization.jsonObject(with: data) as? Properties else {
      return
    }
    guard let filtered = redact(snapshot) as? Properties else { return }
    if debug || kind == "error" { history.append(filtered) }
    if history.count > 50 { history.removeFirst() }
    events.append(filtered)
    if events.count > 500 { events.removeFirst() }
    persist()
    schedule()
    if kind == "track", let name = fields["name"] as? String { surveyTrigger(name) }
  }
  private func post(_ route: String, _ body: Properties) async throws -> Properties {
    guard !closed, enabled || (crashes && route == "ingest"),
      var url = URLComponents(
        url: endpoint.appendingPathComponent("v1/" + route), resolvingAgainstBaseURL: false)
    else { throw URLError(.cancelled) }
    url.queryItems = [URLQueryItem(name: "key", value: key)]
    guard let target = url.url else { throw URLError(.badURL) }
    var request = URLRequest(url: target, timeoutInterval: 15)
    request.httpMethod = "POST"
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.httpBody = try JSONSerialization.data(withJSONObject: body)
    let data: Data
    do {
      data = try await send(request)
    } catch {
      // Flags and surveys are not limited, so they never start a pause.
      if ["ingest", "feedback", "surveys/responses"].contains(route) { throttle(error) }
      throw error
    }
    guard let result = try JSONSerialization.jsonObject(with: data) as? Properties else {
      throw URLError(.cannotParseResponse)
    }
    return result
  }
  public func flush() async {
    guard !closed, !flushing else { return }
    timer?.cancel()
    timer = nil
    // While paused nothing queued is sent. The remainder is passed on: it may run out before `schedule` reads it.
    let pause = pauseLeft
    if pause > 0 { return schedule(pause) }
    flushing = true
    defer {
      flushing = false
      schedule(30)
    }
    while !closed && (enabled || crashes) && !events.isEmpty {
      let batch = Array(events.prefix(50))
      let metadata: Properties = [
        "name": "pulso-swift", "language": "swift", "version": "0.9.0", "protocol": 1,
      ]
      guard let response = try? await post("ingest", ["sdk": metadata, "events": batch]),
        let a = response["accepted"] as? Int, let r = response["rejected"] as? Int,
        a >= 0, a <= batch.count, r == batch.count - a
      else { return }
      sent += a
      let ids = Set(batch.compactMap { $0["id"] as? String })
      events.removeAll { ids.contains($0["id"] as? String ?? "") }
      persist()
    }
    while enabled && !closed, let item = surveyOutbox.first, let id = item["id"] as? String {
      do {
        guard try await post("surveys/responses", item)["accepted"] as? Bool == true else { return }
      } catch {
        // Retry network errors, 408, 429 and 5xx later with the same ID; drop what the server rejected.
        guard let status = (error as? URLError)?.userInfo["status"] as? Int,
          (400..<500).contains(status), status != 408, status != 429
        else { return }
      }
      surveyOutbox.removeAll { $0["id"] as? String == id }
      persistSurveys()
    }
    while enabled && !closed, let item = outbox.first, let id = item["id"] as? String {
      guard let result = try? await post("feedback", item), result["id"] as? String == id else {
        return
      }
      outbox.removeAll { $0["id"] as? String == id }
      persist()
    }
  }
  public func track(_ name: String, _ props: Properties = [:]) {
    guard Double.random(in: 0..<1) < (eventSampleRates[name] ?? 1) else { return }
    record("track", ["name": name, "props": extras.merging(props) { _, v in v }])
  }
  public func screen(_ name: String, _ props: Properties = [:]) {
    guard let name = route(name) else { return }
    record("screen", ["name": name, "props": extras.merging(props) { _, v in v }])
  }
  public func identify(_ id: String, traits: Properties = [:]) {
    guard enabled && !closed else { return }
    if user != nil && user != id { reset() }
    user = id
    flags = [:]
    exposures = [:]
    overrides = [:]
    dropSurveys()
    notify()
    record("identify", ["traits": traits])
  }
  public func reset() {
    extras = [:]
    overrides = [:]
    history = []
    crumbs = []
    customer = nil
    subscription = nil
    user = nil
    anonymous = UUID().uuidString
    store.set(anonymous, forKey: namespace + ".anon")
    session = UUID().uuidString
    began = false
    flags = [:]
    exposures = [:]
    overrides = [:]
    dropSurveys()
    surveysDone = []
    persistSurveys()
    notify()
  }
  public func setConsent(_ granted: Bool) {
    configureConsent(analytics: granted, crashes: granted, performance: granted)
  }
  public func configureConsent(
    analytics: Bool? = nil, crashes: Bool? = nil, performance: Bool? = nil
  ) {
    guard !closed else { return }
    enabled = analytics ?? enabled
    self.crashes = crashes ?? self.crashes
    self.performance = performance ?? self.performance
    store.set(
      (enabled ? 1 : 0) | (self.crashes ? 2 : 0) | (self.performance ? 4 : 0),
      forKey: namespace + ".consent")
    let allow = enabled
    let errors = self.crashes
    let perf = self.performance
    events.removeAll {
      $0["kind"] as? String == "error"
        ? !errors : !allow || ($0["kind"] as? String == "perf" && !perf)
    }
    history = []
    crumbs = []
    if !enabled {
      events.removeAll { $0["sessionId"] != nil }
      outbox = []
      surveyOutbox = []
      reset()
    }
    persist()
    notify()
  }
  public var consent: [String: Bool] {
    ["analytics": enabled, "crashes": crashes, "performance": enabled && performance]
  }
  public var anonymousId: String? { enabled ? anonymous : nil }
  public var sessionId: String { session }
  public func setSuperProperties(_ props: Properties) {
    if enabled { extras.merge(props) { _, v in v } }
  }
  public func close() {
    closed = true
    stopNativeCrashes()
    stopAutocapture()
    timer?.cancel()
    observers.removeAll()
    surveyListeners.removeAll()
  }
  public func subscribe(_ callback: @escaping @Sendable () -> Void) -> UUID {
    let token = UUID()
    observers[token] = callback
    return token
  }
  public func unsubscribe(_ token: UUID) { observers[token] = nil }
  private func notify() { for observer in observers.values { observer() } }
  public func inspect() -> Properties {
    [
      "session": session, "user": user ?? NSNull() as Any, "pending": pending, "sent": sent,
      "events": debug ? history : [],
    ]
  }
  public func clearInspector() { history = [] }
  public var recentErrors: [Properties] { history.filter { $0["kind"] as? String == "error" } }
  public func addBreadcrumb(_ category: String, _ message: String, data: Properties = [:]) {
    guard enabled && crashes && JSONSerialization.isValidJSONObject(data) else { return }
    crumbs.append([
      "ts": Int64(Date().timeIntervalSince1970 * 1000), "category": String(category.prefix(40)),
      "message": String(message.prefix(300)), "data": data,
    ])
    if crumbs.count > 20 { crumbs.removeFirst() }
  }
  public func captureMessage(_ message: String) {
    record("error", ["type": "Message", "message": String(message.prefix(4000)), "fatal": false])
  }
  /// Record a crash or hang the operating system reported for an earlier process, detached from the
  /// current session. `version` and `build` name the build that produced it.
  public func captureNativeCrash(
    _ type: String, ts: Int64, stack: String? = nil, version: String? = nil,
    message: String = "Native crash", fatal: Bool = true, build: String? = nil
  ) {
    guard ts > 0 else { return }
    var ctx: Properties = ["platform": platform]
    ctx["appVersion"] = version
    ctx["buildNumber"] = build
    var fields: Properties = [
      "type": String(type.prefix(200)), "message": String(message.prefix(4000)), "fatal": fatal,
      "handled": false, "ts": ts, "ctx": ctx, "tags": ["source": "native"],
    ]
    fields["stack"] = stack.map { String($0.prefix(10000)) }
    record("error", fields, native: true)
  }
  /// Forward crash reports newer than the last forwarded one. Returns how many were recorded.
  @discardableResult
  public func captureNativeCrashes(_ reports: [NativeCrash]) -> Int {
    guard crashes, !closed else { return 0 }
    let cursor = "pulso.nativeCursor." + key
    let last = (store.object(forKey: cursor) as? NSNumber)?.int64Value ?? 0
    let fresh = reports.filter { $0.ts > last }
    for report in fresh {
      captureNativeCrash(
        report.type, ts: report.ts, stack: report.stack, version: report.version,
        message: report.message, fatal: report.fatal, build: report.build)
    }
    if let newest = fresh.map(\.ts).max() { store.set(NSNumber(value: newest), forKey: cursor) }
    return fresh.count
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
  public func metric(_ name: String, _ value: Double, unit: String = "ms", attrs: Properties = [:])
  {
    record("perf", ["name": name, "value": value, "unit": unit, "attrs": attrs])
  }
  public func screenDuration(_ name: String, _ ms: Double) {
    if let name = route(name), ms > 0 { metric("screen.duration", ms, attrs: ["screen": name]) }
  }
  /// Record `app.start` once, as the root span of its own trace. Only cold starts are measured.
  public func markAppReady() {
    guard !ready && enabled && performance else { return }
    ready = true
    record(
      "perf",
      [
        "name": "app.start", "value": (ProcessInfo.processInfo.systemUptime - launch) * 1000,
        "unit": "ms", "attrs": ["type": "cold"], "traceId": Trace.id(16), "spanId": Trace.id(8),
        "status": "ok",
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
    let span = PulsoSpan(
      client: self, name: "http.request",
      attrs: ["method": String(method.uppercased().prefix(16)), "host": host, "path": path],
      parent: parent)
    let allowed =
      !closed && enabled && performance
      && Trace.origin(url).map(propagationTargets.contains) == true
    return PulsoRequest(span: span, headers: allowed ? ["traceparent": span.traceparent] : [:])
  }
  func recordSpan(_ span: PulsoSpan, duration: Double, status: String, attrs: Properties) {
    var fields: Properties = [
      "name": span.name, "value": duration, "unit": "ms", "attrs": attrs,
      "traceId": span.traceId, "spanId": span.spanId, "status": status,
    ]
    fields["parentSpanId"] = span.parentSpanId
    record("perf", fields)
  }
  public func measure<T>(_ name: String, attrs: Properties = [:], _ action: () async throws -> T)
    async rethrows -> T
  {
    let start = ProcessInfo.processInfo.systemUptime
    defer { metric(name, (ProcessInfo.processInfo.systemUptime - start) * 1000, attrs: attrs) }
    return try await action()
  }
  public func background() async {
    if began {
      record("session_end", ["durationMs": max(0, Date().timeIntervalSince(started) * 1000)])
    }
    began = false
    session = UUID().uuidString
    exposures = [:]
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
      notify()
    }
  }
  public func flag<T>(_ key: String, fallback: T) -> T {
    (overrides[key] ?? flags[key]) as? T ?? fallback
  }
  public var allFlags: Properties { flags.merging(overrides) { _, v in v } }
  public func simulateFlag(_ key: String, value: Any? = nil) {
    guard debug else { return }
    overrides[key] = value
    notify()
  }
  public func experiment(_ key: String) -> String? {
    guard overrides[key] == nil, let value = flags[key] as? String else { return nil }
    if exposures[key] == value { return value }
    exposures[key] = value
    track("experiment_exposure", ["experiment": key, "variant": value])
    return value
  }
  /// Records where this app open came from as a `campaign_open` event with only the campaign fields.
  /// Does nothing without analytics consent or when source, medium and campaign are all missing.
  public func trackCampaign(_ campaign: PulsoCampaign) {
    guard let props = campaign.props else { return }
    record("track", ["name": "campaign_open", "props": props])
  }
  /// Record a reserved lifecycle event with only its own props: no super properties.
  func trackReserved(_ name: String, _ props: Properties) {
    guard Double.random(in: 0..<1) < (eventSampleRates[name] ?? 1) else { return }
    record("track", ["name": name, "props": props])
  }
  /// Once per launch: `app_installed` or `app_updated` when the stored version and build differ from
  /// these, then the cold `app_opened`. Detection is skipped when the version is unknown.
  func recordLaunch(version: String?, build: String?) {
    guard !launched, !closed else { return }
    launched = true
    if let version {
      let versionKey = namespace + ".appVersion"
      let buildKey = namespace + ".appBuild"
      let previous = store.string(forKey: versionKey)
      let previousBuild = store.string(forKey: buildKey)
      var props: Properties = ["version": String(version.prefix(100))]
      props["build"] = build.map { String($0.prefix(100)) }
      if let previous {
        if previous != version || previousBuild != build {
          props["previousVersion"] = String(previous.prefix(100))
          props["previousBuild"] = previousBuild.map { String($0.prefix(100)) }
          trackReserved("app_updated", props)
        }
      } else if !preexisting {
        // Without a stored anonymous ID this is the first launch with Pulso, not an SDK upgrade.
        trackReserved("app_installed", props)
      }
      store.set(version, forKey: versionKey)
      if let build { store.set(build, forKey: buildKey) } else { store.removeObject(forKey: buildKey) }
    }
    trackReserved("app_opened", ["fromBackground": false])
  }
  public var pendingFeedback: Int { outbox.count }
  /// Survey outcomes waiting to be sent.
  public var pendingSurveyResponses: Int { surveyOutbox.count }
  /// Surveys this person may see now, without those completed or dismissed on this device. Uses a cache
  /// of up to 5 minutes. Empty without analytics consent or after `close()`.
  public func surveys() async -> [PulsoSurvey] {
    guard enabled && !closed else { return [] }
    if !surveysFresh { await loadSurveys() }
    return eligibleSurveys
  }
  /// Call `handler` with the first eligible survey whose trigger is an event this client records. Each
  /// survey fires at most once per process, only with analytics consent. Keep the token to remove it.
  public func onSurvey(_ handler: @escaping @Sendable (PulsoSurvey) -> Void) -> UUID {
    let token = UUID()
    if !closed { surveyListeners[token] = handler }
    return token
  }
  public func removeSurveyListener(_ token: UUID) { surveyListeners[token] = nil }
  /// Record that the app displayed the survey. It is still offered later.
  public func surveyShown(_ id: String) async { await surveyOutcome(id, "shown") }
  /// Record that the person closed the survey without finishing it. It is never offered again.
  public func dismissSurvey(_ id: String) async { await surveyOutcome(id, "dismissed") }
  /// Record the answers, keyed by question ID. The survey is never offered again.
  public func completeSurvey(_ id: String, answers: [String: PulsoSurveyAnswer]) async {
    await surveyOutcome(id, "completed", answers: answers)
  }
  /// Treat the cached surveys as stale (tests).
  func expireSurveyCache() { surveysAt = nil }
  private var surveysFresh: Bool {
    surveysAt.map { Date().timeIntervalSince($0) < Self.surveyTTL } ?? false
  }
  private var eligibleSurveys: [PulsoSurvey] {
    enabled && !closed ? surveyCache.filter { !surveysDone.contains($0.id) } : []
  }
  private func dropSurveys() {
    surveyEpoch += 1
    surveyCache = []
    surveysAt = nil
    surveysFailedAt = nil
  }
  private func loadSurveys() async {
    if let running = surveyFetch, surveyFetchEpoch == surveyEpoch { return await running.value }
    let epoch = surveyEpoch
    let task = Task { await self.fetchSurveys(epoch) }
    surveyFetch = task
    surveyFetchEpoch = epoch
    await task.value
  }
  private func fetchSurveys(_ epoch: Int) async {
    defer { if surveyFetchEpoch == epoch { surveyFetch = nil } }
    var body: Properties = ["platform": platform, "anonymousId": anonymous]
    body["appVersion"] = appVersion
    body["userId"] = user
    do {
      guard let list = try await post("surveys", body)["surveys"] as? [Any] else {
        throw URLError(.cannotParseResponse)
      }
      guard epoch == surveyEpoch && enabled && !closed else { return }
      surveyCache = list.compactMap { ($0 as? Properties).flatMap(PulsoSurvey.init(json:)) }
      surveysAt = Date()
      surveysFailedAt = nil
    } catch {
      // Keep the previous cache.
      if epoch == surveyEpoch { surveysFailedAt = Date() }
    }
  }
  private func surveyTrigger(_ name: String) {
    guard enabled && !closed && !surveyListeners.isEmpty else { return }
    Task { await self.fireSurvey(name) }
  }
  private func fireSurvey(_ name: String) async {
    guard enabled && !closed && !surveyListeners.isEmpty else { return }
    // After a failed fetch, events wait a minute before fetching again, so offline apps don't retry
    // on every event. The previous cache still answers.
    let backoff = surveysFailedAt.map { Date().timeIntervalSince($0) < 60 } ?? false
    if !surveysFresh && (!backoff || surveyFetch != nil) { await loadSurveys() }
    guard enabled && !closed,
      let survey = eligibleSurveys.first(where: {
        $0.trigger == name && !surveysTriggered.contains($0.id)
      })
    else { return }
    surveysTriggered.insert(survey.id)
    for listener in surveyListeners.values { listener(survey) }
  }
  private func surveyOutcome(
    _ id: String, _ kind: String, answers: [String: PulsoSurveyAnswer]? = nil
  ) async {
    guard enabled && !closed && !id.isEmpty && id.utf16.count <= 100 else { return }
    var item: Properties = [
      "id": UUID().uuidString, "surveyId": id, "kind": kind,
      "ts": Int64(Date().timeIntervalSince1970 * 1000), "platform": platform,
      "anonymousId": anonymous, "sessionId": session,
    ]
    item["appVersion"] = appVersion
    item["userId"] = user
    item["answers"] = answers?.mapValues(\.json)
    // Completed and dismissed surveys are never offered again, even before the server knows.
    if kind != "shown" { surveysDone.insert(id) }
    surveyOutbox.append(item)
    if surveyOutbox.count > 50 { surveyOutbox.removeFirst() }
    persistSurveys()
    await flush()
  }
  public func feedback(
    _ message: String, kind: String = "idea", email: String? = nil, screenshot: String? = nil,
    metadata: Properties = [:]
  ) async throws {
    guard enabled && !closed else { throw URLError(.cancelled) }
    guard !message.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
      message.utf16.count <= 10000,
      ["bug", "idea", "other"].contains(kind), (email?.utf16.count ?? 0) <= 200,
      (screenshot?.utf16.count ?? 0) <= 8_000_000,
      JSONSerialization.isValidJSONObject(metadata)
    else { throw URLError(.badURL) }
    var item: Properties = [
      "kind": kind, "message": message, "id": UUID().uuidString, "anonymousId": anonymous,
      "platform": platform, "sessionId": session, "metadata": redact(metadata),
    ]
    item["userId"] = user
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
  public func updateSubscription(_ id: String, active: [String], entitlement: String? = nil) {
    guard enabled else { return }
    if customer != id {
      linkRevenueCat(id)
      customer = id
      subscription = nil
    }
    let keys = Set(active).sorted()
    let premium = entitlement.map { active.contains($0) } ?? !active.isEmpty
    setSuperProperties(["premium": premium])
    let signature = [String(premium)] + keys
    if subscription != signature {
      track(
        subscription == nil ? "subscription_status" : "subscription_changed", ["entitlements": keys]
      )
    }
    subscription = signature
  }
  public func commerce<T>(
    _ kind: String, product: String? = nil,
    cancelled: (Error) -> Bool = { $0 is CancellationError }, action: () async throws -> T
  ) async rethrows -> T {
    var props: Properties = [:]
    props["product"] = product
    track(kind == "paywall" ? "paywall_viewed" : kind + "_started", props)
    defer { if kind == "paywall" { track("paywall_closed") } }
    do {
      let result = try await action()
      if kind != "paywall" { track(kind + "_completed", props) }
      return result
    } catch {
      track(kind + (cancelled(error) ? "_cancelled" : "_failed"), props)
      throw error
    }
  }
  public var pending: Int { events.count }
  var isClosed: Bool { closed }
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
  private let start = ProcessInfo.processInfo.systemUptime, attrs: Properties, record: Bool
  private var duration: Double?
  init(client: Pulso, name: String, attrs: Properties, parent: PulsoSpan?, record: Bool = true) {
    self.client = client
    self.name = name
    self.attrs = attrs
    self.record = record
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
    return "\(scheme)://\(host)" + (port.map { ":\($0)" } ?? "")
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
