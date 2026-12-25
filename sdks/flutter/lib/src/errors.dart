part of '../pulso_sdk.dart';

/// Captures the errors that nobody handled.
extension _ErrorHandlers on Pulso {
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
}

/// Records the crash reports of the operating system, waiting at launch or delivered while the app runs.
extension _NativeCrashes on Pulso {
  static const _diagnostics = MethodChannel('dev.pulso/diagnostics');

  /// Open clients that ran [collectNativeCrashes] and receive later native deliveries.
  static final _nativeClients = <Pulso>{};

  /// Handles reports the native plugin pushes as the OS delivers them (MetricKit on iOS).
  static Future<void> _onNativeCall(MethodCall call) async {
    if (call.method != 'crashesDelivered') throw MissingPluginException();
    final args = call.arguments;
    if (args is! List) return;
    final reports = [
      for (final r in args)
        if (r is Map) r.cast<String, dynamic>()
    ];
    for (final client in _nativeClients.toList()) {
      client.captureNativeCrashes(reports);
    }
  }

  void _listenNative() {
    if (_nativeClients.isEmpty) _diagnostics.setMethodCallHandler(_onNativeCall);
    _nativeClients.add(this);
  }

  void _stopNative() {
    if (_nativeClients.remove(this) && _nativeClients.isEmpty) {
      _diagnostics.setMethodCallHandler(null);
    }
  }

  void _recordNativeCrash(String type, int ts, String? stack, String? version,
      String message, bool fatal, String? build) {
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

  int _captureNewReports(List<Data> reports) {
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

  Future<int> _collectNativeCrashes() async {
    if (kIsWeb || _closed || !_crashes) return 0;
    List<Map>? reports;
    try {
      reports = await _diagnostics.invokeListMethod<Map>('readCrashes');
    } on MissingPluginException {
      return 0;
    } on PlatformException {
      // The plugin is there, so later deliveries can still arrive.
    }
    final count = captureNativeCrashes(
        [for (final r in reports ?? const <Map>[]) r.cast<String, dynamic>()]);
    if (!_closed) _listenNative();
    return count;
  }
}
