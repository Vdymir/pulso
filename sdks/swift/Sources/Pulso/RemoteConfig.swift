import CoreFoundation
import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

// Remote Config: values a dashboard publishes per app and environment, read with typed getters that
// never throw. The module is opt-in through `PulsoConfig` and makes no requests without a usable `pck_` key.

/// Remote Config options. Pass to `Pulso.init(config:)` to opt in; without it the client makes no config requests.
public struct PulsoConfig {
  /// Public config key of one app environment (`pck_…`), shown once in Remote Config.
  public let configKey: String
  /// Local values used until the first fetch and whenever the server has no valid value for a key.
  public let defaults: Properties
  /// Milliseconds between automatic refreshes (startup and foreground) and polls.
  /// Defaults to five minutes; zero polls never and does not throttle automatic triggers.
  public let refreshIntervalMs: Double

  public init(configKey: String, defaults: Properties = [:], refreshIntervalMs: Double = 300_000) {
    self.configKey = configKey
    self.defaults = defaults
    self.refreshIntervalMs = refreshIntervalMs
  }
}

struct ConfigEntry {
  let type: String
  let value: Any
}

struct ConfigState {
  let defaults: Properties
  /// The validated `pck_` key, or nil when config is disabled by a missing or unusable key.
  let configKey: String?
  /// Scoped hash of endpoint, app key and config key, never the config key itself.
  let cacheKey: String?
  /// Automatic refresh throttle and poll interval in seconds.
  let interval: TimeInterval
  var values: [String: ConfigEntry] = [:]
  var merged: Properties
  var version = 0
  var etag: String?
  var lastAttempt: TimeInterval = -Double.infinity
  var listeners: [UUID: @Sendable () -> Void] = [:]
  var timer: Task<Void, Never>?
  var inflight: Task<Void, Never>?
  var inflightToken: UUID?
  var startup: Task<Void, Never>?
  var started = false
  var cacheCorrupt = false
  var enabled: Bool { configKey != nil }

  init(defaults: Properties, configKey: String?, cacheKey: String?, interval: TimeInterval) {
    self.defaults = defaults
    self.configKey = configKey
    self.cacheKey = cacheKey
    self.interval = interval
    self.merged = defaults
  }
}

extension Pulso {
  // ───────────────────────── Getters ─────────────────────────

  /// The boolean for `key`: the server's, else `fallback`, else a boolean default, else `false`. Never throws.
  public func configBoolean(_ key: String, fallback: Bool? = nil) -> Bool {
    let state = configState
    if let entry = state?.values[key], entry.type == "boolean", let value = boolValue(entry.value) {
      return value
    }
    if let fallback { return fallback }
    if let value = state?.defaults[key], let bool = boolValue(value) { return bool }
    return false
  }

  /// The string for `key`: the server's, else `fallback`, else a string default, else `""`. Never throws.
  public func configString(_ key: String, fallback: String? = nil) -> String {
    let state = configState
    if let entry = state?.values[key], entry.type == "string", let value = stringValue(entry.value) {
      return value
    }
    if let fallback { return fallback }
    if let value = state?.defaults[key], let string = stringValue(value) { return string }
    return ""
  }

  /// The number for `key`: the server's, else `fallback`, else a finite default, else `0`. Never throws.
  public func configNumber(_ key: String, fallback: Double? = nil) -> Double {
    let state = configState
    if let entry = state?.values[key], entry.type == "number", let value = numberValue(entry.value) {
      return value
    }
    if let fallback { return fallback }
    if let value = state?.defaults[key], let number = numberValue(value) { return number }
    return 0
  }

  /// The JSON object or array for `key`: the server's, else `fallback`, else a JSON default, else `nil`.
  /// Never throws. Non-container JSON values are ignored, matching the JavaScript SDK.
  public func configJSON(_ key: String, fallback: Any? = nil) -> Any? {
    let state = configState
    if let entry = state?.values[key], entry.type == "json", isJSONContainer(entry.value) {
      return entry.value
    }
    if let fallback { return fallback }
    if let value = state?.defaults[key], isJSONContainer(value) { return value }
    return nil
  }

