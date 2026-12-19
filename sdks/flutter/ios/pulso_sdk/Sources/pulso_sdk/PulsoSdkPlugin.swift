import Flutter
import MetricKit
import UIKit

/// Reports MetricKit crash diagnostics. Subscribing keeps MetricKit delivering payloads.
public class PulsoSdkPlugin: NSObject, FlutterPlugin, MXMetricManagerSubscriber {
  public static func register(with registrar: FlutterPluginRegistrar) {
    let channel = FlutterMethodChannel(
      name: "dev.pulso/diagnostics", binaryMessenger: registrar.messenger())
    let instance = PulsoSdkPlugin()
    MXMetricManager.shared.add(instance)
    registrar.addMethodCallDelegate(instance, channel: channel)
  }

  public func handle(_ call: FlutterMethodCall, result: @escaping FlutterResult) {
    guard call.method == "readCrashes" else { return result(FlutterMethodNotImplemented) }
    var reports: [[String: Any]] = []
    for payload in MXMetricManager.shared.pastDiagnosticPayloads {
      let ts = Int64(payload.timeStampEnd.timeIntervalSince1970 * 1000)
      for crash in payload.crashDiagnostics ?? [] {
        let tree = crash.callStackTree.jsonRepresentation().prefix(10000)
        reports.append([
          "type": "MetricKitCrash", "ts": ts, "version": crash.applicationVersion,
          "stack": String(decoding: tree, as: UTF8.self),
        ])
      }
    }
    result(reports)
  }

  public func didReceive(_ payloads: [MXDiagnosticPayload]) {}
}
