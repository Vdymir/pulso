import Flutter
import MetricKit
import UIKit

/// Reports MetricKit crash and hang diagnostics. Subscribing keeps MetricKit delivering payloads.
/// Frames use the protocol's `at <image> + 0x<offset> {<UUID>}` format so dSYMs can resolve them.
public class PulsoSdkPlugin: NSObject, FlutterPlugin, MXMetricManagerSubscriber {
  let channel: FlutterMethodChannel

  init(channel: FlutterMethodChannel) { self.channel = channel }

  public static func register(with registrar: FlutterPluginRegistrar) {
    AppLaunch.shared.observe()
    let channel = FlutterMethodChannel(
      name: "dev.pulso/diagnostics", binaryMessenger: registrar.messenger())
    let instance = PulsoSdkPlugin(channel: channel)
    MXMetricManager.shared.add(instance)
    registrar.addMethodCallDelegate(instance, channel: channel)
  }

  public func handle(_ call: FlutterMethodCall, result: @escaping FlutterResult) {
    switch call.method {
    case "readCrashes": result(Self.reports(MXMetricManager.shared.pastDiagnosticPayloads))
    case "readLaunch": result(AppLaunch.shared.read())
    default: result(FlutterMethodNotImplemented)
    }
  }

  /// MetricKit delivers the previous launch's diagnostics a few seconds after launch, on a
  /// background queue. Push them to Dart right away; its cursor drops reports already forwarded.
  public func didReceive(_ payloads: [MXDiagnosticPayload]) {
    let reports = Self.reports(payloads)
    guard !reports.isEmpty else { return }
    DispatchQueue.main.async { [channel] in
      channel.invokeMethod("crashesDelivered", arguments: reports)
    }
  }

  /// Crash and hang reports in the shape `readCrashes` and `crashesDelivered` share.
  static func reports(_ payloads: [MXDiagnosticPayload]) -> [[String: Any]] {
    var reports: [[String: Any]] = []
    for payload in payloads {
      let ts = Int64(payload.timeStampEnd.timeIntervalSince1970 * 1000)
      for crash in payload.crashDiagnostics ?? [] {
        var reason: String?
        if #available(iOS 17.0, *) { reason = crash.exceptionReason?.composedMessage }
        var report: [String: Any] = [
          "type": "MetricKitCrash", "ts": ts, "version": crash.applicationVersion,
          "build": crash.metaData.applicationBuildVersion,
          "message": Self.message(crash.exceptionType?.intValue, crash.signal?.intValue, reason),
        ]
        report["stack"] = Self.frames(crash.callStackTree.jsonRepresentation())
        reports.append(report)
      }
      // Hangs did not end the process, so they are not fatal.
      for hang in payload.hangDiagnostics ?? [] {
        var report: [String: Any] = [
          "type": "AppHang", "ts": ts, "version": hang.applicationVersion, "fatal": false,
          "build": hang.metaData.applicationBuildVersion,
          "message": "App hang for \(Int(hang.hangDuration.converted(to: .milliseconds).value)) ms",
        ]
        report["stack"] = Self.frames(hang.callStackTree.jsonRepresentation())
        reports.append(report)
      }
    }
    return reports
  }

  static func message(_ exception: Int?, _ signal: Int?, _ reason: String?) -> String {
    let exceptions = [
      1: "EXC_BAD_ACCESS", 2: "EXC_BAD_INSTRUCTION", 3: "EXC_ARITHMETIC", 5: "EXC_SOFTWARE",
      6: "EXC_BREAKPOINT", 10: "EXC_CRASH", 11: "EXC_RESOURCE", 12: "EXC_GUARD",
    ]
    let signals = [
      4: "SIGILL", 5: "SIGTRAP", 6: "SIGABRT", 8: "SIGFPE", 9: "SIGKILL", 10: "SIGBUS",
      11: "SIGSEGV",
    ]
    let kind = exception.map { exceptions[$0] ?? "Exception \($0)" }
    let sig = signal.map { signals[$0] ?? "signal \($0)" }
    let head = [kind, sig.map { kind == nil ? $0 : "(\($0))" }].compactMap { $0 }.joined(
      separator: " ")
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
