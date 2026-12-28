import 'dart:async';
import 'dart:convert';
import 'dart:math';
import 'dart:ui' as ui;
import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';
import 'package:http/http.dart' as http;
import 'package:shared_preferences/shared_preferences.dart';

part 'src/campaign.dart';
part 'src/commerce.dart';
part 'src/delivery.dart';
part 'src/deployment.dart';
part 'src/errors.dart';
part 'src/feedback.dart';
part 'src/app_start.dart';
part 'src/launch.dart';
part 'src/modules.dart';
part 'src/redaction.dart';
part 'src/screens.dart';
part 'src/storage.dart';
part 'src/surveys.dart';
part 'src/tracing.dart';

typedef Data = Map<String, dynamic>;
final _rng = Random.secure();
String _id() => base64Url.encode(List.generate(18, (_) => _rng.nextInt(256)));
int _now() => DateTime.now().millisecondsSinceEpoch;

const _sdk = {
  'name': 'pulso-flutter',
  'version': '0.14.1',
  'language': 'dart',
  'protocol': 1
};

class Pulso with WidgetsBindingObserver {
  final String publicKey, endpoint;
  final http.Client _http;
  final SharedPreferences _storage;
  final _queue = <Data>[];
  final String? appVersion;

  /// The build number (CFBundleVersion or versionCode) sent with every event.
  final String? buildNumber;
  final PulsoDeployment deployment;
  final String platform = kIsWeb ? 'web' : defaultTargetPlatform.name;
  late String _anonymous;
  String? _user;
  String _session = _id();
  int? _started;
  Data _flags = {};
  bool _closed = false;
  final _Access _access;
  bool get _enabled => _access.analytics;
  bool get _crashes => _access.crashes;
  bool get _performance => _access.performance;
  Timer? _timer;
  Future<bool>? _sending;
  String get _key => 'pulso.$publicKey';
  int get pending => _queue.length;
  late final navigatorObserver = PulsoNavigatorObserver(this);

  bool _debug = false;
  Set<String> _excluded = {};
  Map<String, double> _rates = {};
  bool Function(Data)? _filter;
  final _exposures = <String, String>{};

  static Future<Pulso> create(
      {required String publicKey,
      required String endpoint,
      String? appVersion,
      String? buildNumber,
      PulsoDeployment deployment = const PulsoDeployment(),
      http.Client? client,
      bool? consent,
      bool debug = false,
      Set<String> excludeScreens = const {},
      Map<String, double> eventSampleRates = const {},
      bool Function(Data)? beforeSend,
      bool captureUnhandled = false,

      /// The parts of Pulso the app uses. All of them by default.
      Set<PulsoModule>? modules,
      bool observe = true}) async {
    final uri = Uri.parse(endpoint);
    if (!publicKey.startsWith('pk_') ||
        uri.host.isEmpty ||
        !(uri.scheme == 'https' ||
            (uri.scheme == 'http' &&
                ['localhost', '127.0.0.1', '10.0.2.2'].contains(uri.host))))
      throw ArgumentError('Invalid public key or endpoint');
    final prefs = await SharedPreferences.getInstance();
    final p = Pulso._(publicKey, endpoint.replaceFirst(RegExp(r'/+$'), ''),
        appVersion, client ?? http.Client(), prefs,
        buildNumber: buildNumber,
        deployment: deployment,
        modules: modules ?? PulsoModule.values.toSet());
    p._debug = debug;
    p._excluded = excludeScreens;
    p._rates = eventSampleRates;
    p._filter = beforeSend;
    p._restoreConsent();
    if (consent != null) p.setConsent(consent);
    if (captureUnhandled) p._installHandlers();
    if (observe) {
      p._observing = true;
      WidgetsBinding.instance.addObserver(p);
      WidgetsBinding.instance.addTimingsCallback(p._timings);
    }
    if (p.pending + p.pendingFeedback + p.pendingSurveyResponses > 0)
      p._schedule();
    return p;
  }

