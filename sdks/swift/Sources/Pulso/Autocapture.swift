import Foundation

#if canImport(UIKit) && !os(watchOS)
  import UIKit
#endif

/// What `enableAutocapture` records. Both are off until the app calls it.
public struct PulsoAutocapture: OptionSet, Sendable {
  public let rawValue: Int
  public init(rawValue: Int) { self.rawValue = rawValue }
  /// A `screen` event when a view controller of the app appears (UIKit). SwiftUI views keep using
  /// `screen(_:)`.
  public static let screens = PulsoAutocapture(rawValue: 1)
  /// `app_installed`, `app_updated`, `app_opened` and `app_backgrounded`, and `background()` when
  /// the app goes to the background.
  public static let lifecycle = PulsoAutocapture(rawValue: 2)
  public static let all: PulsoAutocapture = [.screens, .lifecycle]
}

enum AutocaptureSignal: Sendable {
  case screen(String), foreground, background
}

/// The observers of one `enableAutocapture` call. Signals reach the client in the order they happened.
final class AutocaptureSession: @unchecked Sendable {
  let stream: AsyncStream<AutocaptureSignal>
  private let lock = NSLock()
  private var continuation: AsyncStream<AutocaptureSignal>.Continuation?
  private var tokens: [NSObjectProtocol] = []

  init() {
    let (stream, continuation) = AsyncStream.makeStream(of: AutocaptureSignal.self)
    self.stream = stream
    self.continuation = continuation
  }

  func send(_ signal: AutocaptureSignal) {
    lock.lock()
    let target = continuation
    lock.unlock()
    target?.yield(signal)
  }

  func observe(_ token: NSObjectProtocol) {
    lock.lock()
    tokens.append(token)
    lock.unlock()
  }

  func stop() {
    lock.lock()
    let target = continuation
    let observers = tokens
    continuation = nil
    tokens = []
    lock.unlock()
    for token in observers { NotificationCenter.default.removeObserver(token) }
    #if canImport(UIKit) && !os(watchOS)
      ScreenObserver.shared.remove(self)
    #endif
    target?.finish()
  }
}

/// Screen names for view controllers: the type name without module or generic arguments.
enum AutocaptureScreens {
  /// Nil for UIKit, SwiftUI hosting and private classes, which are never app screens.
  static func name(_ typeName: String) -> String? {
    var name = Substring(typeName)
    if let generic = name.firstIndex(of: "<") { name = name[..<generic] }
    if let dot = name.lastIndex(of: ".") { name = name[name.index(after: dot)...] }
    let chars = Array(name)
    guard !chars.isEmpty, chars[0] != "_", !name.contains("HostingController"),
      !name.contains(where: { $0 == "(" || $0 == " " }),
      !(chars.count > 2 && chars[0] == "U" && chars[1] == "I" && chars[2].isUppercase)
    else { return nil }
    return String(name)
  }
}

#if canImport(UIKit) && !os(watchOS)
  /// Swizzles `viewDidAppear(_:)` once for the process and forwards app screens to active sessions.
  final class ScreenObserver: @unchecked Sendable {
    static let shared = ScreenObserver()
    private let lock = NSLock()
    private var sessions: [ObjectIdentifier: AutocaptureSession] = [:]
    private var swizzled = false

    func add(_ session: AutocaptureSession) {
      lock.lock()
      defer { lock.unlock() }
      sessions[ObjectIdentifier(session)] = session
      guard !swizzled else { return }
      swizzled = true
      let type = UIViewController.self
      guard
        let original = class_getInstanceMethod(type, #selector(UIViewController.viewDidAppear(_:))),
        let replacement = class_getInstanceMethod(
          type, #selector(UIViewController.pulso_viewDidAppear(_:)))
      else { return }
      method_exchangeImplementations(original, replacement)
    }

    func remove(_ session: AutocaptureSession) {
      lock.lock()
      sessions[ObjectIdentifier(session)] = nil
      lock.unlock()
    }

    func appeared(_ controller: UIViewController) {
      lock.lock()
      let targets = Array(sessions.values)
      lock.unlock()
      guard !targets.isEmpty, let name = Self.screen(controller) else { return }
      for session in targets { session.send(.screen(name)) }
    }

    /// Containers, SwiftUI hosting controllers and classes outside the app bundle are skipped.
    static func screen(_ controller: UIViewController) -> String? {
      if controller is UINavigationController || controller is UITabBarController
        || controller is UIPageViewController || controller is UISplitViewController
      {
        return nil
      }
      var current: AnyClass? = type(of: controller)
      while let type = current, type != UIViewController.self {
        if NSStringFromClass(type).contains("HostingController") { return nil }
        current = class_getSuperclass(type)
      }
      let owner = Bundle(for: type(of: controller)).bundleURL.standardizedFileURL.path
      guard owner.hasPrefix(Bundle.main.bundleURL.standardizedFileURL.path) else { return nil }
      return AutocaptureScreens.name(String(describing: type(of: controller)))
    }
  }

  extension UIViewController {
    // After the exchange this name runs UIKit's original viewDidAppear(_:).
    @objc fileprivate func pulso_viewDidAppear(_ animated: Bool) {
      pulso_viewDidAppear(animated)
      ScreenObserver.shared.appeared(self)
    }
  }
#endif

extension Pulso {
  /// Record screens and app lifecycle events automatically. Off by default. Lifecycle sends
  /// `app_installed` or `app_updated` (from `CFBundleShortVersionString` and `CFBundleVersion`) and
  /// `app_opened` now, then `app_backgrounded` and `app_opened` as the app leaves and returns to the
  /// foreground, and runs `background()` for you. Everything follows analytics consent like `track`.
  /// Call it once at launch. Returns a function that stops autocapture.
  @discardableResult
  public func enableAutocapture(_ options: PulsoAutocapture = .all) -> @Sendable () -> Void {
    let info = Bundle.main.infoDictionary
    return startAutocapture(
      options, version: info?["CFBundleShortVersionString"] as? String,
      build: info?["CFBundleVersion"] as? String)
  }

  func startAutocapture(_ options: PulsoAutocapture, version: String?, build: String?)
    -> @Sendable () -> Void
  {
    stopAutocapture()
    guard !isClosed, !options.isEmpty else { return {} }
    let session = AutocaptureSession()
    autocapture = session
    Task { [weak self] in
      for await signal in session.stream { await self?.autocaptured(signal) }
    }
    if options.contains(.lifecycle) {
      recordLaunch(version: version, build: build)
      #if canImport(UIKit) && !os(watchOS)
        let center = NotificationCenter.default
        session.observe(
          center.addObserver(
            forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: nil
          ) { [session] _ in session.send(.background) })
        session.observe(
          center.addObserver(
            forName: UIApplication.willEnterForegroundNotification, object: nil, queue: nil
          ) { [session] _ in session.send(.foreground) })
      #endif
    }
    #if canImport(UIKit) && !os(watchOS)
      if options.contains(.screens) { ScreenObserver.shared.add(session) }
    #endif
    return { session.stop() }
  }

  func stopAutocapture() {
    autocapture?.stop()
    autocapture = nil
  }

  func autocaptured(_ signal: AutocaptureSignal) async {
    switch signal {
    case .screen(let name):
      guard name != lastAutoScreen else { return }
      lastAutoScreen = name
      screen(name)
    case .foreground:
      trackReserved("app_opened", ["fromBackground": true])
      // Not awaited: a slow server must not hold the signals that come next, such as going to the background.
      Task { [weak self] in await self?.foreground() }
    case .background:
      trackReserved("app_backgrounded", [:])
      await background()
    }
  }
}