  /// The value for `key`: the server's, else the default or `fallback`; `nil` when neither has the key.
  /// A server value whose kind disagrees with the fallback/default is ignored.
  public func configValue(_ key: String, fallback: Any? = nil) -> Any? {
    let state = configState
    let entry = state?.values[key]
    let fallbackValue: Any?
    if let fallback {
      fallbackValue = fallback
    } else if let state, state.defaults.keys.contains(key) {
      fallbackValue = state.defaults[key]
    } else {
      fallbackValue = nil
    }
    guard let entry else { return fallbackValue }
    guard let fallbackValue else { return entry.value }
    return sameKind(entry, fallbackValue) ? entry.value : fallbackValue
  }

  /// Every config value: the defaults overlaid with what the server published or the cache holds.
  public func configValues() -> Properties { configState?.merged ?? [:] }

  /// The version of the active snapshot; `0` is the empty pre-publish state.
  public var configVersion: Int { configState?.version ?? 0 }

  /// Observe changes after a refresh or cache load. Returns the token that removes the listener.
  public func onConfigChange(_ handler: @escaping @Sendable () -> Void) -> UUID {
    let token = UUID()
    guard !closed, var state = configState else { return token }
    state.listeners[token] = handler
    configState = state
    return token
  }

  /// Stop observing config changes.
  public func removeConfigListener(_ token: UUID) {
    guard var state = configState else { return }
    state.listeners[token] = nil
    configState = state
  }

  // ───────────────────────── Refresh and lifecycle ─────────────────────────

  /// Ask the server again now, even after a fresh attempt. Concurrent refreshes share one request.
  /// Never throws; failures keep the cached values and defaults.
  public func refreshConfig() async {
    await refreshConfigInternal(force: true)
  }

  /// Call when the app comes to the foreground. Automatic refresh waits at least one interval since the
  /// last attempt and is disabled when the config module is off. Never throws.
  public func foreground() async {
    await refreshConfigInternal(force: false)
  }

  /// Starts the automatic startup refresh and poll timer once. Internal so tests can await it.
  func startConfig() async {
    guard let state = configState, !closed else { return }
    guard state.enabled else {
      if debug { print("[pulso] config disabled: the config key is missing or does not start with pck_") }
      return
    }
    if state.cacheCorrupt, debug { print("[pulso] could not use the cached config") }
    guard !state.started else { return }
    var updated = state
    updated.started = true
    configState = updated
    startConfigTimer()
    // If a manual or lifecycle refresh already ran before this task, do not start a second one.
    if updated.lastAttempt == -Double.infinity { await refreshConfigInternal(force: false) }
  }

  /// Wait for the background startup task to finish (tests).
  func waitForConfigStartup() async {
    let task = configState?.startup
    await task?.value
  }

  private func refreshConfigInternal(force: Bool) async {
    guard var state = configState, state.enabled, !closed else { return }
    if let running = state.inflight {
      await running.value
      return
    }
    let now = ProcessInfo.processInfo.systemUptime
    if !force && now - state.lastAttempt < state.interval { return }
    state.lastAttempt = now
    let token = UUID()
    state.inflightToken = token
    let task = Task { [weak self] in
      guard let self else { return }
      await self.fetchConfigOnce()
    }
    state.inflight = task
    configState = state
    await task.value
    if var current = configState, current.inflightToken == token {
      current.inflight = nil
      current.inflightToken = nil
      configState = current
    }
  }

  private func startConfigTimer() {
    guard var state = configState, state.enabled, state.interval > 0, state.timer == nil else { return }
    let seconds = min(state.interval, 86_400)
    let nanos = UInt64(max(1, (seconds * 1_000_000_000).rounded()))
    let task = Task { [weak self] in
      while !Task.isCancelled {
        try? await Task.sleep(nanoseconds: nanos)
        guard !Task.isCancelled else { return }
        await self?.refreshConfigInternal(force: true)
      }
    }
    state.timer = task
    configState = state
  }

