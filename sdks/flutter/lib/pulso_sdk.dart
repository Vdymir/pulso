import 'dart:async';
import 'dart:convert';
import 'dart:math';
import 'dart:ui' as ui;
import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';
import 'package:http/http.dart' as http;
import 'package:shared_preferences/shared_preferences.dart';

typedef Data = Map<String, dynamic>;
final _rng = Random.secure();
String _id() => base64Url.encode(List.generate(18, (_) => _rng.nextInt(256)));
int _now() => DateTime.now().millisecondsSinceEpoch;

class Pulso with WidgetsBindingObserver {
  final String publicKey, endpoint;
  final http.Client _http;
  final SharedPreferences _storage;
  final _queue = <Data>[];
  final String? appVersion;

  /// The build number (CFBundleVersion or versionCode) sent with every event.
  final String? buildNumber;
  final String platform = kIsWeb ? 'web' : defaultTargetPlatform.name;
  late String _anonymous;
  String? _user;
  String _session = _id();
  int? _started;
  Data _flags = {};
  bool _enabled = true, _closed = false;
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
  static final _secret = RegExp(
      r'password|passwd|token|authorization|cookie|secret|api[_-]?key|email|phone|credit[_-]?card',
      caseSensitive: false);
  static final _routeId = RegExp(r'^(?:[0-9]+|[a-fA-F0-9-]{32,36})$');
  String? _route(String name) {
    if (_excluded.contains(name)) return null;
    final clean = name
        .split(RegExp('[?#]'))
        .first
        .split('/')
        .map((part) => _routeId.hasMatch(part) ? '[id]' : part)
        .join('/');
    return clean.isEmpty || _excluded.contains(clean) ? null : clean;
  }

  dynamic _redact(dynamic value, [String key = '']) {
    if (_secret.hasMatch(key)) return '[redacted]';
    if (value is Map)
      return <String, dynamic>{
        for (final k in value.keys) k: _redact(value[k], k)
      };
    if (value is List) return value.map((v) => _redact(v)).toList();
    if (value is! String ||
        ['id', 'userId', 'sessionId', 'anonymousId', 'externalId']
            .contains(key)) return value;
    return value
        .replaceAll(
            RegExp(r'[\w.+-]+@[\w.-]+\.[a-z]{2,}', caseSensitive: false),
            '[email]')
        .replaceAll(
            RegExp(r'Bearer\s+\S+', caseSensitive: false), 'Bearer [redacted]')
        .replaceAllMapped(
            RegExp(r'([?&](?:token|key|password|secret)=)[^&\s]+',
                caseSensitive: false),
            (m) => '${m[1]}[redacted]');
  }

  static Future<Pulso> create(
      {required String publicKey,
      required String endpoint,
      String? appVersion,
      String? buildNumber,
      http.Client? client,
      bool? consent,
      bool debug = false,
      Set<String> excludeScreens = const {},
      Map<String, double> eventSampleRates = const {},
      bool Function(Data)? beforeSend,
      bool captureUnhandled = false,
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
        buildNumber: buildNumber);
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
    if (p.pending + p.pendingFeedback > 0) p._schedule();
    return p;
  }

  Pulso._(this.publicKey, this.endpoint, this.appVersion, this._http,
      this._storage,
      {this.buildNumber}) {
    _preexisting = _storage.containsKey('$_key.anon');
    _anonymous = _storage.getString('$_key.anon') ?? _id();
    unawaited(_storage.setString('$_key.anon', _anonymous));
    try {
      _queue.addAll(
          (jsonDecode(_storage.getString(_key) ?? '[]') as List).cast<Data>());
    } catch (_) {}
  }
  bool _crashes = true, _performance = true;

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
  String? _subscription, _customer;
  Stream<void> get changes => _changes.stream;
  Data get consent => {
        'analytics': _enabled,
        'crashes': _crashes,
        'performance': _enabled && _performance
      };
  String? get anonymousId => _enabled ? _anonymous : null;
  String get sessionId => _session;
  int get pendingFeedback => _feedback.length;
  bool _allowed(String kind) =>
      kind == 'error' ? _crashes : _enabled && (kind != 'perf' || _performance);
  void _restoreConsent() {
    try {
      _feedback.addAll(
          (jsonDecode(_storage.getString('$_key.feedback') ?? '[]') as List)
              .cast<Data>());
    } catch (_) {}
    final mask = _storage.getInt('$_key.consent') ?? 7;
    configureConsent(
        analytics: mask & 1 != 0,
        crashes: mask & 2 != 0,
        performance: mask & 4 != 0);
  }

