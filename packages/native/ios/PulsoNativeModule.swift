import ExpoModulesCore
import MetricKit

/// Reads MetricKit crash and hang diagnostics delivered since the last call. Frames use the protocol's
/// `at <image> + 0x<offset> {<UUID>}` format so uploaded dSYMs can resolve them.
public class PulsoNativeModule: Module {
  public func definition() -> ModuleDefinition {
    Name("PulsoNative")
    AsyncFunction("readCrashes") { () -> [[String: Any]] in
      let key = "pulso.lastDiagnostic"
      let last = UserDefaults.standard.double(forKey: key)
      var newest = last
      var results: [[String: Any]] = []
      for payload in MXMetricManager.shared.pastDiagnosticPayloads {
        let end = payload.timeStampEnd.timeIntervalSince1970
        guard end > last else { continue }
        newest = max(newest, end)
        for crash in payload.crashDiagnostics ?? [] {
          var reason: String?
          if #available(iOS 17.0, *) { reason = crash.exceptionReason?.composedMessage }
          var report: [String: Any] = [
            "ts": Int64(end * 1000), "version": crash.applicationVersion, "type": "MetricKitCrash",
            "build": crash.metaData.applicationBuildVersion,
            "message": Self.message(crash.exceptionType?.intValue, crash.signal?.intValue, reason),
          ]
          report["stack"] = Self.frames(crash.callStackTree.jsonRepresentation())
          results.append(report)
        }
        // Hangs did not end the process, so they are not fatal.
        for hang in payload.hangDiagnostics ?? [] {
          var report: [String: Any] = [
            "ts": Int64(end * 1000), "version": hang.applicationVersion, "type": "AppHang",
            "build": hang.metaData.applicationBuildVersion, "fatal": false,
            "message": "App hang for \(Int(hang.hangDuration.converted(to: .milliseconds).value)) ms",
          ]
          report["stack"] = Self.frames(hang.callStackTree.jsonRepresentation())
          results.append(report)
        }
      }
      UserDefaults.standard.set(newest, forKey: key)
      return results
    }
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
