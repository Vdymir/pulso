import ExpoModulesCore
import MetricKit

/// Reads MetricKit crash and hang diagnostics delivered since the last call, and emits
/// `onCrashesDelivered` when MetricKit delivers new ones while the app runs. Frames use the protocol's
/// `at <image> + 0x<offset> {<UUID>}` format so uploaded dSYMs can resolve them.
public class PulsoNativeModule: Module {
  private let subscriber = DiagnosticSubscriber()

  public func definition() -> ModuleDefinition {
    Name("PulsoNative")
    Events(DiagnosticSubscriber.deliveredEvent)
    // MetricKit delivers diagnostics only to registered subscribers, so register as soon as the module
    // exists, before JavaScript asks for reports.
    OnCreate { [weak self, subscriber] in
      subscriber.module = self
      AppLaunch.shared.observe()
      MXMetricManager.shared.add(subscriber)
    }
    OnDestroy { [subscriber] in MXMetricManager.shared.remove(subscriber) }
    Function("readLaunch") { () -> [String: Any]? in AppLaunch.shared.read() }
    AsyncFunction("readCrashes") { () -> [[String: Any]] in
      DiagnosticStore.read(past: MXMetricManager.shared.pastDiagnosticPayloads)
    }
  }

  static func reports(_ payload: MXDiagnosticPayload) -> [NativeReport] {
    let ts = Int64(payload.timeStampEnd.timeIntervalSince1970 * 1000)
    let crashes = (payload.crashDiagnostics ?? []).map { crash in
      var reason: String?
      if #available(iOS 17.0, *) { reason = crash.exceptionReason?.composedMessage }
      return NativeReport(
        ts: ts, version: crash.applicationVersion, type: "MetricKitCrash",
        build: crash.metaData.applicationBuildVersion,
        message: message(crash.exceptionType?.intValue, crash.signal?.intValue, reason),
        stack: frames(crash.callStackTree.jsonRepresentation()), fatal: nil)
    }
    // Hangs did not end the process, so they are not fatal.
    let hangs = (payload.hangDiagnostics ?? []).map { hang in
      NativeReport(
        ts: ts, version: hang.applicationVersion, type: "AppHang",
        build: hang.metaData.applicationBuildVersion,
        message: "App hang for \(Int(hang.hangDuration.converted(to: .milliseconds).value)) ms",
        stack: frames(hang.callStackTree.jsonRepresentation()), fatal: false)
    }
    return crashes + hangs
  }

  static func message(_ exception: Int?, _ signal: Int?, _ reason: String?) -> String {
    let exceptions = [
      1: "EXC_BAD_ACCESS", 2: "EXC_BAD_INSTRUCTION", 3: "EXC_ARITHMETIC", 5: "EXC_SOFTWARE",
      6: "EXC_BREAKPOINT", 10: "EXC_CRASH", 11: "EXC_RESOURCE", 12: "EXC_GUARD",
    ]
    let signals = [
      4: "SIGILL", 5: "SIGTRAP", 6: "SIGABRT", 8: "SIGFPE", 9: "SIGKILL", 10: "SIGBUS", 11: "SIGSEGV",
    ]
    let kind = exception.map { exceptions[$0] ?? "Exception \($0)" }
    let sig = signal.map { signals[$0] ?? "signal \($0)" }
    let head = [kind, sig.map { kind == nil ? $0 : "(\($0))" }].compactMap { $0 }.joined(separator: " ")
    return [head.isEmpty ? "Native crash" : head, reason.map { String($0.prefix(1000)) }]
      .compactMap { $0 }.joined(separator: ": ")
  }

  /// The attributed thread of a call stack tree, innermost frame first.
  static func frames(_ data: Data) -> String? {
    guard let tree = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
      let stacks = tree["callStacks"] as? [[String: Any]]
    else { return nil }
    let stack = stacks.first { $0["threadAttributed"] as? Bool == true } ?? stacks.first
    var frame = (stack?["callStackRootFrames"] as? [[String: Any]])?.first
    var lines: [String] = []
    while let current = frame, lines.count < 100 {
      let name = current["binaryName"] as? String ?? "???"
      if let uuid = current["binaryUUID"] as? String,
        let offset = (current["offsetIntoBinaryTextSegment"] as? NSNumber)?.uint64Value
      {
        lines.append("  at \(name) + 0x\(String(offset, radix: 16)) {\(uuid.uppercased())}")
      } else {
        lines.append("  at \(name)")
      }
      frame = (current["subFrames"] as? [[String: Any]])?.first
    }
    return lines.isEmpty ? nil : lines.joined(separator: "\n")
  }
}