  void configureConsent({bool? analytics, bool? crashes, bool? performance}) {
    if (_closed) return;
    _enabled = analytics ?? _enabled;
    _crashes = crashes ?? _crashes;
    _performance = performance ?? _performance;
    unawaited(_storage.setInt('$_key.consent',
        (_enabled ? 1 : 0) | (_crashes ? 2 : 0) | (_performance ? 4 : 0)));
    _queue.removeWhere((e) => !_allowed(e['kind']));
    _history.clear();
    _crumbs.clear();
    if (!_enabled) {
      _queue.removeWhere((e) => e.containsKey('sessionId'));
      _feedback.clear();
      reset();
    }
    _save();
    _changes.add(null);
  }

  void setSuperProperties(Data props) {
    if (_enabled) _super.addAll(props);
  }

  void addBreadcrumb(String category, String message, [Data data = const {}]) {
    if (!_enabled || !_crashes) return;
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

  Data get _context => {
        'platform': platform,
        if (appVersion != null) 'appVersion': appVersion,
        if (buildNumber != null) 'buildNumber': buildNumber
      };
  void _schedule() {
    _timer ??= Timer(const Duration(seconds: 5), () {
      _timer = null;
      unawaited(flush());
    });
  }

  void _save() {
    unawaited(_storage.setString(_key, jsonEncode(_queue)));
    unawaited(_storage.setString('$_key.feedback', jsonEncode(_feedback)));
  }

  void _record(String kind, [Data fields = const {}, bool native = false, bool sample = true]) {
    if (!_allowed(kind) || _closed) return;
    if (sample && kind == 'track' && _rng.nextDouble() >= (_rates[fields['name']] ?? 1))
      return;
    // Reports of an earlier process never belong to the current session.
    final detached = native || !_enabled || fields['fatal'] == true;
    if (!detached && _started == null) {
      _started = _now();
      _record('session_start');
    }
    final event = {
      'kind': kind,
      'id': _id(),
      'ts': _now(),
      if (!detached) ...{
        'anonymousId': _anonymous,
        'sessionId': _session,
        if (_user != null) 'userId': _user
      },
      if (kind == 'error' && !detached) 'breadcrumbs': _crumbs,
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
    _save();
    _schedule();
  }

  Future<Data> _post(String route, Data data) async {
    if ((!_enabled && (route != 'ingest' || !_crashes)) || _closed)
      throw StateError('Pulso disabled');
    final response = await _http
        .post(
            Uri.parse('$endpoint/v1/$route')
                .replace(queryParameters: {'key': publicKey}),
            headers: {'content-type': 'text/plain;charset=UTF-8'},
            body: jsonEncode(data))
        .timeout(const Duration(seconds: 15));
    if (response.statusCode != 200)
      throw StateError('HTTP ${response.statusCode}');
    return jsonDecode(utf8.decode(response.bodyBytes)) as Data;
  }

  Future<bool> flush() => _sending ??= _drain().whenComplete(() {
        _sending = null;
      });
  Future<bool> _drain() async {
    try {
      while (_enabled && !_closed && _feedback.isNotEmpty) {
        final item = _feedback.first;
        final response = await _post('feedback', item);
        if (response['id'] != item['id'])
          throw StateError('Invalid feedback acknowledgement');
        _feedback.remove(item);
        _save();
      }
      while (_queue.isNotEmpty && (_enabled || _crashes) && !_closed) {
        final chunk = _queue.take(50).toList();
        final result = await _post('ingest', {
          'events': chunk,
          'sdk': {
            'name': 'pulso-flutter',
            'version': '0.4.0',
            'language': 'dart',
            'protocol': 1
          }
        });
        if (result['accepted'] + result['rejected'] != chunk.length)
          throw StateError('Invalid acknowledgement');
        _sent += result['accepted'] as int;
        _queue.removeWhere(chunk.contains);
        _save();
      }
      return _queue.isEmpty;
    } catch (_) {
      if (!_closed && (_enabled || _crashes)) _schedule();
      return false;
    }
  }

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
    if (!_enabled || _closed) return;
    if (_user != null && id != _user) reset();
    _user = id;
    _flags = {};
    _overrides.clear();
    _exposures.clear();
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

  /// Records `app.start` once, as the root span of its own trace. Only cold starts are measured.
  void markAppReady() {
    if (!_ready && _enabled && _performance) {
      _ready = true;
      _record('perf', {
        'name': 'app.start',
        'value': _clock.elapsedMilliseconds,
        'unit': 'ms',
        'attrs': {'type': 'cold'},
        'traceId': _Trace.id(16),
        'spanId': _Trace.id(8),
        'status': 'ok'
      });
    }
  }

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

  void _recordSpan(PulsoSpan span, double duration, String status, Data attrs) =>
      _record('perf', {
        'name': span.name,
        'value': duration,
        'unit': 'ms',
        'attrs': attrs,
        'traceId': span.traceId,
        'spanId': span.spanId,
        if (span.parentSpanId != null) 'parentSpanId': span.parentSpanId,
        'status': status
      });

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
    if (ts <= 0) return;
    _record(
        'error',
        {
          'type': type.substring(0, min(type.length, 200)),
          'ts': ts,
          'fatal': fatal,
          'handled': false,
          'message': message.substring(0, min(message.length, 4000)),
          'tags': {'source': 'native'},
          if (stack != null)
            'stack': stack.substring(0, min(stack.length, 10000)),
          'ctx': {
            'platform': platform,
            if (version != null) 'appVersion': version,
            if (build != null) 'buildNumber': build
          }
        },
        true);
  }

  static const _diagnostics = MethodChannel('dev.pulso/diagnostics');

  /// Record crash reports newer than the last forwarded one and return the count.
  int captureNativeCrashes(List<Data> reports) {
    if (_closed || !_crashes) return 0;
    final last = _storage.getInt('$_key.nativeCursor') ?? 0;
    var newest = last, count = 0;
    for (final report in reports) {
      final ts = report['ts'], type = report['type'];
      if (ts is! int || ts <= last || type is! String) continue;
      captureNativeCrash(type, ts,
          stack: report['stack'] as String?,
          version: report['version'] as String?,
          message: report['message'] as String? ?? 'Native crash',
          fatal: report['fatal'] as bool? ?? true,
          build: report['build'] as String?);
      newest = max(newest, ts);
      count++;
    }
    if (newest > last) unawaited(_storage.setInt('$_key.nativeCursor', newest));
    return count;
  }

  /// Forward MetricKit crashes and hangs on iOS, and ApplicationExitInfo crashes
  /// and ANRs on Android 11+.
  /// Returns 0 on other platforms or without the native plugin.
  Future<int> collectNativeCrashes() async {
    if (kIsWeb || _closed || !_crashes) return 0;
    try {
      final reports = await _diagnostics.invokeListMethod<Map>('readCrashes');
      return captureNativeCrashes(
          [for (final r in reports ?? const <Map>[]) r.cast<String, dynamic>()]);
    } on MissingPluginException {
      return 0;
    } on PlatformException {
      return 0;
    }
  }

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
    if (id == _anonymous && user == _user && _enabled && !_closed) {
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

  static String _cut(String value) =>
      value.length > 100 ? value.substring(0, 100) : value;

  /// A reserved lifecycle event with only its own props: no super properties.
  void _reserved(String name, [Data props = const {}]) =>
      _record('track', {'name': name, 'props': props});

  /// Once per launch: `app_installed` or `app_updated` when the stored version and build differ,
  /// then the cold `app_opened`. Detection is skipped when the version is unknown.
  void _recordLaunch() {
    if (_launched || _closed) return;
    _launched = true;
    final version = appVersion, build = buildNumber;
    if (version != null) {
      final previous = _storage.getString('$_key.appVersion');
      final previousBuild = _storage.getString('$_key.appBuild');
      final props = <String, dynamic>{
        'version': _cut(version),
        if (build != null) 'build': _cut(build)
      };
      if (previous != null) {
        if (previous != version || previousBuild != build)
          _reserved('app_updated', {
            ...props,
            'previousVersion': _cut(previous),
            if (previousBuild != null) 'previousBuild': _cut(previousBuild)
          });
      } else if (!_preexisting) {
        // Without a stored anonymous ID this is the first launch with Pulso, not an SDK upgrade.
        _reserved('app_installed', props);
      }
      unawaited(_storage.setString('$_key.appVersion', version));
      unawaited(build == null
          ? _storage.remove('$_key.appBuild')
          : _storage.setString('$_key.appBuild', build));
    }
    _reserved('app_opened', {'fromBackground': false});
  }

  Future<void> feedback(String message,
      {String kind = 'idea',
      String? email,
      String? screenshot,
      Data metadata = const {}}) async {
    if (!_enabled || _closed) return;
    if (message.trim().isEmpty ||
        message.length > 10000 ||
        !['idea', 'bug', 'other'].contains(kind) ||
        (email?.length ?? 0) > 200 ||
        (screenshot?.length ?? 0) > 8000000)
      throw ArgumentError('Invalid feedback');
    final item = {
      'message': message,
      'id': _id(),
      'kind': kind,
      'anonymousId': _anonymous,
      'sessionId': _session,
      ..._context,
      if (_user != null) 'userId': _user,
      if (email != null) 'email': email,
      if (screenshot != null) 'screenshot': screenshot,
      'metadata': _redact(metadata)
    };
    _feedback.add(jsonDecode(jsonEncode(item)) as Data);
    if (_feedback.length > 10) _feedback.removeAt(0);
    _save();
    await flush();
  }

  Future<void> reportBug(String message, {String? screenshot}) =>
      feedback(message, kind: 'bug', screenshot: screenshot);
  Future<void> requestFeature(String message) => feedback(message);
  void updateSubscription(String customer, List<String> active,
      {String? entitlement}) {
    if (!_enabled) return;
    if (_customer != customer) {
      linkRevenueCat(customer);
      _customer = customer;
      _subscription = null;
    }
    final keys = active.toSet().toList()..sort();
    final premium =
        entitlement == null ? keys.isNotEmpty : keys.contains(entitlement);
    setSuperProperties({'premium': premium});
    final signature = jsonEncode([keys, premium]);
    if (signature != _subscription)
      track(
          _subscription == null
              ? 'subscription_status'
              : 'subscription_changed',
          {'entitlements': keys});
    _subscription = signature;
  }

  Future<T> commerce<T>(String kind, FutureOr<T> Function() action,
      {String? product, bool Function(Object)? cancelled}) async {
    final props = {if (product != null) 'product': product};
    track(kind == 'paywall' ? 'paywall_viewed' : '${kind}_started', props);
    try {
      final result = await action();
      if (kind != 'paywall') track('${kind}_completed', props);
      return result;
    } catch (e) {
      track(kind + ((cancelled?.call(e) ?? false) ? '_cancelled' : '_failed'),
          props);
      rethrow;
    } finally {
      if (kind == 'paywall') track('paywall_closed');
    }
  }

  void _timings(List<ui.FrameTiming> frames) {
    final slow = frames.where((f) => f.totalSpan.inMicroseconds > 16667).length;
    if (slow > 0) metric('frames.slow', slow, unit: 'count');
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed && _backgrounded) {
      _backgrounded = false;
      if (_autocapture) _reserved('app_opened', {'fromBackground': true});
    }
    if (state == AppLifecycleState.paused && !_backgrounded) {
      _backgrounded = true;
      if (_autocapture) _reserved('app_backgrounded');
    }
    if (state == AppLifecycleState.paused && _started != null) {
      _record('session_end', {'durationMs': max(0, _now() - _started!)});
      _session = _id();
      _exposures.clear();
      _started = null;
      unawaited(flush());
    }
  }

  bool _observing = false;
  void Function()? _restore;
  void _installHandlers() {
    final previous = FlutterError.onError;
    final dispatcher = ui.PlatformDispatcher.instance;
    final oldError = dispatcher.onError;
    void onFlutterError(FlutterErrorDetails details) {
      captureException(details.exception, details.stack);
      previous?.call(details);
    }

    bool onUnhandled(Object error, StackTrace stack) {
      captureException(error, stack);
      return oldError?.call(error, stack) ?? false;
    }

    FlutterError.onError = onFlutterError;
    dispatcher.onError = onUnhandled;
    _restore = () {
      if (FlutterError.onError == onFlutterError)
        FlutterError.onError = previous;
      if (dispatcher.onError == onUnhandled) dispatcher.onError = oldError;
    };
  }

  void close() {
    if (_closed) return;
    _closed = true;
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

class PulsoNavigatorObserver extends NavigatorObserver {
  final Pulso client;
  PulsoNavigatorObserver(this.client);
  void _visit(Route<dynamic>? route) {
    final name = route?.settings.name;
    if (name != null) client.screen(name.split('?').first);
  }

  @override
  void didPush(Route<dynamic> route, Route<dynamic>? previousRoute) =>
      _visit(route);
  @override
  void didPop(Route<dynamic> route, Route<dynamic>? previousRoute) =>
      _visit(previousRoute);
  @override
  void didReplace({Route<dynamic>? newRoute, Route<dynamic>? oldRoute}) =>
      _visit(newRoute);
}

/// Where an app open came from: the `utm_*` query parameters without their prefix.
class PulsoCampaign {
  final String? source, medium, campaign, term, content;
  const PulsoCampaign(
      {this.source, this.medium, this.campaign, this.term, this.content});

  /// Reads the `utm_*` parameters of a deep or app link. Only those values are kept, never the URL.
  /// Returns null when the link has no source, medium or campaign.
  static PulsoCampaign? fromUri(Uri uri) {
    final Map<String, String> query;
    try {
      query = uri.queryParameters;
    } catch (_) {
      return null;
    }
    final campaign = PulsoCampaign(
        source: query['utm_source'],
        medium: query['utm_medium'],
        campaign: query['utm_campaign'],
        term: query['utm_term'],
        content: query['utm_content']);
    return campaign.props == null ? null : campaign;
  }

  static String? _clean(String? raw) {
    if (raw == null) return null;
    var value = raw.trim();
    if (value.length > 100) value = value.substring(0, 100).trim();
    if (value.isEmpty || value.contains('://') || value.contains(RegExp('[@?&=]')))
      return null;
    return value;
  }

  /// The allowed fields, trimmed and cut to 100 characters. Values that look like a URL, query or email
  /// are dropped. Null when source, medium and campaign are all missing.
  Map<String, String>? get props {
    final out = <String, String>{};
    final fields = {
      'source': source,
      'medium': medium,
      'campaign': campaign,
      'term': term,
      'content': content
    };
    fields.forEach((key, raw) {
      final value = _clean(raw);
      if (value != null) out[key] = value;
    });
    return (out['source'] ?? out['medium'] ?? out['campaign']) == null
        ? null
        : out;
  }
}

/// A timed operation in a W3C trace. Create it with `beginSpan`, `startScreenLoad` or `startRequest`.
class PulsoSpan {
  final Pulso _client;
  final String name, traceId, spanId;
  final String? parentSpanId;
  final Data _attrs;
  final bool _record;
  final _clock = Stopwatch()..start();
  double? _duration;
  PulsoSpan._(this._client, this.name, this._attrs, PulsoSpan? parent,
      [this._record = true])
      : traceId = parent?.traceId ?? _Trace.id(16),
        spanId = _Trace.id(8),
        parentSpanId = parent?.spanId;

  /// `traceparent` header value for this span.
  String get traceparent => '00-$traceId-$spanId-01';

  /// Starts a span in the same trace whose parent is this span.
  PulsoSpan child(String name, {Data attrs = const {}}) =>
      PulsoSpan._(_client, name, attrs, this);

  /// Records the span once and returns its duration in milliseconds. [status] is "ok" or "error".
  double end({String status = 'ok', Data attrs = const {}}) {
    final done = _duration;
    if (done != null) return done;
    final elapsed = _clock.elapsedMicroseconds / 1000;
    _duration = elapsed;
    if (_record)
      _client._recordSpan(this, elapsed, status == 'error' ? 'error' : 'ok',
          {..._attrs, ...attrs});
    return elapsed;
  }
}

/// An outgoing HTTP request measured as an `http.request` span.
class PulsoRequest {
  final PulsoSpan span;

  /// `traceparent` when the URL's origin is a propagation target and performance consent is granted.
  final Map<String, String> headers;
  PulsoRequest._(this.span, this.headers);

  /// Records the request with its HTTP status (0 for a network failure). 0 and 5xx mark an error.
  double end(int status) => span.end(
      status: status == 0 || status >= 500 ? 'error' : 'ok',
      attrs: {'status': status});
}

/// An [http.Client] that measures every request as an `http.request` span and adds `traceparent`
/// to requests whose origin is a propagation target. It never changes a header the app already set.
class PulsoHttpClient extends http.BaseClient {
  final Pulso pulso;
  final http.Client _inner;
  PulsoHttpClient(this.pulso, [http.Client? inner])
      : _inner = inner ?? http.Client();

  @override
  Future<http.StreamedResponse> send(http.BaseRequest request) async {
    final traced = pulso.startRequest(request.method, request.url);
    traced.headers.forEach((k, v) => request.headers.putIfAbsent(k, () => v));
    try {
      final response = await _inner.send(request);
      traced.end(response.statusCode);
      return response;
    } catch (_) {
      traced.end(0);
      rethrow;
    }
  }

  @override
  void close() => _inner.close();
}

class _Trace {
  static final _idSegment = RegExp(
      r'^(?:\d+|[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}|[0-9a-fA-F]{16,}|[A-Za-z0-9_-]{24,})$');

  /// Random lowercase hex of [bytes] bytes, never all zeros.
  static String id(int bytes) {
    final raw = List.generate(bytes, (_) => _rng.nextInt(256));
    if (raw.every((b) => b == 0)) raw[bytes - 1] = 1;
    return raw.map((b) => b.toRadixString(16).padLeft(2, '0')).join();
  }

  static int defaultPort(String scheme) => scheme == 'https' ? 443 : 80;

  /// `scheme://host[:port]` of an http(s) URL, without default ports, as browsers define origins.
  static String? origin(String raw) {
    final url = Uri.tryParse(raw.trim());
    if (url == null || url.host.isEmpty) return null;
    final scheme = url.scheme.toLowerCase();
    if (scheme != 'https' && scheme != 'http') return null;
    final port = url.hasPort && url.port != defaultPort(scheme) ? ':${url.port}' : '';
    return '$scheme://${url.host.toLowerCase()}$port';
  }

  /// Route of a URL: no query or fragment, and identifier segments replaced by `:id`.
  static String path(Uri url) {
    final path = url.path
        .split('/')
        .map((part) => _idSegment.hasMatch(part) ? ':id' : part)
        .join('/');
    return path.substring(0, min(path.length, 200));
  }
}
