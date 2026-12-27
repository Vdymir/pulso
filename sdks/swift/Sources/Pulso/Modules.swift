import Foundation

/// A part of Pulso. A client with only some of them records and requests nothing for the others.
public enum PulsoModule: String, CaseIterable, Sendable {
  /// Exceptions, messages, breadcrumbs and native crashes.
  case errors
  /// Events, screens, sessions and purchases.
  case analytics
  /// Startup, screens, requests and spans. It also needs analytics consent.
  case performance
  case flags
  /// Messages from people. Surveys also need `analytics`.
  case feedback
  /// When sessions start and end, for crash-free rates in an app without `analytics`, which has them already.
  case sessions
}

/// What the app's modules and the person's consent allow, decided in one place.
struct Access: Sendable {
  let modules: Set<PulsoModule>
  /// What the person granted: 1 analytics, 2 crashes, 4 performance. Stored as given, so a module that the app adds
  /// later finds the right answer.
  var granted: Int
  /// Whether anything in the app depends on analytics consent.
  private var asksForAnalytics: Bool {
    !modules.isDisjoint(with: [.analytics, .performance, .sessions])
  }
  var analytics: Bool { granted & 1 != 0 && asksForAnalytics }
  var crashes: Bool { granted & 2 != 0 && modules.contains(.errors) }
  var performance: Bool { granted & 4 != 0 && modules.contains(.performance) }
  /// What is sent may say who it is about: analytics consent, or an app with no analytics to consent to.
  var identity: Bool { analytics || !asksForAnalytics }
  var flags: Bool { identity && modules.contains(.flags) }
  var feedback: Bool { identity && modules.contains(.feedback) }
  var surveys: Bool { analytics && modules.contains(.analytics) && modules.contains(.feedback) }

  func allows(kind: String?) -> Bool {
    switch kind {
    case "error": return crashes
    case "perf": return analytics && performance
    case "session_start", "session_end", "identify": return analytics
    default: return analytics && modules.contains(.analytics)
    }
  }
  func allows(route: String) -> Bool {
    switch route {
    case "ingest": return analytics || crashes
    case "flags": return flags
    case "feedback": return feedback
    default: return surveys
    }
  }
  mutating func grant(analytics: Bool?, crashes: Bool?, performance: Bool?) {
    for (bit, value) in [(1, analytics), (2, crashes), (4, performance)] {
      if let value { granted = value ? granted | bit : granted & ~bit }
    }
  }
}