  Pulso._(this.publicKey, this.endpoint, this.appVersion, this._http,
      this._storage,
      {this.buildNumber,
      required this.deployment,
      required Set<PulsoModule> modules})
      : _access = _Access(modules) {
    _launch = _readLaunch();
    _preexisting = _storage.containsKey('$_key.anon');
    _anonymous = _storage.getString('$_key.anon') ?? _id();
    unawaited(_storage.setString('$_key.anon', _anonymous));
    try {
      _queue.addAll(
          (jsonDecode(_storage.getString(_key) ?? '[]') as List).cast<Data>());
    } catch (_) {}
  }

  /// Whether this key had stored state (an anonymous ID) before this client was created.
  late final bool _preexisting;
  bool _autocapture = false, _launched = false, _backgrounded = false;
  bool _lifecycleObserver = false;
  final _feedback = <Data>[], _history = <Data>[], _crumbs = <Data>[];
  final _super = <String, dynamic>{}, _overrides = <String, dynamic>{};
  final _changes = StreamController<void>.broadcast();
  final _clock = Stopwatch()..start();
  int _sent = 0;
  bool _ready = false;
  late final Future<_AppLaunch> _launch;
  String? _subscription, _customer;
  Stream<void> get changes => _changes.stream;
  Data get consent => {
        'analytics': _enabled,
        'crashes': _crashes,
        'performance': _enabled && _performance
      };
  String? get anonymousId => _access.identity ? _anonymous : null;
  String get sessionId => _session;
  int get pendingFeedback => _feedback.length;

  void configureConsent({bool? analytics, bool? crashes, bool? performance}) {
    if (_closed) return;
    _access.grant(
        analytics: analytics, crashes: crashes, performance: performance);
    unawaited(_storage.setInt('$_key.consent', _access.granted));
    _queue.removeWhere((e) => !_access.allows(e['kind']));
    _history.clear();
    _crumbs.clear();
    if (!_access.identity) {
      _queue.removeWhere((e) => e.containsKey('sessionId'));
      _feedback.clear();
      _surveyOutbox.clear();
      reset();
    }
    _save();
    _changes.add(null);
  }

  void setSuperProperties(Data props) {
    if (_enabled) _super.addAll(props);
  }

  void addBreadcrumb(String category, String message, [Data data = const {}]) {
    if (!_access.identity || !_crashes) return;
    _crumbs.add({
      'ts': _now(),
      'category': category.substring(0, min(category.length, 40)),
      'message': message.substring(0, min(message.length, 300)),
      'data': data
    });
    if (_crumbs.length > 20) _crumbs.removeAt(0);
  }

  Data inspect() => {
        'session': _session,
        'user': _user,
        'pending': pending,
        'sent': _sent,
        'events': _debug ? jsonDecode(jsonEncode(_history)) : []
      };
  void clearInspector() => _history.clear();
  List<Data> get recentErrors => (jsonDecode(jsonEncode(_history)) as List)
      .cast<Data>()
      .where((e) => e['kind'] == 'error')
      .toList();
  Data get flags => {..._flags, ..._overrides};
  void simulateFlag(String key, [Object? value]) {
    if (!_debug) return;
    if (value == null) {
      _overrides.remove(key);
    } else {
      _overrides[key] = value;
    }
    if (!_closed) _changes.add(null);
  }

  // The pause a `Retry-After` asked for, in memory only and measured with a monotonic clock.
  Duration _pausedUntil = Duration.zero;

  /// Lets [time] of the pause go by.
  @visibleForTesting
  void elapsePause(Duration time) => _pausedUntil -= time;