  private func fetchConfigOnce() async {
    guard let state = configState, let configKey = state.configKey, !closed else { return }
    var request = URLRequest(url: endpoint.appendingPathComponent("v1/config"), timeoutInterval: 15)
    request.httpMethod = "GET"
    request.setValue(configKey, forHTTPHeaderField: "x-pulso-config-key")
    if let etag = state.etag, !etag.isEmpty { request.setValue(etag, forHTTPHeaderField: "If-None-Match") }
    do {
      let response = try await responseSend(request)
      guard !closed else { return }
      if response.status == 304 { return }
      guard response.status == 200 else {
        if debug { print("[pulso] config refresh was rejected with HTTP \(response.status), using cache") }
        return
      }
      guard let body = try? JSONSerialization.jsonObject(with: response.body) as? Properties,
        let version = parseConfigVersion(body["version"]),
        let rawValues = body["values"] as? Properties
      else {
        if debug { print("[pulso] invalid config response, using cache") }
        return
      }
      applyConfig(version: version, values: readConfigValues(rawValues), etag: response.header("etag"))
    } catch {
      if !closed, debug { print("[pulso] could not refresh config, using cache") }
    }
  }

  private func applyConfig(version: Int, values: [String: ConfigEntry], etag: String?) {
    guard var state = configState else { return }
    // Requests never overlap, so the last reply is the newest. A lower version is a server restored from a backup.
    state.version = version
    state.values = values
    state.etag = etag
    rebuildConfigMerged(&state)
    configState = state
    let callbacks = Array(state.listeners.values)
    for callback in callbacks { callback() }
    persistConfigCache(state)
  }

  func stopConfig() {
    guard var state = configState else { return }
    state.timer?.cancel()
    state.timer = nil
    state.listeners.removeAll()
    configState = state
  }

  private func persistConfigCache(_ state: ConfigState) {
    guard let cacheKey = state.cacheKey else { return }
    let entries = state.values.mapValues { entry -> Properties in
      ["type": entry.type, "value": entry.value]
    }
    var cached: Properties = ["version": state.version, "values": entries]
    if let etag = state.etag { cached["etag"] = etag }
    guard JSONSerialization.isValidJSONObject(cached),
      let data = try? JSONSerialization.data(withJSONObject: cached)
    else { return }
    store.set(data, forKey: cacheKey)
  }
}

// ───────────────────────── State, cache and validation ─────────────────────────

func makeConfigState(
  options: PulsoConfig, endpoint: URL, publicKey: String, namespace: String, store: UserDefaults
) -> ConfigState {
  let intervalMs = options.refreshIntervalMs.isFinite ? max(0, options.refreshIntervalMs) : 0
  let interval = intervalMs / 1000
  guard let key = usableConfigKey(options.configKey) else {
    return ConfigState(defaults: options.defaults, configKey: nil, cacheKey: nil, interval: interval)
  }
  let cacheKey = configCacheKey(
    namespace: namespace, endpoint: endpoint, publicKey: publicKey, configKey: key)
  var state = ConfigState(
    defaults: options.defaults, configKey: key, cacheKey: cacheKey, interval: interval)
  if let data = store.data(forKey: cacheKey) {
    if let cached = try? JSONSerialization.jsonObject(with: data) {
      loadConfigCache(cached, into: &state)
    } else {
      state.cacheCorrupt = true
    }
  } else if store.object(forKey: cacheKey) != nil {
    state.cacheCorrupt = true
  }
  return state
}

private func usableConfigKey(_ raw: String) -> String? {
  let key = raw.trimmingCharacters(in: .whitespacesAndNewlines)
  let secretPrefixes = ["sk_", "pat_", "rcw_", "Bearer "]
  guard key.hasPrefix("pck_"), key.count > 4,
    !secretPrefixes.contains(where: { key.hasPrefix($0) })
  else { return nil }
  return key
}

