import 'dart:async';
import 'dart:convert';
import 'dart:math';
import 'dart:ui' as ui;
import 'package:flutter/foundation.dart';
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

  static Future<Pulso> create(
      {required String publicKey,
      required String endpoint,
      String? appVersion,
      http.Client? client,
      bool consent = true,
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
        appVersion, client ?? http.Client(), prefs);
    if (!consent) {
      p.setConsent(false);
    }
    if (captureUnhandled) p._installHandlers();
    if (observe) {
      p._observing = true;
      WidgetsBinding.instance.addObserver(p);
      WidgetsBinding.instance.addTimingsCallback(p._timings);
    }
    if (p.pending > 0) p._schedule();
    return p;
  }

  Pulso._(this.publicKey, this.endpoint, this.appVersion, this._http,
      this._storage) {
    _anonymous = _storage.getString('$_key.anon') ?? _id();
    unawaited(_storage.setString('$_key.anon', _anonymous));
    try {
      _queue.addAll(
          (jsonDecode(_storage.getString(_key) ?? '[]') as List).cast<Data>());
    } catch (_) {}
  }
  Data get _context =>
      {'platform': platform, if (appVersion != null) 'appVersion': appVersion};
  void _schedule() {
    _timer ??= Timer(const Duration(seconds: 5), () {
      _timer = null;
      unawaited(flush());
    });
  }

  void _save() {
    unawaited(_storage.setString(_key, jsonEncode(_queue)));
  }

  void _record(String kind, [Data fields = const {}]) {
    if (!_enabled || _closed) return;
    if (_started == null) {
      _started = _now();
      _record('session_start');
    }
    final event = {
      'kind': kind,
      'id': _id(),
      'ts': _now(),
      'anonymousId': _anonymous,
      'sessionId': _session,
      if (_user != null) 'userId': _user,
      'ctx': _context,
      ...fields
    };
    try {
      final raw = jsonEncode(event);
      if (utf8.encode(raw).length > 18000) return;
      _queue.add(jsonDecode(raw) as Data);
    } catch (_) {
      return;
    }
    if (_queue.length > 500) _queue.removeAt(0);
    _save();
    _schedule();
  }

  Future<Data> _post(String route, Data data) async {
    if (!_enabled || _closed) throw StateError('Pulso disabled');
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
      while (_queue.isNotEmpty && _enabled && !_closed) {
        final chunk = _queue.take(50).toList();
        final result = await _post('ingest', {
          'events': chunk,
          'sdk': {
            'name': 'pulso-flutter',
            'version': '0.1.0',
            'language': 'dart',
            'protocol': 1
          }
        });
        if (result['accepted'] + result['rejected'] != chunk.length)
          throw StateError('Invalid acknowledgement');
        _queue.removeWhere(chunk.contains);
        _save();
      }
      return _queue.isEmpty;
    } catch (_) {
      if (!_closed && _enabled) _schedule();
      return false;
    }
  }

  void track(String name, [Data props = const {}]) =>
      _record('track', {'name': name, 'props': props});
  void screen(String name) => _record('screen', {'name': name});
  void identify(String id, [Data traits = const {}]) {
    if (_user != null && id != _user) reset();
    _user = id;
    _flags = {};
    _record('identify', {'traits': traits});
  }

  void reset() {
    _user = null;
    _anonymous = _id();
    _session = _id();
    _started = null;
    _flags = {};
    unawaited(_storage.setString('$_key.anon', _anonymous));
  }

  void setConsent(bool granted) {
    _enabled = granted;
    if (!granted) {
      _queue.clear();
      _save();
      reset();
    }
  }

  void metric(String name, num value, {String unit = 'ms'}) =>
      _record('perf', {'name': name, 'value': value, 'unit': unit});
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
    if (id == _anonymous && user == _user && _enabled)
      _flags = data['flags'] as Data;
  }

  T flag<T>(String name, T fallback) =>
      _flags[name] is T ? _flags[name] as T : fallback;
  String? experiment(String name) {
    final value = _flags[name];
    if (value is! String) return null;
    track('experiment_exposure', {'experiment': name, 'variant': value});
    return value;
  }

  Future<void> feedback(String message, {String kind = 'idea'}) async {
    await _post('feedback', {
      'message': message,
      'id': _id(),
      'kind': kind,
      'anonymousId': _anonymous,
      if (_user != null) 'userId': _user
    });
  }

  void _timings(List<ui.FrameTiming> frames) {
    final slow = frames.where((f) => f.totalSpan.inMicroseconds > 16667).length;
    if (slow > 0) metric('frames.slow', slow, unit: 'count');
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.paused && _started != null) {
      _record('session_end', {'durationMs': max(0, _now() - _started!)});
      _session = _id();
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
    _timer?.cancel();
    _http.close();
    _restore?.call();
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