  void _record(String kind, [Data fields = const {}, bool native = false, bool sample = true]) {
    if (!_access.allows(kind) || _closed) return;
    if (sample && kind == 'track' && _rng.nextDouble() >= (_rates[fields['name']] ?? 1))
      return;
    // Reports of an earlier process never belong to the current session.
    final detached = native || fields['fatal'] == true;
    final named = !detached && _access.identity;
    if (!detached && _enabled && _started == null) {
      _started = _now();
      _record('session_start');
    }
    final event = {
      'kind': kind,
      'id': _id(),
      'ts': _now(),
      if (named) ...{
        'anonymousId': _anonymous,
        if (_enabled) 'sessionId': _session,
        if (_user != null) 'userId': _user
      },
      if (kind == 'error' && named) 'breadcrumbs': _crumbs,
      'ctx': _context,
      ...fields
    };
    try {
      if (_filter?.call(event) == false) return;
      final raw = jsonEncode(event);
      if (utf8.encode(raw).length > 18000) return;
      _queue.add(_redact(jsonDecode(raw)) as Data);
      if (_debug || kind == 'error') _history.add(_queue.last);
      if (_history.length > 50) _history.removeAt(0);
    } catch (_) {
      return;
    }
    if (_queue.length > 500) _queue.removeAt(0);
    _saveQueue();
    _schedule();
    final name = fields['name'];
    if (kind == 'track' && name is String && _surveyListeners.isNotEmpty)
      unawaited(Future.microtask(() => _fireSurvey(name)));
  }

  Future<bool> flush() => _sending ??= _drain().whenComplete(() {
        _sending = null;
      });

  void track(String name, [Data props = const {}]) => _record('track', {
        'name': name,
        'props': {..._super, ...props}
      });
  void screen(String name, [Data props = const {}]) {
    final route = _route(name);
    if (route != null)
      _record('screen', {
        'name': route,
        'props': {..._super, ...props}
      });
  }

  void identify(String id, [Data traits = const {}]) {
    if (!_access.identity || _closed) return;
    if (_user != null && id != _user) reset();
    _user = id;
    _flags = {};
    _overrides.clear();
    _exposures.clear();
    _dropSurveys();
    if (!_closed) _changes.add(null);
    _record('identify', {'traits': traits});
  }

  void reset() {
    _super.clear();
    _overrides.clear();
    _history.clear();
    _crumbs.clear();
    _subscription = null;
    _customer = null;
    _user = null;
    _anonymous = _id();
    _session = _id();
    _started = null;
    _flags = {};
    _overrides.clear();
    _exposures.clear();
    _dropSurveys();
    _surveysDone.clear();
    _saveSurveys();
    if (!_closed) _changes.add(null);
    unawaited(_storage.setString('$_key.anon', _anonymous));
  }

  void setConsent(bool granted) => configureConsent(
      analytics: granted, crashes: granted, performance: granted);
  void metric(String name, num value,
          {String unit = 'ms', Data attrs = const {}}) =>
      _record(
          'perf', {'name': name, 'value': value, 'unit': unit, 'attrs': attrs});
  void screenDuration(String name, num ms) {
    final route = _route(name);
    if (ms > 0 && route != null)
      metric('screen.duration', ms, attrs: {'screen': route});
  }

  /// Records `app.start` once, as the root span of its own trace. It counts from the start of the
  /// process when the platform tells it, and from the creation of the client otherwise. Only cold
  /// starts are measured: background launches are not recorded.
  void markAppReady() => _markAppReady();

  Set<String> _propagation = {};

  /// Starts a span. Pass [parent] to nest it in the parent's trace; otherwise it starts a new trace.
  PulsoSpan beginSpan(String name,
          {Data attrs = const {}, PulsoSpan? parent}) =>
      PulsoSpan._(this, name, attrs, parent);

  /// Starts a `screen.load` span. End it when the screen shows its content.
  PulsoSpan startScreenLoad(String screen, {PulsoSpan? parent}) {
    final name = _route(screen);
    return PulsoSpan._(this, 'screen.load',
        name == null ? const {} : {'screen': name}, parent, name != null);
  }

  /// Origins (`https://api.example.com`) whose requests get a `traceparent` header. Empty by default.
  void setTracePropagationTargets(List<String> origins) {
    _propagation = origins.map(_Trace.origin).whereType<String>().toSet();
  }