/// One report in the shape `readCrashes` returns. It is Codable so payloads delivered before
/// JavaScript reads them survive a restart with their types intact (`fatal` stays a boolean).
struct NativeReport: Codable {
  let ts: Int64
  let version: String
  let type: String
  let build: String
  let message: String
  let stack: String?
  let fatal: Bool?

  var dictionary: [String: Any] {
    var report: [String: Any] = [
      "ts": ts, "version": version, "type": type, "build": build, "message": message,
    ]
    report["stack"] = stack
    report["fatal"] = fatal
    return report
  }
}

/// The reports of one diagnostic payload, identified by its reporting interval.
struct PayloadReports: Codable {
  let id: String
  let end: Double
  let reports: [NativeReport]

  init(_ payload: MXDiagnosticPayload) {
    let begin = payload.timeStampBegin.timeIntervalSince1970
    end = payload.timeStampEnd.timeIntervalSince1970
    id = "\(begin)-\(end)"
    reports = PulsoNativeModule.reports(payload)
  }
}

/// Receives the payloads MetricKit delivers while the app runs: crashes a few seconds after the launch
/// that follows them, hangs up to a day later. It stores them, then emits `onCrashesDelivered` through
/// the module that owns it so JavaScript reads them in this run instead of at the next launch. Nobody may
/// be listening yet (JavaScript has not started or has no crash consent); the store keeps the reports
/// for the next `readCrashes` either way.
final class DiagnosticSubscriber: NSObject, MXMetricManagerSubscriber {
  static let deliveredEvent = "onCrashesDelivered"
  /// Weak because the module owns this subscriber; set before the subscriber is registered.
  weak var module: PulsoNativeModule?

  func didReceive(_ payloads: [MXDiagnosticPayload]) {
    if DiagnosticStore.keep(payloads) { module?.sendEvent(Self.deliveredEvent) }
  }
}

/// Delivered payloads wait in UserDefaults until JavaScript reads them, because delivery can happen
/// before `readCrashes` runs or in a run where it never runs (no crash consent). A cursor on the end of
/// the newest payload read keeps a report from being returned twice.
enum DiagnosticStore {
  static let cursorKey = "pulso.lastDiagnostic"
  static let pendingKey = "pulso.pendingDiagnostics"
  /// Bounds what waits on the device when reports are never read.
  static let maxPending = 30
  private static let lock = NSLock()

  /// Stores delivered payloads and tells whether any of them holds a crash or hang report.
  @discardableResult
  static func keep(_ payloads: [MXDiagnosticPayload]) -> Bool {
    lock.lock()
    defer { lock.unlock() }
    let delivered = payloads.map(PayloadReports.init)
    let pending = load() + delivered
    if let data = try? JSONEncoder().encode(Array(pending.suffix(maxPending))) {
      UserDefaults.standard.set(data, forKey: pendingKey)
    }
    return delivered.contains { !$0.reports.isEmpty }
  }

  /// Reports from delivered and past payloads newer than the cursor, each payload once, oldest first.
  static func read(past: [MXDiagnosticPayload]) -> [[String: Any]] {
    lock.lock()
    defer { lock.unlock() }
    let defaults = UserDefaults.standard
    let last = defaults.double(forKey: cursorKey)
    var seen = Set<String>()
    var newest = last
    var results: [[String: Any]] = []
    let payloads = (past.map(PayloadReports.init) + load()).enumerated()
      .sorted { ($0.element.end, $0.offset) < ($1.element.end, $1.offset) }.map(\.element)
    for payload in payloads where payload.end > last && seen.insert(payload.id).inserted {
      newest = max(newest, payload.end)
      results += payload.reports.map(\.dictionary)
    }
    defaults.set(newest, forKey: cursorKey)
    defaults.removeObject(forKey: pendingKey)
    return results
  }

  private static func load() -> [PayloadReports] {
    guard let data = UserDefaults.standard.data(forKey: pendingKey) else { return [] }
    return (try? JSONDecoder().decode([PayloadReports].self, from: data)) ?? []
  }
}