/// FNV-1a over endpoint, app key and config key, so the same app on two servers and two environments
/// never share a cache. The config key itself never lands in storage, in logs or in the URL.
private func configCacheKey(namespace: String, endpoint: URL, publicKey: String, configKey: String) -> String {
  let identity = "\(endpoint.absoluteString)|\(publicKey)|\(configKey)"
  var hash: UInt64 = 0xcbf29ce484222325
  for byte in identity.utf8 {
    hash ^= UInt64(byte)
    hash = hash &* 0x100000001b3
  }
  let hex = String(hash, radix: 16)
  return namespace + ".config." + String(repeating: "0", count: max(0, 16 - hex.count)) + hex
}

private func loadConfigCache(_ cached: Any, into state: inout ConfigState) {
  guard let object = cached as? Properties, let raw = object["values"] as? Properties else {
    state.cacheCorrupt = true
    return
  }
  state.values = readConfigValues(raw)
  state.version = parseConfigVersion(object["version"]) ?? 0
  if let etag = object["etag"] as? String { state.etag = etag }
  rebuildConfigMerged(&state)
}

private func rebuildConfigMerged(_ state: inout ConfigState) {
  var merged = state.defaults
  for (key, entry) in state.values { merged[key] = entry.value }
  state.merged = merged
}

/// Keeps the valid entries of a published or cached `values` record, so corrupt ones never reach a getter.
private func readConfigValues(_ input: Any) -> [String: ConfigEntry] {
  guard let raw = input as? Properties else { return [:] }
  var values: [String: ConfigEntry] = [:]
  for (key, item) in raw {
    guard let entry = item as? Properties, let type = entry["type"] as? String,
      let value = entry["value"]
    else { continue }
    switch type {
    case "boolean":
      if let bool = boolValue(value) { values[key] = ConfigEntry(type: type, value: bool) }
    case "string":
      if let string = stringValue(value) { values[key] = ConfigEntry(type: type, value: string) }
    case "number":
      if let number = numberValue(value), number.isFinite {
        values[key] = ConfigEntry(type: type, value: number)
      }
    case "json":
      if isJSONContainer(value) { values[key] = ConfigEntry(type: type, value: value) }
    default:
      break
    }
  }
  return values
}

private func parseConfigVersion(_ raw: Any?) -> Int? {
  guard let raw, let number = numberValue(raw), number >= 0,
    number.rounded(.towardZero) == number, number <= 9_007_199_254_740_991
  else { return nil }
  return Int(number)
}

private func boolValue(_ value: Any) -> Bool? {
  if type(of: value) == Bool.self { return value as? Bool }
  guard let number = value as? NSNumber, CFGetTypeID(number) == CFBooleanGetTypeID() else {
    return nil
  }
  return number.boolValue
}

private func stringValue(_ value: Any) -> String? {
  if let string = value as? String { return string }
  if let string = value as? NSString { return string as String }
  return nil
}

private func numberValue(_ value: Any) -> Double? {
  if boolValue(value) != nil { return nil }
  let raw: Double?
  switch value {
  case let number as NSNumber: raw = number.doubleValue
  case let number as Double: raw = number
  case let number as Float: raw = Double(number)
  case let number as Int: raw = Double(number)
  case let number as Int64: raw = Double(number)
  case let number as UInt: raw = Double(number)
  default: raw = nil
  }
  guard let raw, raw.isFinite else { return nil }
  return raw
}

private func isJSONContainer(_ value: Any) -> Bool {
  if value is [String: Any] || value is [Any] { return true }
  if value is NSDictionary || value is NSArray { return true }
  return false
}

private func sameKind(_ entry: ConfigEntry, _ value: Any) -> Bool {
  switch entry.type {
  case "boolean": return boolValue(value) != nil
  case "string": return stringValue(value) != nil
  case "number": return numberValue(value) != nil
  case "json": return isJSONContainer(value)
  default: return false
  }
}