  /// Starts an `http.request` span for a request your code sends. Add [PulsoRequest.headers] to the
  /// request and call [PulsoRequest.end] when it finishes. Only the host and route are recorded.
  PulsoRequest startRequest(String method, Uri url, {PulsoSpan? parent}) {
    final upper = method.toUpperCase();
    final span = PulsoSpan._(
        this,
        'http.request',
        {
          'method': upper.substring(0, min(upper.length, 16)),
          'host': url.hasPort && url.port != _Trace.defaultPort(url.scheme)
              ? '${url.host}:${url.port}'
              : url.host,
          'path': _Trace.path(url)
        },
        parent);
    final allowed = !_closed &&
        _enabled &&
        _performance &&
        _propagation.contains(_Trace.origin(url.toString()));
    return PulsoRequest._(
        span, allowed ? {'traceparent': span.traceparent} : const {});
  }

  double Function() startSpan(String name, {Data attrs = const {}}) {
    final clock = Stopwatch()..start();
    return () {
      if (clock.isRunning) {
        clock.stop();
        metric(name, clock.elapsedMicroseconds / 1000, attrs: attrs);
      }
      return clock.elapsedMicroseconds / 1000;
    };
  }

  Future<T> measure<T>(String name, FutureOr<T> Function() body,
      {Data attrs = const {}}) async {
    final end = startSpan(name, attrs: attrs);
    try {
      return await body();
    } finally {
      end();
    }
  }

  void captureMessage(String message) =>
      _record('error', {'type': 'Message', 'message': message, 'fatal': false});
  /// Record a crash, ANR or hang the operating system reported for an earlier
  /// process, detached from the current session. [version] and [build] name the
  /// build that produced it.
  void captureNativeCrash(String type, int ts,
      {String? stack,
      String? version,
      String message = 'Native crash',
      bool fatal = true,
      String? build}) {
    _recordNativeCrash(type, ts, stack, version, message, fatal, build);
  }

  /// Record crash reports newer than the last forwarded one and return the count.
  int captureNativeCrashes(List<Data> reports) => _captureNewReports(reports);

  /// Forward MetricKit crashes and hangs on iOS, and ApplicationExitInfo crashes
  /// and ANRs on Android 11+, and return how many reports were already waiting.
  /// Afterwards, reports the OS delivers while the app runs (MetricKit hands the
  /// previous launch's crash over a few seconds after launch) are forwarded as
  /// they arrive, until [close]. Requires crash consent.
  /// Returns 0 on other platforms or without the native plugin.
  Future<int> collectNativeCrashes() => _collectNativeCrashes();

  void captureException(Object error, [StackTrace? stack]) => _record('error', {
        'type': error.runtimeType.toString(),
        'message': error.toString(),
        'fatal': false,
        if (stack != null) 'stack': stack.toString()
      });
  void linkRevenueCat(String id) =>
      _record('alias', {'provider': 'revenuecat', 'externalId': id});
  Future<void> refreshFlags() async {
    final id = _anonymous, user = _user;
    final data = await _post('flags', {
      'context': {
        ..._context,
        'anonymousId': id,
        if (user != null) 'userId': user
      }
    });
    if (id == _anonymous && user == _user && _access.flags && !_closed) {
      _flags = data['flags'] as Data;
      _changes.add(null);
    }
  }

  T flag<T>(String name, T fallback) =>
      flags[name] is T ? flags[name] as T : fallback;
  String? experiment(String name) {
    if (_overrides.containsKey(name)) return null;
    final value = _flags[name];
    if (value is! String) return null;
    if (_exposures[name] == value) return value;
    _exposures[name] = value;
    track('experiment_exposure', {'experiment': name, 'variant': value});
    return value;
  }

  /// Records where this app open came from as a `campaign_open` event with only the campaign fields.
  /// Does nothing without analytics consent or when source, medium and campaign are all missing.
  void trackCampaign(PulsoCampaign campaign) {
    final props = campaign.props;
    if (props != null)
      _record('track', {'name': 'campaign_open', 'props': props}, false, false);
  }

  /// Records app lifecycle events automatically. Off by default. Sends `app_installed` or
  /// `app_updated` (from [appVersion] and [buildNumber]) and `app_opened` now, then
  /// `app_backgrounded` and `app_opened` as the app leaves and returns to the foreground, and ends
  /// the session on backgrounding. Screens come from [navigatorObserver]. Everything follows analytics
  /// consent like [track]. Call it once at launch. Returns a function that stops it.
  void Function() enableAutocapture() {
    if (_closed) return () {};
    _autocapture = true;
    _recordLaunch();
    if (!_observing && !_lifecycleObserver) {
      _lifecycleObserver = true;
      WidgetsBinding.instance.addObserver(this);
    }
    return () {
      _autocapture = false;
      if (_lifecycleObserver && !_closed) {
        _lifecycleObserver = false;
        WidgetsBinding.instance.removeObserver(this);
      }
    };
  }

