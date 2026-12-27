part of '../pulso_sdk.dart';

/// A part of Pulso. A client with only some of them records and requests nothing for the others.
enum PulsoModule {
  /// Exceptions, messages, breadcrumbs and native crashes.
  errors,

  /// Events, screens, sessions and purchases.
  analytics,

  /// Startup, screens, requests and spans. It also needs analytics consent.
  performance,
  flags,

  /// Messages from people. Surveys also need [analytics].
  feedback,

  /// When sessions start and end, for crash-free rates in an app without [analytics], which has them already.
  sessions,
}

/// What the app's modules and the person's consent allow, decided in one place.
class _Access {
  final Set<PulsoModule> modules;

  /// What the person granted: 1 analytics, 2 crashes, 4 performance. Stored as given, so a module that the app adds
  /// later finds the right answer.
  int granted = 7;
  _Access(this.modules);

  bool _has(PulsoModule module) => modules.contains(module);

  /// Whether anything in the app depends on analytics consent.
  bool get _asksForAnalytics =>
      _has(PulsoModule.analytics) ||
      _has(PulsoModule.performance) ||
      _has(PulsoModule.sessions);
  bool get analytics => granted & 1 != 0 && _asksForAnalytics;
  bool get crashes => granted & 2 != 0 && _has(PulsoModule.errors);
  bool get performance => granted & 4 != 0 && _has(PulsoModule.performance);

  /// What is sent may say who it is about: analytics consent, or an app with no analytics to consent to.
  bool get identity => analytics || !_asksForAnalytics;
  bool get flags => identity && _has(PulsoModule.flags);
  bool get feedback => identity && _has(PulsoModule.feedback);
  bool get surveys =>
      analytics && _has(PulsoModule.analytics) && _has(PulsoModule.feedback);

  bool allows(String kind) => switch (kind) {
        'error' => crashes,
        'perf' => analytics && performance,
        'session_start' || 'session_end' || 'identify' => analytics,
        _ => analytics && _has(PulsoModule.analytics),
      };

  bool allowsRoute(String route) => switch (route) {
        'ingest' => analytics || crashes,
        'flags' => flags,
        'feedback' => feedback,
        _ => surveys,
      };

  void grant({bool? analytics, bool? crashes, bool? performance}) {
    for (final (bit, value) in [(1, analytics), (2, crashes), (4, performance)])
      if (value != null) granted = value ? granted | bit : granted & ~bit;
  }
}
