import Foundation

// Errors, breadcrumbs and the crashes the operating system reported.
extension Pulso {
  public var recentErrors: [Properties] { history.filter { $0["kind"] as? String == "error" } }
  public func addBreadcrumb(_ category: String, _ message: String, data: Properties = [:]) {
    guard access.identity && crashes && JSONSerialization.isValidJSONObject(data) else { return }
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
  public func captureException(_ error: Error) {
    record(
      "error",
      [
        "type": String(describing: type(of: error)), "message": String(describing: error),
        "fatal": false,
      ])
  }
}