  Future<void> feedback(String message,
      {String kind = 'idea',
      String? email,
      String? screenshot,
      Data metadata = const {}}) {
    return _queueFeedback(message, kind, email, screenshot, metadata);
  }

  // Surveys: an in-memory cache, one fetch at a time, a persisted outbox of outcomes and the persisted
  // IDs of surveys completed or dismissed on this device.
  List<PulsoSurvey> _surveyCache = const [];
  int _surveysAt = 0, _surveysFailedAt = 0, _surveyEpoch = 0, _surveyFetchEpoch = -1;
  Future<void>? _surveyFetch;
  final _surveyOutbox = <Data>[];
  final _surveysDone = <String>{}, _surveysTriggered = <String>{};
  final _surveyListeners = <Object, void Function(PulsoSurvey)>{};

  /// Survey outcomes waiting to be sent.
  int get pendingSurveyResponses => _surveyOutbox.length;

  /// Surveys this person may see now, without those completed or dismissed on this device. Uses a
  /// cache of up to 5 minutes. Empty without analytics consent or after [close].
  Future<List<PulsoSurvey>> surveys() async {
    if (!_access.surveys || _closed) return const [];
    if (!_surveysFresh) await _loadSurveys();
    return _eligibleSurveys;
  }

  /// Calls [listener] with the first eligible survey whose trigger is an event this client records.
  /// Each survey fires at most once per process, only with analytics consent. Returns a function that
  /// removes the listener.
  void Function() onSurvey(void Function(PulsoSurvey) listener) {
    final key = Object();
    if (!_closed) _surveyListeners[key] = listener;
    return () => _surveyListeners.remove(key);
  }

  /// Records that the app displayed the survey. It is still offered later.
  Future<void> surveyShown(String id) => _surveyOutcome(id, 'shown');

  /// Records that the person closed the survey without finishing it. It is never offered again.
  Future<void> dismissSurvey(String id) => _surveyOutcome(id, 'dismissed');

  /// Records the answers, keyed by question ID: an int for rating and nps, a String for single and
  /// text, and a list of strings for multiple. The survey is never offered again.
  Future<void> completeSurvey(String id, Map<String, Object> answers) =>
      _surveyOutcome(id, 'completed', answers);

  /// Treats the cached surveys as stale.
  @visibleForTesting
  void expireSurveyCache() => _surveysAt = 0;

  Future<void> reportBug(String message, {String? screenshot}) =>
      feedback(message, kind: 'bug', screenshot: screenshot);
  Future<void> requestFeature(String message) => feedback(message);
  void updateSubscription(String customer, List<String> active,
      {String? entitlement}) {
    _recordSubscription(customer, active, entitlement);
  }

  Future<T> commerce<T>(String kind, FutureOr<T> Function() action,
      {String? product, bool Function(Object)? cancelled}) {
    return _purchaseFlow(kind, action, product, cancelled);
  }

  void _timings(List<ui.FrameTiming> frames) {
    final slow = frames.where((f) => f.totalSpan.inMicroseconds > 16667).length;
    if (slow > 0) metric('frames.slow', slow, unit: 'count');
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) =>
      _onLifecycle(state);

  bool _observing = false;
  void Function()? _restore;

  void close() {
    if (_closed) return;
    _closed = true;
    _stopNative();
    _surveyListeners.clear();
    _changes.close();
    _timer?.cancel();
    _http.close();
    _restore?.call();
    if (_lifecycleObserver) WidgetsBinding.instance.removeObserver(this);
    if (!_observing) return;
    WidgetsBinding.instance.removeObserver(this);
    WidgetsBinding.instance.removeTimingsCallback(_timings);
  }
}
