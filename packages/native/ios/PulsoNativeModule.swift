import ExpoModulesCore
import MetricKit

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
          results.append(["ts": Int64(end * 1000), "version": crash.applicationVersion,
            "type": "MetricKitCrash", "stack": String(decoding: crash.callStackTree.jsonRepresentation().prefix(32000), as: UTF8.self)])
        }
      }
      UserDefaults.standard.set(newest, forKey: key)
      return results
    }
  }
}
