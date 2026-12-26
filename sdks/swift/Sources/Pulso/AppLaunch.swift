import Foundation

#if canImport(Darwin)
  import Darwin
#endif

/// What `app.start` counts from. Decided when the client is created, because iOS clears both of its
/// signals once the app has launched.
enum AppLaunch: Equatable, Sendable {
  /// The process started this many milliseconds before the client.
  case process(beforeSDK: Double)
  /// The process start is unknown or misleading, so count from the client.
  case sdk
  /// The system launched the app in the background: not a start anybody waited for.
  case background

  /// A longer start is a process that waited in the background, not a slow app.
  static let limit = 180_000.0
  private static let claim = Claim()

  /// Only the first client of a process may count from its start: a later one is not a new start.
  static func current() -> AppLaunch {
    guard claim.take() else { return .sdk }
    return resolve(
      age: processAge(), background: startedInBackground(),
      prewarmed: ProcessInfo.processInfo.environment["ActivePrewarm"] == "1")
  }

  static func resolve(age: Double?, background: Bool, prewarmed: Bool) -> AppLaunch {
    if background { return .background }
    // iOS prewarms a process long before the person opens the app. A negative age is a clock change.
    guard !prewarmed, let age, age >= 0 else { return .sdk }
    return .process(beforeSDK: age)
  }

  /// The value and attributes of `app.start` when the app is ready `elapsed` ms after the client was
  /// created, or nil when this was not a real start.
  func start(elapsed: Double) -> (value: Double, attrs: Properties)? {
    let value: Double
    var attrs: Properties = ["type": "cold"]
    switch self {
    case .background: return nil
    case .sdk:
      value = elapsed
      attrs["source"] = "sdk_init"
    case .process(let before):
      value = before + elapsed
      attrs["source"] = "process"
      attrs["beforeSdkMs"] = before
    }
    return value <= Self.limit ? (value, attrs) : nil
  }

  /// Milliseconds since the kernel created this process.
  private static func processAge() -> Double? {
    #if canImport(Darwin)
      var info = kinfo_proc()
      var size = MemoryLayout<kinfo_proc>.stride
      var name = [CTL_KERN, KERN_PROC, KERN_PROC_PID, getpid()]
      guard sysctl(&name, u_int(name.count), &info, &size, nil, 0) == 0, size > 0 else {
        return nil
      }
      let start = info.kp_proc.p_starttime
      let seconds = Double(start.tv_sec) + Double(start.tv_usec) / 1e6
      return (Date().timeIntervalSince1970 - seconds) * 1000
    #else
      return nil
    #endif
  }

  /// The task role is the only reliable signal: `applicationState` is `background` during a normal
  /// launch with scenes, and a background launch connects them too. tvOS and watchOS do not expose it.
  private static func startedInBackground() -> Bool {
    #if os(iOS) && !targetEnvironment(macCatalyst)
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
    #else
      return false
    #endif
  }

  private final class Claim: @unchecked Sendable {
    private let lock = NSLock()
    private var taken = false
    func take() -> Bool {
      lock.lock()
      defer { lock.unlock() }
      defer { taken = true }
      return !taken
    }
  }
}
