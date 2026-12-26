part of '../pulso_sdk.dart';

/// What `app.start` counts from.
class _AppLaunch {
  /// A longer start is a process that waited in the background, not a slow app.
  static const _maxMs = 180000;

  /// How long the process ran before the client existed, or null to count from the client.
  final double? _beforeSdkMs;
  final bool _background;

  /// Reads the answer of the native plugin, which arrived [elapsed] after the client was created.
  _AppLaunch(Map<Object?, Object?>? native, Duration elapsed)
      : _beforeSdkMs = switch (native?['processAgeMs']) {
          final num age => max(0.0, age - elapsed.inMicroseconds / 1000),
          _ => null,
        },
        _background = native?['background'] == true;

  /// The value and attributes of `app.start` when the app is ready [elapsed] after the client was
  /// created, or null when this was not a real start.
  Data? start(Duration elapsed) {
    final before = _beforeSdkMs;
    final value = (before ?? 0) + elapsed.inMicroseconds / 1000;
    if (_background || value > _maxMs) return null;
    return {
      'value': value,
      'attrs': {
        'type': 'cold',
        'source': before == null ? 'sdk_init' : 'process',
        if (before != null) 'beforeSdkMs': before,
      },
    };
  }
}

extension _AppStart on Pulso {
  /// Only the first client of a process gets an answer: a hot restart is not a new start.
  Future<_AppLaunch> _readLaunch() async {
    Map<Object?, Object?>? native;
    try {
      if (!kIsWeb)
        native =
            await _NativeCrashes._diagnostics.invokeMapMethod('readLaunch');
    } catch (_) {
      // No plugin on this platform, or an older one.
    }
    return _AppLaunch(native, _clock.elapsed);
  }

  void _markAppReady() {
    if (_ready || !_enabled || !_performance) return;
    _ready = true;
    final elapsed = _clock.elapsed;
    // The answer is usually there by now. `create` never waits for it, because platform messages
    // don't complete inside `testWidgets`.
    unawaited(_launch.then((launch) {
      final start = launch.start(elapsed);
      if (start == null) return;
      _record('perf', {
        'name': 'app.start',
        ...start,
        'unit': 'ms',
        'traceId': _Trace.id(16),
        'spanId': _Trace.id(8),
        'status': 'ok'
      });
    }));
  }
}
