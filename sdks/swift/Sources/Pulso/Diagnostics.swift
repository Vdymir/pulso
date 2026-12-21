import Foundation

#if canImport(MetricKit) && (os(iOS) || os(macOS))
  import MetricKit
#endif

/// A crash or hang the operating system reported after the process ended. `version` and `build`
/// name the build that produced it.
public struct NativeCrash: Sendable, Equatable {
  public let type: String, ts: Int64, stack: String?, version: String?
  public let message: String, fatal: Bool, build: String?
  public init(
    type: String, ts: Int64, stack: String? = nil, version: String? = nil,
    message: String = "Native crash", fatal: Bool = true, build: String? = nil
  ) {
    self.type = type
    self.ts = ts
    self.stack = stack
    self.version = version
    self.message = message
    self.fatal = fatal
    self.build = build
  }
}

/// Formats MetricKit reports the way the protocol's symbolication expects (protocol/README.md).
public enum NativeFormat {
  static let exceptions = [
    1: "EXC_BAD_ACCESS", 2: "EXC_BAD_INSTRUCTION", 3: "EXC_ARITHMETIC", 5: "EXC_SOFTWARE",
    6: "EXC_BREAKPOINT", 10: "EXC_CRASH", 11: "EXC_RESOURCE", 12: "EXC_GUARD",
  ]
  static let signals = [
    4: "SIGILL", 5: "SIGTRAP", 6: "SIGABRT", 8: "SIGFPE", 9: "SIGKILL", 10: "SIGBUS", 11: "SIGSEGV",
  ]

  /// "EXC_BAD_ACCESS (SIGSEGV)", followed by an Objective-C exception reason when there is one.
  public static func crashMessage(exceptionType: Int?, signal: Int?, reason: String? = nil)
    -> String
  {
    let kind = exceptionType.map { exceptions[$0] ?? "Exception \($0)" }
    let sig = signal.map { signals[$0] ?? "signal \($0)" }
    let head = [kind, sig.map { kind == nil ? $0 : "(\($0))" }].compactMap { $0 }.joined(
      separator: " ")
    return [head.isEmpty ? "Native crash" : head, reason.map { String($0.prefix(1000)) }]
      .compactMap { $0 }.joined(separator: ": ")
  }

  /// The attributed thread of a MetricKit call stack tree as `at <image> + 0x<offset> {<UUID>}`
  /// lines, innermost frame first. Returns nil when the tree has no frames.
  public static func frames(callStackTree data: Data, limit: Int = 100) -> String? {
    guard let tree = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
      let stacks = tree["callStacks"] as? [[String: Any]]
    else { return nil }
    let stack = stacks.first { $0["threadAttributed"] as? Bool == true } ?? stacks.first
    var frame = (stack?["callStackRootFrames"] as? [[String: Any]])?.first
    var lines: [String] = []
    while let current = frame, lines.count < limit {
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

#if canImport(MetricKit) && (os(iOS) || os(macOS))
  @available(iOS 14.0, macOS 12.0, *)
  final class MetricKitBridge: NSObject, MXMetricManagerSubscriber, @unchecked Sendable {
    weak var client: Pulso?
    init(_ client: Pulso) { self.client = client }

    static func reports(_ payloads: [MXDiagnosticPayload]) -> [NativeCrash] {
      payloads.flatMap { payload -> [NativeCrash] in
        let ts = Int64(payload.timeStampEnd.timeIntervalSince1970 * 1000)
        let crashes = (payload.crashDiagnostics ?? []).map { crash in
          var reason: String?
          if #available(iOS 17.0, macOS 14.0, *) { reason = crash.exceptionReason?.composedMessage }
          return NativeCrash(
            type: "MetricKitCrash", ts: ts,
            stack: NativeFormat.frames(callStackTree: crash.callStackTree.jsonRepresentation()),
            version: crash.applicationVersion,
            message: NativeFormat.crashMessage(
              exceptionType: crash.exceptionType?.intValue, signal: crash.signal?.intValue,
              reason: reason),
            build: crash.metaData.applicationBuildVersion)
        }
        // Hangs did not end the process, so they are not fatal.
        let hangs = (payload.hangDiagnostics ?? []).map { hang in
          NativeCrash(
            type: "AppHang", ts: ts,
            stack: NativeFormat.frames(callStackTree: hang.callStackTree.jsonRepresentation()),
            version: hang.applicationVersion,
            message: "App hang for \(Int(hang.hangDuration.converted(to: .milliseconds).value)) ms",
            fatal: false, build: hang.metaData.applicationBuildVersion)
        }
        return crashes + hangs
      }
    }

    func didReceive(_ payloads: [MXDiagnosticPayload]) {
      let crashes = Self.reports(payloads)
      Task { [weak client] in await client?.captureNativeCrashes(crashes) }
    }
  }
#endif

extension Pulso {
  /// Subscribe to MetricKit crash and hang diagnostics on iOS 14+ and macOS 12+ and forward reports
  /// delivered since the previous launch. Crashes are fatal, hangs are not. Requires crash consent.
  /// Returns how many reports were already waiting; MetricKit usually hands a crash report over a
  /// few seconds after launch, and those are forwarded as they arrive without being counted here.
  /// Other platforms return 0.
  @discardableResult
  public func collectNativeCrashes() -> Int {
    #if canImport(MetricKit) && (os(iOS) || os(macOS))
      if #available(iOS 14.0, macOS 12.0, *), consent["crashes"] == true {
        if diagnostics == nil {
          let bridge = MetricKitBridge(self)
          MXMetricManager.shared.add(bridge)
          diagnostics = bridge
        }
        return captureNativeCrashes(
          MetricKitBridge.reports(MXMetricManager.shared.pastDiagnosticPayloads))
      }
    #endif
    return 0
  }

  func stopNativeCrashes() {
    #if canImport(MetricKit) && (os(iOS) || os(macOS))
      if #available(iOS 14.0, macOS 12.0, *), let bridge = diagnostics as? MetricKitBridge {
        MXMetricManager.shared.remove(bridge)
      }
    #endif
    diagnostics = nil
  }
}
