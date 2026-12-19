import Foundation

#if canImport(MetricKit) && (os(iOS) || os(macOS))
  import MetricKit
#endif

/// A crash the operating system reported after the process ended.
public struct NativeCrash: Sendable, Equatable {
  public let type: String, ts: Int64, stack: String?, version: String?
  public init(type: String, ts: Int64, stack: String? = nil, version: String? = nil) {
    self.type = type
    self.ts = ts
    self.stack = stack
    self.version = version
  }
}

#if canImport(MetricKit) && (os(iOS) || os(macOS))
  @available(iOS 14.0, macOS 12.0, *)
  final class MetricKitBridge: NSObject, MXMetricManagerSubscriber, @unchecked Sendable {
    weak var client: Pulso?
    init(_ client: Pulso) { self.client = client }

    static func reports(_ payloads: [MXDiagnosticPayload]) -> [NativeCrash] {
      payloads.flatMap { payload in
        let ts = Int64(payload.timeStampEnd.timeIntervalSince1970 * 1000)
        return (payload.crashDiagnostics ?? []).map { crash in
          let tree = crash.callStackTree.jsonRepresentation().prefix(10000)
          return NativeCrash(
            type: "MetricKitCrash", ts: ts, stack: String(decoding: tree, as: UTF8.self),
            version: crash.applicationVersion)
        }
      }
    }

    func didReceive(_ payloads: [MXDiagnosticPayload]) {
      let crashes = Self.reports(payloads)
      Task { [weak client] in await client?.captureNativeCrashes(crashes) }
    }
  }
#endif

extension Pulso {
  /// Subscribe to MetricKit crash diagnostics on iOS 14+ and macOS 12+ and forward reports
  /// delivered since the previous launch. Other platforms return 0. Requires crash consent.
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
