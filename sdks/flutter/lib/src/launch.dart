part of '../pulso_sdk.dart';

/// Lifecycle events of autocapture, and the end of the session in the background.
extension _Launch on Pulso {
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

  void _onLifecycle(AppLifecycleState state) {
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
}
