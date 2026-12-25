import Darwin
import ExpoModulesCore
import UIKit

/// Looks at the launch before JavaScript, or even the module, exists.
public class PulsoNativeAppDelegate: ExpoAppDelegateSubscriber {
  public func application(
    _ application: UIApplication,
    willFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    AppLaunch.shared.observe()
    return true
  }
}

/// How the system started this process. `observe` runs while the app launches, because iOS clears both
/// signals afterwards. Only the first `read` gets an answer: a new client in the same process is not a
/// new start.
final class AppLaunch {
  static let shared = AppLaunch()
  private let lock = NSLock()
  private var background: Bool?
  private var prewarmed = false
  private var claimed = false

  func observe() {
    lock.lock()
    defer { lock.unlock() }
    guard background == nil else { return }
    background = Self.startedInBackground()
    prewarmed = ProcessInfo.processInfo.environment["ActivePrewarm"] == "1"
  }

  /// `background`, and `processAgeMs` unless iOS prewarmed the process, which starts it long before the
  /// person opens the app.
  func read() -> [String: Any]? {
    observe()
    lock.lock()
    defer { lock.unlock() }
    guard !claimed else { return nil }
    claimed = true
    var launch: [String: Any] = ["background": background == true]
    if !prewarmed { launch["processAgeMs"] = Self.processAge() }
    return launch
  }

  /// The task role is the only reliable signal: `applicationState` is `background` during a normal launch
  /// with scenes, and a background launch connects them too.
  private static func startedInBackground() -> Bool {
    var policy = task_category_policy_data_t()
    let size = MemoryLayout<task_category_policy_data_t>.size / MemoryLayout<integer_t>.size
    var count = mach_msg_type_number_t(size)
    var isDefault: boolean_t = 0
    let result = withUnsafeMutablePointer(to: &policy) {
      $0.withMemoryRebound(to: integer_t.self, capacity: size) {
        task_policy_get(
          mach_task_self_, task_policy_flavor_t(TASK_CATEGORY_POLICY), $0, &count, &isDefault)
      }
    }
    return result == KERN_SUCCESS && isDefault == 0 && policy.role != TASK_FOREGROUND_APPLICATION
  }

  private static func processAge() -> Double? {
    var info = kinfo_proc()
    var size = MemoryLayout<kinfo_proc>.stride
    var name = [CTL_KERN, KERN_PROC, KERN_PROC_PID, getpid()]
    guard sysctl(&name, u_int(name.count), &info, &size, nil, 0) == 0, size > 0 else { return nil }
    let start = info.kp_proc.p_starttime
    let age = Date().timeIntervalSince1970 - Double(start.tv_sec) - Double(start.tv_usec) / 1e6
    return age >= 0 ? age * 1000 : nil
  }
}
