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
  let endpoint: URL, key: String, namespace: String, platform: String, send: Transport,
    responseSend: ResponseTransport
  let store: UserDefaults
  var diagnostics: AnyObject?
  var configState: ConfigState?
  var events: [Properties] = [], flags: Properties = [:], user: String?, anonymous: String,
    session = UUID().uuidString
  var started = Date(), flushing = false, timer: Task<Void, Never>?
  // The pause a `Retry-After` asked for, in memory only and measured in uptime.
  private var pausedUntil: TimeInterval = 0
  var access: Access
  var enabled: Bool { access.analytics }
  var crashes: Bool { access.crashes }
  var performance: Bool { access.performance }
  var closed = false, ready = false
  var outbox: [Properties] = [], history: [Properties] = [], crumbs: [Properties] = []
  private var extras: Properties = [:], overrides: Properties = [:], sent = 0
  var customer: String?, subscription: [String]?
  let launch = ProcessInfo.processInfo.systemUptime
  var appLaunch = AppLaunch.current()
  private var observers: [UUID: @Sendable () -> Void] = [:]
  let debug: Bool, excludeScreens: Set<String>, eventSampleRates: [String: Double]
  private let deployment: PulsoDeployment
  private let beforeSend: @Sendable (Properties) throws -> Bool
  private var exposures: [String: String] = [:]
  var propagationTargets: Set<String> = []
  /// Whether this key had stored state (an anonymous ID) before this process created the client.
  private let preexisting: Bool
  private var launched = false
  var autocapture: AutocaptureSession?
  var lastAutoScreen: String?
  // Surveys: an in-memory cache, one fetch at a time, a persisted outbox of outcomes and the persisted IDs
  // of surveys completed or dismissed on this device.
  var surveyCache: [PulsoSurvey] = [], surveysAt: Date?, surveysFailedAt: Date?
  var surveyFetch: Task<Void, Never>?, surveyFetchEpoch = 0, surveyEpoch = 0
  var surveyOutbox: [Properties] = [], surveysDone: Set<String> = []
  var surveysTriggered: Set<String> = []
  var surveyListeners: [UUID: @Sendable (PulsoSurvey) -> Void] = [:]
  static let surveyTTL: TimeInterval = 300
  public init(
    publicKey: String, endpoint: URL, platform: String = Pulso.system, suite: String? = nil,
    debug: Bool = false, excludeScreens: Set<String> = [], eventSampleRates: [String: Double] = [:],
    modules: Set<PulsoModule> = Set(PulsoModule.allCases),
    deployment: PulsoDeployment = PulsoDeployment(),
    config: PulsoConfig? = nil,
    beforeSend: @escaping @Sendable (Properties) throws -> Bool = { _ in true },
    transport: Transport? = nil, responseTransport: ResponseTransport? = nil
  ) throws {
    guard publicKey.hasPrefix("pk_"), let host = endpoint.host,
      endpoint.scheme == "https"
        || (endpoint.scheme == "http" && ["localhost", "127.0.0.1"].contains(host))
    else { throw URLError(.badURL) }
    self.debug = debug
    self.excludeScreens = excludeScreens
    self.eventSampleRates = eventSampleRates
    self.beforeSend = beforeSend
    self.deployment = deployment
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
    let access = Access(
      modules: modules, granted: defaults.object(forKey: ns + ".consent") as? Int ?? 7)
    self.access = access
    if access.feedback, let data = defaults.data(forKey: ns + ".feedback"),
      let saved = try? JSONSerialization.jsonObject(with: data) as? [Properties]
    {
      outbox = saved
    }
    if access.surveys, let data = defaults.data(forKey: ns + ".surveyOutbox"),
      let saved = try? JSONSerialization.jsonObject(with: data) as? [Properties]
    {
      surveyOutbox = saved
    }
    surveysDone = Set(defaults.stringArray(forKey: ns + ".surveysDone") ?? [])
    events.removeAll { !access.allows(kind: $0["kind"] as? String) }
    let transports = makeTransports(transport, responseTransport)
    send = transports.0
    responseSend = transports.1
    if let config {
      configState = makeConfigState(
        options: config, endpoint: endpoint, publicKey: publicKey, namespace: ns, store: defaults)
    }
    if var state = configState {
      state.startup = Task { [weak self] in
        guard let self else { return }
        await self.startConfig()
      }
      configState = state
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
  var appVersion: String? {
    Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String
  }
  private var context: Properties {
    var c = deployment.context
    c["platform"] = platform
    c["appVersion"] = appVersion
    c["buildNumber"] = Bundle.main.infoDictionary?["CFBundleVersion"] as? String
    return c
  }
  func persist() {
    store.set(try? JSONSerialization.data(withJSONObject: outbox), forKey: namespace + ".feedback")
    persistEvents()
  }
  private func persistEvents() {
    store.set(try? encoded.array(events), forKey: namespace + ".queue")
  }
  func persistSurveys() {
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
  private var began = false, encoded = EncodedEvents()
  func record(_ kind: String, _ fields: Properties = [:], native: Bool = false) {
    guard !closed, access.allows(kind: kind) else { return }
    // Reports of an earlier process never belong to the current session.
    let detached = native || fields["fatal"] as? Bool == true
    if !began && !detached && enabled {
      began = true
      started = Date()
      record("session_start")
    }
    var e = fields
    e["id"] = UUID().uuidString
    e["ts"] = fields["ts"] ?? Int64(Date().timeIntervalSince1970 * 1000)
    e["kind"] = kind
    e["ctx"] = fields["ctx"] ?? context
    if !detached && access.identity {
      if kind == "error" { e["breadcrumbs"] = crumbs }
      e["userId"] = user
      e["sessionId"] = enabled ? session : nil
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
    persistEvents()
    schedule()
    if kind == "track", let name = fields["name"] as? String { surveyTrigger(name) }
  }
  func post(_ route: String, _ body: Properties) async throws -> Properties {
    guard !closed, access.allows(route: route),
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
        "name": "pulso-swift", "language": "swift", "version": "0.15.0", "protocol": 1,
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
    while access.surveys && !closed, let item = surveyOutbox.first, let id = item["id"] as? String {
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
    while access.feedback && !closed, let item = outbox.first, let id = item["id"] as? String {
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
    guard access.identity && !closed else { return }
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
    access.grant(analytics: analytics, crashes: crashes, performance: performance)
    store.set(access.granted, forKey: namespace + ".consent")
    let allowed = access
    events.removeAll { !allowed.allows(kind: $0["kind"] as? String) }
    history = []
    crumbs = []
    if !access.identity {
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
  public var anonymousId: String? { access.identity ? anonymous : nil }
  public var sessionId: String { session }
  public func setSuperProperties(_ props: Properties) {
    if enabled { extras.merge(props) { _, v in v } }
  }
  public func close() {
    closed = true
    stopConfig()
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
    if access.flags && account == user && identity == anonymous {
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
  public var pending: Int { events.count }
  var isClosed: Bool { closed }
}
